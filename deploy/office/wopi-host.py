#!/usr/bin/env python3
"""Minimal WOPI host for the ARM-native Collabora office bridge. Stdlib only.

Serves a shared document directory to Collabora CODE and to the rls-doc CLI.
There is no authentication layer: access_token is a fixed protocol placeholder.
The security boundary is the private-interface bind in compose.yml.
"""
import base64
import hashlib
import hmac
import json
import os
import re
import time
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DOCS = os.environ.get('RLS_DOCS_DIR', '/srv/docs')
PORT = int(os.environ.get('RLS_WOPI_PORT', '8090'))
BIND = os.environ.get('RLS_WOPI_BIND', '0.0.0.0')
EDITOR_PUBLIC_URL = os.environ.get('RLS_EDITOR_PUBLIC_URL', '')


def load_doc_roots(raw):
    """Map repo id -> absolute root path. Empty means the legacy flat DOCS mode."""
    if not raw or not raw.strip():
        return {}
    try:
        parsed = json.loads(raw)
    except ValueError as error:
        raise SystemExit('RLS_DOC_ROOTS is not valid JSON: %s' % error)
    if not isinstance(parsed, dict):
        raise SystemExit('RLS_DOC_ROOTS must be an object of repo id -> path')
    roots = {}
    for repo, path in parsed.items():
        if not isinstance(repo, str) or not repo or not isinstance(path, str) or not path:
            raise SystemExit('RLS_DOC_ROOTS entries need a repo id and a path')
        roots[repo] = os.path.realpath(os.path.expanduser(path))
    return roots


DOC_ROOTS = load_doc_roots(os.environ.get('RLS_DOC_ROOTS', ''))
# Only real documents are indexed; code and build output never become office files.
DOC_EXTENSIONS = {'.doc', '.docx', '.odt', '.ods', '.odp', '.xls', '.xlsx',
                  '.ppt', '.pptx', '.rtf', '.md', '.txt'}
OFFICE_EXTENSIONS = DOC_EXTENSIONS - {'.md', '.txt'}
# afk holds frozen run snapshots; they are ignored by git and are not documents.
SKIP_DIRS = {'.git', 'node_modules', 'dist', 'build', '__pycache__', '.venv', '.cache', 'afk'}
MAX_MANIFEST_FILES = 500
COLLABORA_INTERNAL_URL = os.environ.get('RLS_COLLABORA_INTERNAL_URL', 'http://collabora:9980').rstrip('/')
DEBUG = os.environ.get('RLS_DEBUG', 'false').lower() in ('1', 'true', 'yes')

LOCKS = {}
DISCOVERY_CACHE = {'body': None, 'at': 0.0}
DISCOVERY_TTL = 30.0

# F10: rls.<seat-id>.<sha256(document)[:8]>.<base64url(display-name)>.
# Still a protocol parameter, not a credential — the private bind is the boundary.
LEGACY_TOKEN = 'rls-local'
TOKEN_PATTERN = re.compile(r'^rls\.([A-Za-z0-9]{1,64})\.([0-9a-f]{8})\.([A-Za-z0-9_-]+)$')
# Hosted user token: rlsu.<slug>.<sha256(document)[:8]>.<base64url(name)>
USER_TOKEN_PATTERN = re.compile(r'^rlsu\.([a-z0-9][a-z0-9_-]{2,31})\.([0-9a-f]{8})\.([A-Za-z0-9_-]+)$')
MAX_DISPLAY_NAME = 200


def identity_from_token(token, file_id):
    """Return (user_id, friendly_name) for a valid token, else None.

    The legacy fixed token keeps older callers working and maps to the operator
    identity. A per-seat token must match the document it was issued for so a
    token cannot be replayed against another file.
    """
    if token == LEGACY_TOKEN:
        return 'rls-operator', 'RLS Operator'
    match = TOKEN_PATTERN.match(token or '') or USER_TOKEN_PATTERN.match(token or '')
    if not match:
        return None
    seat, document_hash, encoded_name = match.groups()
    digest = hashlib.sha256((file_id or '').encode('utf-8')).hexdigest()[:8]
    if not hmac_compare(digest, document_hash):
        return None
    try:
        padding = '=' * (-len(encoded_name) % 4)
        name = base64.urlsafe_b64decode(encoded_name + padding).decode('utf-8')
    except (ValueError, UnicodeDecodeError):
        return None
    if not name or len(name) > MAX_DISPLAY_NAME or any(ord(ch) < 32 for ch in name):
        return None
    return seat, name


