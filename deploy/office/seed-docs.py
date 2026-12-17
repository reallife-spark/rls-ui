#!/usr/bin/env python3
"""Create a minimal valid DOCX seed with the Python stdlib (no pip needed)."""
import pathlib
import sys
import zipfile
from xml.sax.saxutils import escape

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


def write_docx(path, paragraphs):
    """Write a minimal DOCX unless the target already exists. Returns True when written."""
    target = pathlib.Path(path)
    if target.exists():
        print('exists, keeping %s' % target, flush=True)
        return False
    target.parent.mkdir(parents=True, exist_ok=True)
    body = ''.join(
        '<w:p><w:r><w:t xml:space="preserve">%s</w:t></w:r></w:p>' % escape(text)
        for text in paragraphs
    )
    document = (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        '<w:body>' + body + '<w:sectPr/></w:body></w:document>'
    )
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as archive:
        archive.writestr('[Content_Types].xml', CONTENT_TYPES)
        archive.writestr('_rels/.rels', RELS)
        archive.writestr('word/document.xml', document)
    print('wrote %s' % target, flush=True)
    return True


if __name__ == '__main__':
    output = sys.argv[1] if len(sys.argv) > 1 else 'welcome.docx'
    write_docx(output, [
        'Welcome to Real-Life Spark UI',
        'Edit this file in Collabora or with rls-doc.',
    ])
