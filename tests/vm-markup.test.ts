import assert from 'node:assert/strict';
import test from 'node:test';

import { vmMarkup } from '../src/views/vm.ts';

test('vm mounts a framebuffer and exposes driver status and release', () => {
  assert.match(vmMarkup, /id="desktop-screen"/);
  assert.match(vmMarkup, /id="desktop-driver"/);
  assert.match(vmMarkup, /id="desktop-release"/);
  assert.match(vmMarkup, /id="desktop-status"/);
});

test('vm exposes the minimum snapshot and detach controls', () => {
  assert.match(vmMarkup, /id="desktop-snapshot-name"/);
  assert.match(vmMarkup, /id="desktop-snapshot"/);
  assert.match(vmMarkup, /id="desktop-restore"/);
  assert.match(vmMarkup, /id="desktop-detach"/);
});

test('vm no longer presents a text-only noVNC placeholder as the frame', () => {
  assert.equal(vmMarkup.includes('noVNC frame ('), false);
});