def token_scope(token):
    """The hosted user slug for rlsu tokens, or "" for legacy/seat tokens."""
    match = USER_TOKEN_PATTERN.match(token or '')
    return match.group(1) if match else ''


def scope_allows(token, file_id):
    """An rlsu token may only touch its own users:<slug>/ tree."""
    slug = token_scope(token)
    if not slug:
        return True
    decoded = decode_file_id(file_id)
    if not decoded:
        return False
    repo, rel, _ = decoded
    return repo == 'users' and (rel == slug or rel.startswith(slug + '/'))


def hmac_compare(left, right):
    """Constant-time equality for the document hash fragment."""
    return hmac.compare_digest(left, right)

CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'X-WOPI-*, Content-Type',
}


def encode_file_id(repo, rel):
    raw = ('%s:%s' % (repo, rel)).encode('utf-8')
    return base64.urlsafe_b64encode(raw).decode('ascii').rstrip('=')


def decode_file_id(file_id):
    """Resolve repo:relative/path to a path confined to its configured root."""
    if not file_id:
        return None
    try:
        padding = '=' * (-len(file_id) % 4)
        raw = base64.urlsafe_b64decode(file_id + padding).decode('utf-8')
    except (ValueError, UnicodeDecodeError):
        return None
    if ':' not in raw:
        return None
    repo, rel = raw.split(':', 1)
    root = DOC_ROOTS.get(repo)
    if not root or not rel or rel.startswith('/') or '\\' in rel or rel in ('.', '..'):
        return None
    path = os.path.realpath(os.path.join(root, rel))
    try:
        if os.path.commonpath([root, path]) != root:
            return None
    except ValueError:
        return None
    return repo, rel, path


def file_path(file_id):
    """Resolve a WOPI file id, rejecting traversal. Flat ids stay readable."""
    if not file_id:
        return None
    if DOC_ROOTS:
        decoded = decode_file_id(file_id)
        return decoded[2] if decoded else None
    name = urllib.parse.unquote(file_id)
    if not name or '/' in name or '\\' in name or name in ('.', '..'):
        return None
    return os.path.join(DOCS, name)


def display_name(file_id, path):
    if DOC_ROOTS:
        decoded = decode_file_id(file_id)
        return os.path.basename(decoded[1]) if decoded else 'document'
    return urllib.parse.unquote(file_id)


def manifest(root_filter=None, prefix_filter=None):
    files = []
    if DOC_ROOTS:
        for repo, root in sorted(DOC_ROOTS.items()):
            if root_filter and repo != root_filter:
                continue
            for dirpath, dirnames, filenames in os.walk(root):
                dirnames[:] = [name for name in dirnames
                               if name not in SKIP_DIRS and not name.startswith('.')]
                for name in sorted(filenames):
                    if name.startswith('.') or os.path.splitext(name)[1].lower() not in DOC_EXTENSIONS:
                        continue
                    full = os.path.join(dirpath, name)
                    rel = os.path.relpath(full, root).replace(os.sep, '/')
                    if prefix_filter and not (rel == prefix_filter.rstrip('/') or rel.startswith(prefix_filter)):
                        continue
                    files.append({'id': encode_file_id(repo, rel), 'label': name,
                                  'repo': repo, 'path': rel})
        # Real office documents first: a large vault of notes must not push the
        # editable documents past the manifest cap.
        files.sort(key=lambda item: (
            0 if os.path.splitext(item['path'])[1].lower() in OFFICE_EXTENSIONS else 1,
            item['repo'], item['path']))
        files = files[:MAX_MANIFEST_FILES]
    else:
        # Legacy flat mode keeps plain names for existing harness clients.
        files = sorted(n for n in os.listdir(DOCS) if os.path.isfile(os.path.join(DOCS, n)))
    return {'files': files, 'generatedAt': int(time.time())}


