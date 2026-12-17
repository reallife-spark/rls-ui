#!/usr/bin/env python3
"""Unit tests for the production WOPI host (stdlib only)."""
import base64
import http.client
import importlib.util
import json
import os
import pathlib
import tempfile
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = pathlib.Path(__file__).with_name('wopi-host.py')
EDITOR_URL = 'http://editor.example:9980'
TOKEN = 'rls-local'


class DiscoveryStub(BaseHTTPRequestHandler):
    """Stands in for Collabora; echoes Host so urlsrc generation is observable."""

    def do_GET(self):
        if self.path != '/hosting/discovery':
            self.send_response(404)
            self.end_headers()
            return
        host = self.headers.get('Host', 'unknown')
        body = (
            '<discovery><net-zone name="external-http"><app>'
            '<action ext="docx" name="edit" urlsrc="http://%s/browser/rev/cool.html?"/>'
            '</app></net-zone></discovery>' % host
        ).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/xml')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        pass


def load_host(docs_dir, editor_url, collabora_url, roots=None):
    os.environ['RLS_DOCS_DIR'] = str(docs_dir)
    os.environ['RLS_EDITOR_PUBLIC_URL'] = editor_url
    os.environ['RLS_COLLABORA_INTERNAL_URL'] = collabora_url
    os.environ['RLS_DEBUG'] = '0'
    if roots is None:
        os.environ.pop('RLS_DOC_ROOTS', None)
    else:
        os.environ['RLS_DOC_ROOTS'] = json.dumps(roots)
    spec = importlib.util.spec_from_file_location('rls_wopi_host', HOST)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class WopiHostTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        cls.docs = pathlib.Path(cls._tmp.name)
        cls.collabora = ThreadingHTTPServer(('127.0.0.1', 0), DiscoveryStub)
        cls.collabora_thread = threading.Thread(target=cls.collabora.serve_forever, daemon=True)
        cls.collabora_thread.start()
        cls.host = load_host(cls.docs, EDITOR_URL, 'http://127.0.0.1:%d' % cls.collabora.server_address[1])
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), cls.host.Handler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)
        cls.collabora.shutdown()
        cls.collabora.server_close()
        cls.collabora_thread.join(timeout=5)
        cls._tmp.cleanup()

    def setUp(self):
        self.host.LOCKS.clear()
        for path in self.docs.iterdir():
            if path.is_file():
                path.unlink()

    def request(self, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        try:
            conn.request(method, path, body=body, headers=headers or {})
            resp = conn.getresponse()
            data = resp.read()
            return resp.status, dict(resp.getheaders()), data
        finally:
            conn.close()

    def wopi_path(self, name, suffix=''):
        return '/wopi/files/%s%s?access_token=%s' % (urllib.parse.quote(name), suffix, TOKEN)

    def seed(self, name, data=b'original'):
        path = self.docs / name
        path.write_bytes(data)
        return path

    def test_check_file_info_cors_and_editor_origin(self):
        self.seed('info.docx')
        status, headers, body = self.request('GET', self.wopi_path('info.docx'))
        self.assertEqual(status, 200)
        info = json.loads(body)
        self.assertTrue(info['UserCanWrite'])
        self.assertTrue(info['SupportsLocks'])
        self.assertEqual(info['PostMessageOrigin'], EDITOR_URL)
        self.assertEqual(headers['Access-Control-Allow-Origin'], '*')
        self.assertIn('GET, POST, OPTIONS', headers['Access-Control-Allow-Methods'])
        self.assertIn('X-WOPI-', headers['Access-Control-Allow-Headers'])

    def test_per_seat_token_sets_distinct_collabora_identity(self):
        self.seed('seats.docx')
        digest = self.host.hashlib.sha256(b'seats.docx').hexdigest()[:8]
        human_token = 'rls.human.%s.%s' % (
            digest, self.host.base64.urlsafe_b64encode(b'Ada Lovelace').decode().rstrip('='))
        ai_token = 'rls.assistant.%s.%s' % (
            digest, self.host.base64.urlsafe_b64encode(b'OpenCode Assistant').decode().rstrip('='))
        self.assertEqual(self.host.identity_from_token(human_token, 'seats.docx'), ('human', 'Ada Lovelace'))
        self.assertEqual(self.host.identity_from_token(ai_token, 'seats.docx'), ('assistant', 'OpenCode Assistant'))
        encoded = urllib.parse.quote(human_token, safe='')
        status, _, body = self.request('GET', '/wopi/files/seats.docx?access_token=' + encoded)
        self.assertEqual(status, 200)
        info = json.loads(body)
        self.assertEqual(info['UserId'], 'human')
        self.assertEqual(info['UserFriendlyName'], 'Ada Lovelace')
        self.assertTrue(info['IsAnonymousUser'])

    def test_token_is_document_scoped_and_invalid_tokens_are_rejected(self):
        digest = self.host.hashlib.sha256(b'seats.docx').hexdigest()[:8]
        name = self.host.base64.urlsafe_b64encode(b'Ada').decode().rstrip('=')
        valid = 'rls.human.%s.%s' % (digest, name)
        self.assertEqual(self.host.identity_from_token(valid, 'seats.docx'), ('human', 'Ada'))
        self.assertIsNone(self.host.identity_from_token(valid, 'other.docx'))
        self.assertIsNone(self.host.identity_from_token('rls.human.badbad00.' + name, 'seats.docx'))
        self.assertIsNone(self.host.identity_from_token('rls.human.%s.!!!!' % digest, 'seats.docx'))
        self.assertEqual(self.host.identity_from_token('rls-local', 'seats.docx'), ('rls-operator', 'RLS Operator'))

        self.seed('seats.docx')
        status, _, _ = self.request('GET', '/wopi/files/seats.docx?access_token=' + urllib.parse.quote(valid + 'x'))
        self.assertEqual(status, 401)
        status, _, _ = self.request('GET', '/wopi/files/seats.docx?access_token=' + urllib.parse.quote(valid))
        self.assertEqual(status, 200)

    def test_discovery_proxy_adds_cors_and_uses_public_host(self):
        status, headers, body = self.request('GET', '/hosting/discovery')
        self.assertEqual(status, 200)
        self.assertEqual(headers['Access-Control-Allow-Origin'], '*')
        self.assertIn(b'http://editor.example:9980/browser/rev/cool.html?', body)
        self.assertNotIn(b'127.0.0.1', body)

    def test_options_preflight(self):
        status, headers, _ = self.request('OPTIONS', self.wopi_path('info.docx'))
        self.assertEqual(status, 204)
        self.assertEqual(headers['Access-Control-Allow-Origin'], '*')

    def test_lock_via_override_matching_write_mismatch_and_unlock(self):
        path = self.seed('lock.docx')
        lock = 'lock-token-1'
        status, headers, _ = self.request('POST', self.wopi_path('lock.docx'),
                                          headers={'X-WOPI-Override': 'LOCK', 'X-WOPI-Lock': lock})
        self.assertEqual(status, 200)
        self.assertEqual(headers['X-WOPI-Lock'], lock)

        status, _, _ = self.request('POST', self.wopi_path('lock.docx', '/contents'), body=b'edited bytes',
                                    headers={'X-WOPI-Override': 'PUT', 'X-WOPI-Lock': lock})
        self.assertEqual(status, 200)
        self.assertEqual(path.read_bytes(), b'edited bytes')

        status, headers, _ = self.request('POST', self.wopi_path('lock.docx', '/contents'), body=b'clobber',
                                          headers={'X-WOPI-Override': 'PUT', 'X-WOPI-Lock': 'wrong'})
        self.assertEqual(status, 409)
        self.assertEqual(headers['X-WOPI-Lock'], lock)
        self.assertEqual(path.read_bytes(), b'edited bytes')

        status, _, _ = self.request('POST', self.wopi_path('lock.docx'),
                                    headers={'X-WOPI-Override': 'UNLOCK', 'X-WOPI-Lock': lock})
        self.assertEqual(status, 200)
        status, headers, _ = self.request('POST', self.wopi_path('lock.docx'),
                                          headers={'X-WOPI-Operation': 'GET_LOCK'})
        self.assertEqual(status, 200)
        self.assertEqual(headers['X-WOPI-Lock'], '')

    def test_lock_via_operation_header(self):
        self.seed('operation.docx')
        status, headers, _ = self.request('POST', self.wopi_path('operation.docx'),
                                          headers={'X-WOPI-Operation': 'LOCK', 'X-WOPI-Lock': 'op-token'})
        self.assertEqual(status, 200)
        self.assertEqual(headers['X-WOPI-Lock'], 'op-token')

    def test_putfile_creates_new_file_and_lists_in_manifest(self):
        status, _, _ = self.request('POST', self.wopi_path('fresh.docx', '/contents'), body=b'brand new',
                                    headers={'X-WOPI-Override': 'PUT'})
        self.assertEqual(status, 200)
        self.assertEqual((self.docs / 'fresh.docx').read_bytes(), b'brand new')
        status, _, body = self.request('GET', '/manifest.json')
        self.assertEqual(status, 200)
        self.assertIn('fresh.docx', json.loads(body)['files'])

    def test_traversal_rejected(self):
        paths = (
            '/wopi/files/..?access_token=' + TOKEN,
            '/wopi/files/%2E%2E?access_token=' + TOKEN,
            '/wopi/files/%2Fetc%2Fpasswd?access_token=' + TOKEN,
        )
        for path in paths:
            status, _, _ = self.request('GET', path)
            self.assertIn(status, (400, 404), path)

    def test_ownership_preserved_on_replace(self):
        if os.geteuid() != 0:
            self.skipTest('requires root to verify chown of a non-owned file')
        import pwd
        try:
            nobody = pwd.getpwnam('nobody')
        except KeyError:
            self.skipTest('no nobody user on this host')
        path = self.seed('owned.docx')
        os.chown(path, nobody.pw_uid, nobody.pw_gid)
        original = path.stat()
        status, _, _ = self.request('POST', self.wopi_path('owned.docx', '/contents'), body=b'replaced',
                                    headers={'X-WOPI-Override': 'PUT'})
        self.assertEqual(status, 200)
        updated = path.stat()
        self.assertEqual(updated.st_uid, original.st_uid)
        self.assertEqual(updated.st_gid, original.st_gid)


class VaultRootsHostTest(unittest.TestCase):
    """Vault-root mode: repo-relative ids, ignored snapshots, confined paths."""
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        cls.vault = pathlib.Path(cls._tmp.name)
        (cls.vault / 'docs').mkdir()
        (cls.vault / '01_Inbox' / 'afk').mkdir(parents=True)
        (cls.vault / 'docs' / 'welcome.docx').write_bytes(b'vault docx')
        (cls.vault / 'notes.md').write_text('note')
        (cls.vault / '01_Inbox' / 'afk' / 'snapshot.md').write_text('frozen')
        cls.collabora = ThreadingHTTPServer(('127.0.0.1', 0), DiscoveryStub)
        cls.collabora_thread = threading.Thread(target=cls.collabora.serve_forever, daemon=True)
        cls.collabora_thread.start()
        cls.host = load_host(cls.vault / 'flat-is-unused', EDITOR_URL,
                             'http://127.0.0.1:%d' % cls.collabora.server_address[1],
                             roots={'home': str(cls.vault)})
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), cls.host.Handler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)
        cls.collabora.shutdown()
        cls.collabora.server_close()
        cls.collabora_thread.join(timeout=5)
        cls._tmp.cleanup()
        os.environ.pop('RLS_DOC_ROOTS', None)

    def request(self, method, path):
        conn = http.client.HTTPConnection('127.0.0.1', self.port, timeout=10)
        try:
            conn.request(method, path)
            response = conn.getresponse()
            return response.status, dict(response.getheaders()), response.read()
        finally:
            conn.close()

    def wopi_path(self, file_id, suffix=''):
        return '/wopi/files/%s%s?access_token=%s' % (file_id, suffix, TOKEN)

    def test_manifest_indexes_vault_and_skips_ignored_dirs(self):
        status, _, body = self.request('GET', '/manifest.json')
        self.assertEqual(status, 200)
        files = json.loads(body)['files']
        paths = [entry['path'] for entry in files]
        self.assertIn('docs/welcome.docx', paths)
        self.assertIn('notes.md', paths)
        self.assertNotIn('01_Inbox/afk/snapshot.md', paths)
        welcome = next(entry for entry in files if entry['path'] == 'docs/welcome.docx')
        self.assertEqual(welcome['repo'], 'home')
        self.assertEqual(welcome['id'], base64.urlsafe_b64encode(
            b'home:docs/welcome.docx').decode('ascii').rstrip('='))

    def test_file_id_is_confined_to_its_root(self):
        status, _, body = self.request('GET', '/manifest.json')
        welcome = next(entry for entry in json.loads(body)['files']
                       if entry['path'] == 'docs/welcome.docx')
        status, _, data = self.request('GET', self.wopi_path(welcome['id'], '/contents'))
        self.assertEqual(status, 200)
        self.assertEqual(data, b'vault docx')
        escaped = base64.urlsafe_b64encode(b'home:../outside.docx').decode('ascii').rstrip('=')
        status, _, _ = self.request('GET', self.wopi_path(escaped))
        self.assertIn(status, (400, 404))


if __name__ == '__main__':
    unittest.main()
