import assert from 'node:assert/strict';
import test from 'node:test';

import { diffText } from '../src/data/studio-diff.ts';

test('diffText trims unchanged context and reports the real changed block', () => {
  const diff = diffText('# Title\n\nsame\n\nold line\n\ntail\n', '# Title\n\nsame\n\nnew line\n\ntail\n');
  assert.equal(diff.added, 1);
  assert.equal(diff.removed, 1);
  assert.equal(diff.summary, '+1 / −1');
  assert.deepEqual(diff.lines, [
    { kind: 'remove', text: 'old line' },
    { kind: 'add', text: 'new line' },
  ]);
});

test('diffText counts a pure insertion without inventing removals', () => {
  const diff = diffText('a\nb\n', 'a\nb\nc\nd\n');
  assert.equal(diff.added, 2);
  assert.equal(diff.removed, 0);
  assert.deepEqual(diff.lines.map(line => line.kind), ['add', 'add']);
});

test('diffText is empty for identical content and caps its preview', () => {
  const same = diffText('a\nb\n', 'a\nb\n');
  assert.equal(same.added, 0);
  assert.equal(same.removed, 0);
  assert.equal(same.lines.length, 0);

  const long = diffText('', Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n'));
  assert.equal(long.added, 20);
  assert.equal(long.lines.length, 6);
});

test('diffText derives from content, not from caller-supplied labels', () => {
  const before = '# Fixture index\n\nNo links.\n';
  const after = '# Fixture index\n\nNo links.\n\n## Benchmarks\n\n- `agx64`: 73% NPU\n';
  const diff = diffText(before, after);
  assert.equal(diff.removed, 0);
  assert.equal(diff.added, 4); // heading, blank, bullet and the trailing newline's empty line
  assert.ok(diff.lines.some(line => line.text.includes('agx64')));
});
