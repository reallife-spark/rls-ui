import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeForSpeech,
  isBenignSpeechError,
  speechTextOnIdle,
} from '../src/data/voice-contract.ts';

test('sanitizeForSpeech replaces fenced code and strips markdown decoration', () => {
  assert.equal(
    sanitizeForSpeech('### Title\n**bold**\n```go\nsecret-code\n```'),
    'Title\nbold\n Code block omitted.',
  );
});

test('sanitizeForSpeech trims empty decoration to an empty string', () => {
  assert.equal(sanitizeForSpeech('  **# _`_  '), '');
});

test('benign speech codes are no-speech and aborted only', () => {
  assert.equal(isBenignSpeechError('no-speech'), true);
  assert.equal(isBenignSpeechError('aborted'), true);
  assert.equal(isBenignSpeechError('not-allowed'), false);
  assert.equal(isBenignSpeechError(undefined), false);
});

test('speechTextOnIdle speaks only on a genuine busy to idle transition', () => {
  const result = speechTextOnIdle({
    previousStatus: 'busy',
    status: 'idle',
    aborted: false,
    errored: false,
    text: '  done **now**  ',
  });
  assert.equal(result, 'done now');
});

test('speechTextOnIdle stays silent for aborted and errored turns', () => {
  const base = { previousStatus: 'busy', status: 'idle', text: 'answer' } as const;
  assert.equal(speechTextOnIdle({ ...base, aborted: true, errored: false }), null);
  assert.equal(speechTextOnIdle({ ...base, aborted: false, errored: true }), null);
});

test('speechTextOnIdle stays silent without a transition or text', () => {
  assert.equal(speechTextOnIdle({
    previousStatus: 'idle', status: 'idle', aborted: false, errored: false, text: 'answer',
  }), null);
  assert.equal(speechTextOnIdle({
    previousStatus: 'busy', status: 'idle', aborted: false, errored: false, text: '   ',
  }), null);
});

test('speechTextOnIdle does not re-speak after idle (duplicate/replayed idle)', () => {
  const first = speechTextOnIdle({
    previousStatus: 'busy', status: 'idle', aborted: false, errored: false, text: 'answer',
  });
  assert.equal(first, 'answer');
  const replay = speechTextOnIdle({
    previousStatus: 'idle', status: 'idle', aborted: false, errored: false, text: 'answer',
  });
  assert.equal(replay, null);
});
