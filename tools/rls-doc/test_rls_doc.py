#!/usr/bin/env python3
"""End-to-end tests for the rls-doc CLI against the real WOPI host."""
import importlib.util
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import unittest
import unittest.mock
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = pathlib.Path(__file__).resolve().parents[2]
CLI = pathlib.Path(__file__).with_name('rls_doc.py')
WOPI_HOST = ROOT / 'deploy/office/wopi-host.py'
EDITOR_URL = 'http://editor.example:9980'


class DiscoveryStub(BaseHTTPRequestHandler):
    def do_GET(self):
        body = (
            '<discovery><net-zone name="external-http"><app>'
            '<action ext="docx" name="view" urlsrc="http://unused/view.html?"/>'
            '<action ext="docx" name="editnew" urlsrc="%s/browser/rev/cool.html?"/>'
            '</app></net-zone></discovery>' % EDITOR_URL
        ).encode()
        self.send_response(200)
        self.send_header('Content-Type', 'text/xml')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, fmt, *args):
        pass


def load_module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class RlsDocTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls._tmp = tempfile.TemporaryDirectory()
        cls.docs = pathlib.Path(cls._tmp.name) / 'docs'
        cls.docs.mkdir()
        cls.stub = ThreadingHTTPServer(('127.0.0.1', 0), DiscoveryStub)
        cls.stub_thread = threading.Thread(target=cls.stub.serve_forever, daemon=True)
        cls.stub_thread.start()
        os.environ['RLS_DOCS_DIR'] = str(cls.docs)
        os.environ['RLS_EDITOR_PUBLIC_URL'] = EDITOR_URL
        os.environ['RLS_COLLABORA_INTERNAL_URL'] = 'http://127.0.0.1:%d' % cls.stub.server_address[1]
        os.environ['RLS_DEBUG'] = '0'
        cls.host = load_module(WOPI_HOST, 'rls_wopi_host_for_doc')
        cls.server = ThreadingHTTPServer(('127.0.0.1', 0), cls.host.Handler)
        cls.server_thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.server_thread.start()
        cls.wopi_url = 'http://127.0.0.1:%d' % cls.server.server_address[1]
        cls.cli = load_module(CLI, 'rls_doc')

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.server_thread.join(timeout=5)
        cls.stub.shutdown()
        cls.stub.server_close()
        cls.stub_thread.join(timeout=5)
        cls._tmp.cleanup()

    def setUp(self):
        self.host.LOCKS.clear()
        for path in self.docs.iterdir():
            if path.is_file():
                path.unlink()

    def seed(self, name, paragraphs):
        path = self.docs / name
        path.write_bytes(self.cli.build_docx(paragraphs))
        return path

    def run_cli(self, *args):
        env = dict(os.environ)
        env['RLS_WOPI_URL'] = self.wopi_url
        env['RLS_EDITOR_URL'] = EDITOR_URL
        return subprocess.run(
            [sys.executable, str(CLI), *args], capture_output=True, text=True, env=env, timeout=20,
        )

    def test_list_prints_manifest(self):
        self.seed('seed.docx', ['Seed'])
        result = self.run_cli('list')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('seed.docx', json.loads(result.stdout)['files'])

    def test_read_text_and_json(self):
        self.seed('seed.docx', ['Hello from rls-doc'])
        text = self.run_cli('read', 'seed.docx')
        self.assertEqual(text.returncode, 0, text.stderr)
        self.assertEqual(text.stdout.strip(), 'Hello from rls-doc')

        as_json = self.run_cli('read', 'seed.docx', '--format', 'json')
        self.assertEqual(as_json.returncode, 0, as_json.stderr)
        data = json.loads(as_json.stdout)
        self.assertEqual(data['name'], 'seed.docx')
        self.assertEqual(data['text'], 'Hello from rls-doc')
        self.assertGreater(int(data['size']), 0)
        self.assertTrue(data['version'])

    def test_create_read_append_roundtrip(self):
        created = self.run_cli('create', 'round.docx', '--text', 'First paragraph')
        self.assertEqual(created.returncode, 0, created.stderr)
        info = json.loads(created.stdout)
        self.assertEqual(info['status'], 'created')
        self.assertEqual(info['name'], 'round.docx')
        self.assertIn(EDITOR_URL, info['editorUrl'])
        self.assertIn('WOPISrc', info['editorUrl'])

        self.assertEqual(self.run_cli('read', 'round.docx').stdout.strip(), 'First paragraph')
        appended = self.run_cli('append', 'round.docx', '--text', 'Second paragraph')
        self.assertEqual(appended.returncode, 0, appended.stderr)
        self.assertEqual(self.run_cli('read', 'round.docx').stdout.strip(),
                         'First paragraph\nSecond paragraph')
        self.assertIn('round.docx', json.loads(self.run_cli('list').stdout)['files'])

    def test_create_from_markdown(self):
        markdown = self.docs.parent / 'brief.md'
        markdown.write_text('# Heading\nSome body text\n', encoding='utf-8')
        created = self.run_cli('create', 'brief.docx', '--markdown', str(markdown))
        self.assertEqual(created.returncode, 0, created.stderr)
        self.assertEqual(self.run_cli('read', 'brief.docx').stdout.strip(),
                         '# Heading\nSome body text')

    def test_select_urlsrc_supports_edit_and_editnew(self):
        edit = b'<discovery><action ext="docx" name="edit" urlsrc="http://a/edit?"/></discovery>'
        editnew = b'<discovery><action ext="docx" name="editnew" urlsrc="http://b/editnew?"/></discovery>'
        self.assertEqual(self.cli.select_urlsrc(edit), 'http://a/edit?')
        self.assertEqual(self.cli.select_urlsrc(editnew), 'http://b/editnew?')

    def test_editor_url_selects_docx_edit_action(self):
        self.seed('seed.docx', ['Seed'])
        result = self.run_cli('editor-url', 'seed.docx')
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(result.stdout.strip().startswith(EDITOR_URL))
        self.assertIn('WOPISrc=', result.stdout)
        self.assertNotIn('view.html', result.stdout)

    def test_write_refused_while_collabora_holds_lock(self):
        path = self.seed('locked.docx', ['Original'])
        before = path.read_bytes()
        import http.client
        conn = http.client.HTTPConnection('127.0.0.1', self.server.server_address[1], timeout=10)
        conn.request('POST', '/wopi/files/locked.docx?access_token=rls-local',
                     headers={'X-WOPI-Operation': 'LOCK', 'X-WOPI-Lock': 'collab-lock'})
        response = conn.getresponse()
        response.read()
        conn.close()
        self.assertEqual(response.status, 200)

        result = self.run_cli('append', 'locked.docx', '--text', 'Should not land')
        self.assertEqual(result.returncode, self.cli.LOCK_EXIT_CODE)
        self.assertEqual(result.stderr.strip(), self.cli.LOCK_MESSAGE)
        self.assertEqual(self.cli.read_text(self.wopi_url, 'locked.docx'), ['Original'])
        self.assertEqual(path.read_bytes(), before)

    def test_put_file_lock_race_is_reported_as_a_lock_refusal(self):
        conflict = urllib.error.HTTPError(
            'http://wopi/contents', 409, 'conflict', {'X-WOPI-Lock': 'human-lock'}, None)
        with unittest.mock.patch.object(self.cli, 'request', side_effect=conflict):
            with self.assertRaises(self.cli.LockRefused):
                self.cli.put_file(self.wopi_url, 'race.docx', b'data')

        other = urllib.error.HTTPError('http://wopi/contents', 409, 'conflict', {}, None)
        with unittest.mock.patch.object(self.cli, 'request', side_effect=other):
            with self.assertRaises(urllib.error.HTTPError):
                self.cli.put_file(self.wopi_url, 'race.docx', b'data')

    def test_writes_report_before_and_after_hashes(self):
        token = 'rls-local'
        created = self.run_cli('--token', token, 'create', 'hashes.docx', '--text', 'First')
        self.assertEqual(created.returncode, 0, created.stderr)
        info = json.loads(created.stdout)
        self.assertIsNone(info['beforeHash'])
        self.assertEqual(len(info['afterHash']), 64)

        appended = self.run_cli('--token', token, 'append', 'hashes.docx', '--text', 'Second')
        self.assertEqual(appended.returncode, 0, appended.stderr)
        merged = json.loads(appended.stdout)
        self.assertEqual(merged['beforeHash'], info['afterHash'])
        self.assertNotEqual(merged['afterHash'], merged['beforeHash'])

    def test_per_seat_token_selects_the_assistant_identity(self):
        digest = self.host.hashlib.sha256(b'seat.docx').hexdigest()[:8]
        name = self.host.base64.urlsafe_b64encode(b'OpenCode Assistant').decode().rstrip('=')
        token = 'rls.assistant.%s.%s' % (digest, name)
        created = self.run_cli('--token', token, 'create', 'seat.docx', '--text', 'Attributed')
        self.assertEqual(created.returncode, 0, created.stderr)
        info = self.cli.check_file_info(self.wopi_url, 'seat.docx', token)
        self.assertEqual(info['UserId'], 'assistant')
        self.assertEqual(info['UserFriendlyName'], 'OpenCode Assistant')

        wrong = token.replace('assistant', 'human')
        denied = self.run_cli('--token', wrong, 'create', 'other.docx', '--text', 'Nope')
        self.assertNotEqual(denied.returncode, 0)

    def test_discovery_failure_does_not_break_the_write_result(self):
        with unittest.mock.patch.object(self.cli, 'editor_url', side_effect=RuntimeError('editor down')):
            self.assertEqual(self.cli.best_effort_editor_url(self.wopi_url, 'report.docx'), '')


if __name__ == '__main__':
    unittest.main()