def editor_origin():
    """Collabora compares this with event.origin, which has no path."""
    parsed = urllib.parse.urlparse(EDITOR_PUBLIC_URL)
    if parsed.scheme and parsed.netloc:
        return '%s://%s' % (parsed.scheme, parsed.netloc)
    return EDITOR_PUBLIC_URL


def check_file_info(name, path, identity=None):
    user_id, friendly_name = identity or ('rls-operator', 'RLS Operator')
    return {
        'BaseFileName': name,
        'OwnerId': user_id,
        'UserId': user_id,
        'UserFriendlyName': friendly_name,
        'Size': os.path.getsize(path),
        'Version': str(int(os.path.getmtime(path))),
        'SupportsLocks': True,
        'ReadOnly': False,
        'PostMessageOrigin': editor_origin(),
        'IsAdminUser': True,
        'IsAnonymousUser': True,
        'UserCanWrite': True,
        'UserCanNotWriteRelative': False,
        'EnableOwnerTermination': True,
    }


def discovery_xml():
    """Fetch Collabora discovery with CORS, forwarding the public Host.

    Collabora does not send Access-Control-Allow-Origin on /hosting/discovery,
    so the browser fetches this proxy on the WOPI origin instead. Forwarding
    the public Host makes Collabora emit a browser-reachable urlsrc.
    """
    now = time.time()
    if DISCOVERY_CACHE['body'] is not None and now - DISCOVERY_CACHE['at'] < DISCOVERY_TTL:
        return DISCOVERY_CACHE['body']
    public_host = urllib.parse.urlparse(EDITOR_PUBLIC_URL).netloc
    headers = {'Host': public_host} if public_host else {}
    request = urllib.request.Request(COLLABORA_INTERNAL_URL + '/hosting/discovery', headers=headers)
    with urllib.request.urlopen(request, timeout=10) as response:
        body = response.read()
    body = rewrite_discovery_urls(body)
    DISCOVERY_CACHE.update(body=body, at=now)
    return body


