#!/usr/bin/env python3
"""rls-doc — file-level DOCX bridge for the shared office repository. Stdlib only.

Talks to the WOPI host with a per-seat, non-secret access_token protocol parameter.
Needs no external tool server, credential file or auth layer. A human with the
document open in Collabora holds the WOPI lock, so write commands refuse rather
than clobber their edits. Writes report before/after SHA-256 hashes for the F10
attribution ledger.
"""
import argparse
import hashlib
import io
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from xml.sax.saxutils import escape

TOKEN = 'rls-local'
W_NS = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
LOCK_MESSAGE = 'document is open in Collabora; ask the operator to close it'
# Distinct from generic failures so callers can surface a lock refusal.
# Keep in sync with officeLockExitCode in server/office.go.
LOCK_EXIT_CODE = 3
REQUEST_TIMEOUT = 8       # allows GET_LOCK + PutFile to fit inside the daemon's 25s budget
DISCOVERY_TIMEOUT = 4     # discovery is informational; never hold a completed write hostage


class LockRefused(Exception):
    """A human holds the WOPI lock; writes must refuse rather than clobber."""

CONTENT_TYPES = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>'''

RELS = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>'''


def wopi_file_url(base, name):
    return base.rstrip('/') + '/wopi/files/' + urllib.parse.quote(name, safe='')


def wopi_url(base, name, suffix='', token=None):
    return wopi_file_url(base, name) + suffix + '?access_token=' + urllib.parse.quote(token or TOKEN, safe='')


def request(method, url, body=None, headers=None, timeout=REQUEST_TIMEOUT):
    req = urllib.request.Request(url, data=body, method=method, headers=headers or {})
    with urllib.request.urlopen(req, timeout=timeout) as response:
        return response.status, dict(response.headers), response.read()


def build_docx(paragraphs):
    body = ''.join(
        '<w:p><w:r><w:t xml:space="preserve">%s</w:t></w:r></w:p>' % escape(text)
        for text in paragraphs
    )
    document = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:body>' + body + '<w:sectPr/></w:body></w:document>'
    )
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('[Content_Types].xml', CONTENT_TYPES)
        archive.writestr('_rels/.rels', RELS)
        archive.writestr('word/document.xml', document)
    return buffer.getvalue()


def read_bytes(wopi, name, token=None):
    _, _, data = request('GET', wopi_url(wopi, name, '/contents', token))
    return data


def read_text(wopi, name, token=None):
    data = read_bytes(wopi, name, token)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        root = ET.fromstring(archive.read('word/document.xml'))
    return [''.join(t.text or '' for t in p.iter(W_NS + 't')) for p in root.iter(W_NS + 'p')]


def check_file_info(wopi, name, token=None):
    _, _, data = request('GET', wopi_url(wopi, name, token=token))
    return json.loads(data)


def existing_hash(wopi, name, token=None):
    """Hash the current document, or return None when it does not exist yet."""
    try:
        return hashlib.sha256(read_bytes(wopi, name, token)).hexdigest()
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise


def refuse_if_locked(wopi, name, token=None):
    try:
        _, headers, _ = request('POST', wopi_url(wopi, name, token=token),
                                headers={'X-WOPI-Operation': 'GET_LOCK'})
        lock = headers.get('X-WOPI-Lock', '')
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return
        raise
    if lock:
        raise LockRefused(LOCK_MESSAGE)


def select_urlsrc(xml_bytes):
    """Collabora 26.04 publishes `editnew`; older builds publish `edit`."""
    root = ET.fromstring(xml_bytes)
    actions = list(root.iter('action'))
    for name in ('edit', 'editnew'):
        for action in actions:
            if action.get('ext') == 'docx' and action.get('name') == name:
                return action.get('urlsrc')
    raise RuntimeError('Collabora discovery has no docx edit or editnew action')


def discover_urlsrc(wopi):
    _, _, body = request('GET', wopi.rstrip('/') + '/hosting/discovery', timeout=DISCOVERY_TIMEOUT)
    return select_urlsrc(body)


def editor_url(wopi, name, token=None):
    urlsrc = discover_urlsrc(wopi)
    params = urllib.parse.urlencode({'WOPISrc': wopi_file_url(wopi, name), 'access_token': token or TOKEN})
    if urlsrc.endswith(('?', '&')):
        return urlsrc + params
    return urlsrc + ('&' if '?' in urlsrc else '?') + params


