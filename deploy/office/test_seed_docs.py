#!/usr/bin/env python3
"""Unit tests for the shared-document seeder."""
import importlib.util
import pathlib
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile

SEEDER = pathlib.Path(__file__).with_name('seed-docs.py')
W_NS = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'


def load_seeder():
    spec = importlib.util.spec_from_file_location('rls_seed_docs', SEEDER)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class SeedDocsTest(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self._tmp.name)
        self.seeder = load_seeder()

    def tearDown(self):
        self._tmp.cleanup()

    def read_paragraphs(self, path):
        with zipfile.ZipFile(path) as archive:
            root = ET.fromstring(archive.read('word/document.xml'))
        return [''.join(t.text or '' for t in p.iter(W_NS + 't')) for p in root.iter(W_NS + 'p')]

    def test_write_docx_creates_valid_zip_with_paragraphs(self):
        path = self.dir / 'welcome.docx'
        self.seeder.write_docx(path, ['First line', 'Second line'])
        self.assertTrue(path.is_file())
        self.assertEqual(self.read_paragraphs(path), ['First line', 'Second line'])
        with zipfile.ZipFile(path) as archive:
            self.assertIn('[Content_Types].xml', archive.namelist())
            self.assertIn('_rels/.rels', archive.namelist())

    def test_write_docx_never_overwrites_existing_file(self):
        path = self.dir / 'welcome.docx'
        self.seeder.write_docx(path, ['original'])
        path.write_bytes(b'DO NOT TOUCH')
        self.seeder.write_docx(path, ['replacement'])
        self.assertEqual(path.read_bytes(), b'DO NOT TOUCH')

    def test_write_docx_escapes_xml_special_characters(self):
        text = 'A < B & C > D "quoted"'
        path = self.dir / 'escape.docx'
        self.seeder.write_docx(path, [text])
        self.assertEqual(self.read_paragraphs(path), [text])


if __name__ == '__main__':
    unittest.main()
