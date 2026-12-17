import assert from 'node:assert/strict';
import test from 'node:test';

import { officeMarkup } from '../src/views/markup.ts';

test('officeMarkup exposes the editor mount and shared-document controls', () => {
  assert.match(officeMarkup, /office-editor-frame/);
  assert.match(officeMarkup, /office-doc-selector/);
  assert.match(officeMarkup, /office-status/);
  assert.match(officeMarkup, /office-screen-area/);
  assert.match(officeMarkup, /office-open-tab/);
});

test('officeMarkup has no virtual-desktop residue', () => {
  for (const banned of ['novnc', 'vnc', '6080', 'framebuffer', 'ai-pointer']) {
    assert.equal(officeMarkup.toLowerCase().includes(banned), false, `officeMarkup still mentions ${banned}`);
  }
});