def put_file(wopi, name, data, token=None):
    try:
        request('POST', wopi_url(wopi, name, '/contents', token), body=data,
                headers={'X-WOPI-Override': 'PUT', 'Content-Type': 'application/octet-stream'})
    except urllib.error.HTTPError as error:
        # A human can acquire the lock between GET_LOCK and PutFile. The host
        # rejects that write with 409 and the current lock; report it as the
        # same refusal as a lock seen up front, never as a generic bridge error.
        if error.code == 409 and error.headers.get('X-WOPI-Lock'):
            raise LockRefused(LOCK_MESSAGE) from error
        raise


def best_effort_editor_url(wopi, name, token=None):
    """A slow or broken editor must not undo a completed PutFile."""
    try:
        return editor_url(wopi, name, token)
    except Exception:
        return ''


def paragraphs_from_text(text):
    return text.splitlines()


def paragraphs_from_markdown(path):
    with open(path, encoding='utf-8') as handle:
        return handle.read().splitlines()


def main(argv=None):
    parser = argparse.ArgumentParser(prog='rls-doc', description='File-level DOCX bridge for the shared office repository')
    parser.add_argument('--wopi-url', default=os.environ.get('RLS_WOPI_URL', ''))
    parser.add_argument('--editor-url', default=os.environ.get('RLS_EDITOR_URL', ''))
    parser.add_argument('--token', default=os.environ.get('RLS_WOPI_TOKEN', TOKEN),
                        help='per-seat protocol token; never a credential')
    sub = parser.add_subparsers(dest='command', required=True)

    sub.add_parser('list')
    read = sub.add_parser('read')
    read.add_argument('name')
    read.add_argument('--format', choices=['text', 'json'], default='text')
    create = sub.add_parser('create')
    create.add_argument('name')
    source = create.add_mutually_exclusive_group(required=True)
    source.add_argument('--text')
    source.add_argument('--markdown')
    append = sub.add_parser('append')
    append.add_argument('name')
    append.add_argument('--text', required=True)
    sub.add_parser('editor-url').add_argument('name')

    args = parser.parse_args(argv)
    wopi = args.wopi_url.rstrip('/')
    token = args.token
    if not wopi:
        print('set RLS_WOPI_URL or pass --wopi-url', file=sys.stderr)
        return 2

    if args.command == 'list':
        _, _, data = request('GET', wopi + '/manifest.json')
        print(json.dumps(json.loads(data), indent=2))
    elif args.command == 'read':
        paragraphs = read_text(wopi, args.name, token)
        text = '\n'.join(paragraphs)
        if args.format == 'json':
            info = check_file_info(wopi, args.name, token)
            print(json.dumps({'name': args.name, 'size': info['Size'], 'version': info['Version'], 'text': text}))
        else:
            print(text)
    elif args.command == 'create':
        refuse_if_locked(wopi, args.name, token)
        before = existing_hash(wopi, args.name, token)
        paragraphs = paragraphs_from_text(args.text) if args.text is not None else paragraphs_from_markdown(args.markdown)
        payload = build_docx(paragraphs)
        put_file(wopi, args.name, payload, token)
        print(json.dumps({
            'status': 'created', 'name': args.name,
            'editorUrl': best_effort_editor_url(wopi, args.name, token),
            'beforeHash': before, 'afterHash': hashlib.sha256(payload).hexdigest(),
        }))
    elif args.command == 'append':
        refuse_if_locked(wopi, args.name, token)
        before_bytes = read_bytes(wopi, args.name, token)
        paragraphs = read_text(wopi, args.name, token) + paragraphs_from_text(args.text)
        payload = build_docx(paragraphs)
        put_file(wopi, args.name, payload, token)
        print(json.dumps({
            'status': 'appended', 'name': args.name,
            'editorUrl': best_effort_editor_url(wopi, args.name, token),
            'beforeHash': hashlib.sha256(before_bytes).hexdigest(),
            'afterHash': hashlib.sha256(payload).hexdigest(),
        }))
    elif args.command == 'editor-url':
        print(editor_url(wopi, args.name, token))
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except LockRefused as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(LOCK_EXIT_CODE)
    except urllib.error.HTTPError as error:
        print('WOPI error: HTTP %d' % error.code, file=sys.stderr)
        raise SystemExit(1)
    except Exception as error:
        print(str(error), file=sys.stderr)
        raise SystemExit(1)