def rewrite_discovery_urls(body):
    """Point every urlsrc at the public proxy, including its /ui/office path.

    Forwarding Host alone cannot convey a path prefix to Collabora, so the
    browser-visible URL is rewritten here while the internal fetch stays on
    the private address.
    """
    public = urllib.parse.urlparse(EDITOR_PUBLIC_URL)
    if not public.scheme or not public.netloc:
        return body
    prefix = '%s://%s%s' % (public.scheme, public.netloc, public.path.rstrip('/'))

    def replace(match):
        original = match.group(1)
        parsed = urllib.parse.urlparse(original)
        path = parsed.path if parsed.path.startswith('/') else '/' + parsed.path
        suffix = ('?' + parsed.query) if parsed.query else ('?' if original.endswith('?') else '')
        return 'urlsrc="%s%s%s"' % (prefix, path, suffix)

    return re.sub(r'urlsrc="([^"]+)"', replace, body.decode('utf-8')).encode('utf-8')


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        if DEBUG:
            print('WOPI %s - %s' % (self.command, fmt % args), flush=True)

    def debug(self, message):
        if DEBUG:
            print(message, flush=True)

    def _send(self, status, body=b'', headers=None):
        self.send_response(status)
        all_headers = dict(CORS_HEADERS)
        all_headers.update(headers or {})
        for key, value in all_headers.items():
            self.send_header(key, value)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _json(self, obj, headers=None, status=200):
        merged = {'Content-Type': 'application/json'}
        merged.update(headers or {})
        self._send(status, json.dumps(obj).encode(), merged)

    def request_token(self):
        query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
        return (query.get('access_token') or [None])[0] or self.headers.get('X-WOPI-Access-Token')

    def _parts(self):
        path = urllib.parse.urlparse(self.path).path
        bits = [bit for bit in path.split('/') if bit]
        if len(bits) >= 3 and bits[0] == 'wopi' and bits[1] == 'files':
            return bits[2], (bits[3] if len(bits) > 3 else None)
        return None, None

    def do_OPTIONS(self):
        self._send(204)

    def do_GET(self):
        path = urllib.parse.urlparse(self.path).path
        if path == '/health':
            return self._json({'ok': True, 'docs': DOCS, 'roots': sorted(DOC_ROOTS)})
        if path == '/manifest.json':
            query = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query)
            root_filter = (query.get('root') or [None])[0]
            prefix_filter = (query.get('prefix') or [None])[0]
            return self._json(manifest(root_filter, prefix_filter))
        if path == '/hosting/discovery':
            try:
                return self._send(200, discovery_xml(), {'Content-Type': 'text/xml'})
            except Exception as error:
                return self._json({'error': str(error)}, status=502)
        file_id, sub = self._parts()
        token = self.request_token()
        identity = identity_from_token(token, file_id)
        if identity is None:
            return self._send(401, b'invalid access token')
        if not scope_allows(token, file_id):
            return self._send(403, b'token is scoped to another user')

        target = file_path(file_id)
        if not target or not os.path.isfile(target):
            return self._send(404, b'not found')
        name = display_name(file_id, target)
        if sub == 'contents':
            with open(target, 'rb') as handle:
                body = handle.read()
            return self._send(200, body, {
                'Content-Type': 'application/octet-stream',
                'Last-Modified': self.date_time_string(os.path.getmtime(target)),
            })
        if sub is None:
            return self._json(check_file_info(name, target, identity))
        return self._send(404, b'not found')

    def do_POST(self):
        file_id, sub = self._parts()
        token = self.request_token()
        if identity_from_token(token, file_id) is None:
            return self._send(401, b'invalid access token')
        if not scope_allows(token, file_id):
            return self._send(403, b'token is scoped to another user')
        self.debug('WOPI POST headers: ' + json.dumps(
            {k: v for k, v in self.headers.items() if k.lower().startswith('x-wopi')}))

        target = file_path(file_id)
        if not target:
            return self._send(400, b'bad file id')
        lock = self.headers.get('X-WOPI-Lock', '')
        length = int(self.headers.get('Content-Length', '0'))
        body = self.rfile.read(length) if length else b''

        if sub == 'contents':
            override = self.headers.get('X-WOPI-Override') or self.headers.get('X-WOPI-Operation') or 'PUT'
            if override != 'PUT':
                return self._send(409, b'lock conflict', {'X-WOPI-Lock': LOCKS.get(file_id, '')})
            current = LOCKS.get(file_id)
            if current and lock != current:
                return self._send(409, b'lock mismatch', {'X-WOPI-Lock': current})
            tmp = target + '.tmp'
            with open(tmp, 'wb') as handle:
                handle.write(body)
            if os.path.exists(target):
                stat = os.stat(target)
                os.chown(tmp, stat.st_uid, stat.st_gid)
            os.replace(tmp, target)
            self.debug('WOPI PutFile %s (%d bytes)' % (file_id, len(body)))
            return self._json({'LastModifiedTime': time.strftime(
                '%Y-%m-%dT%H:%M:%S.000Z', time.gmtime(os.path.getmtime(target)))})

        if not os.path.isfile(target):
            return self._send(404, b'not found')

        # Collabora 26.04 sends X-WOPI-Override for file-level lock operations.
        operation = self.headers.get('X-WOPI-Operation') or self.headers.get('X-WOPI-Override', '')
        old_lock = self.headers.get('X-WOPI-OldLock', '')
        current = LOCKS.get(file_id)
        self.debug('WOPI %s %s lock=%s old=%s current=%s' % (operation, file_id, lock, old_lock, current))
        if operation in ('LOCK', 'REFRESH_LOCK'):
            if current and current != lock:
                return self._send(409, b'lock mismatch', {'X-WOPI-Lock': current})
            LOCKS[file_id] = lock
            return self._send(200, b'', {'X-WOPI-Lock': lock})
        if operation in ('UNLOCK', 'UNLOCK_AND_RELOCK'):
            if current and current != lock:
                return self._send(409, b'lock mismatch', {'X-WOPI-Lock': current})
            LOCKS.pop(file_id, None)
            return self._send(200, b'', {'X-WOPI-Lock': lock})
        if operation == 'GET_LOCK':
            return self._send(200, b'', {'X-WOPI-Lock': current or ''})
        return self._send(400, b'unsupported operation')


if __name__ == '__main__':
    os.makedirs(DOCS, exist_ok=True)
    print('WOPI host on :%d serving %s' % (PORT, DOCS), flush=True)
    ThreadingHTTPServer((BIND, PORT), Handler).serve_forever()
