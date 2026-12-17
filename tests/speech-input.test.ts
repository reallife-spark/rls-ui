import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSpeechInput,
  type SpeechRecognitionLike,
  type SpeechResultListLike,
} from '../src/data/speech-input.ts';

interface FakeResult { isFinal: boolean; transcript: string }

function makeResults(entries: FakeResult[]): SpeechResultListLike {
  return {
    length: entries.length,
    item: index => entries[index]
      ? { isFinal: entries[index].isFinal, 0: { transcript: entries[index].transcript } }
      : null,
  };
}

function makeRecognition(supported = true) {
  const calls: string[] = [];
  const recognition: SpeechRecognitionLike = {
    supported,
    lang: '',
    continuous: false,
    interimResults: false,
    onstart: null,
    onresult: null,
    onerror: null,
    onend: null,
    start() { calls.push('start'); },
    stop() { calls.push('stop'); },
    abort() { calls.push('abort'); },
  };
  return { recognition, calls };
}

test('start requests permission and reports listening; end delivers the final transcript once', () => {
  const { recognition, calls } = makeRecognition();
  const seen: string[] = [];
  let finalText: string | null = null;
  const input = createSpeechInput(recognition, { lang: 'de-DE' }, {
    onStart: () => seen.push('start'),
    onResult: text => seen.push(`result:${text}`),
    onEnd: text => { finalText = text; },
  });
  assert.equal(recognition.lang, 'de-DE');
  assert.equal(recognition.continuous, true);
  assert.equal(recognition.interimResults, true);
  assert.equal(input.listening, false);

  input.start();
  assert.deepEqual(calls, ['start']);
  recognition.onstart?.();
  assert.equal(input.listening, true);
  assert.deepEqual(seen, ['start']);

  recognition.onresult?.({ resultIndex: 0, results: makeResults([{ isFinal: false, transcript: 'hello' }]) });
  assert.equal(input.transcript, 'hello');
  recognition.onresult?.({ resultIndex: 0, results: makeResults([{ isFinal: true, transcript: '  hello world  ' }]) });
  assert.equal(input.transcript, 'hello world');
  recognition.onend?.();
  assert.equal(finalText, 'hello world');
  assert.equal(input.listening, false);
  assert.equal(calls.filter(call => call === 'start').length, 1);
});

test('benign no-speech and aborted outcomes stay quiet', () => {
  const { recognition } = makeRecognition();
  const errors: string[] = [];
  const ends: Array<string | null> = [];
  const input = createSpeechInput(recognition, {}, {
    onError: code => errors.push(code),
    onEnd: text => ends.push(text),
  });
  input.start();
  recognition.onstart?.();
  recognition.onerror?.({ error: 'no-speech' });
  recognition.onerror?.({ error: 'aborted' });
  recognition.onend?.();
  assert.deepEqual(errors, []);
  assert.deepEqual(ends, [null]);
  assert.equal(input.error, null);
});

test('permission denial is reported once per distinct error', () => {
  const { recognition } = makeRecognition();
  const errors: string[] = [];
  const input = createSpeechInput(recognition, {}, { onError: code => errors.push(code) });
  input.start();
  recognition.onerror?.({ error: 'not-allowed', message: 'denied' });
  recognition.onerror?.({ error: 'not-allowed', message: 'denied again' });
  assert.deepEqual(errors, ['not-allowed']);
  assert.equal(input.error, 'not-allowed');
});

test('abort and stop are no-ops unless this instance started listening', () => {
  const idle = makeRecognition();
  const idleInput = createSpeechInput(idle.recognition);
  idleInput.abort();
  idleInput.stop();
  idleInput.close();
  assert.deepEqual(idle.calls, []);

  const active = makeRecognition();
  const input = createSpeechInput(active.recognition);
  input.start();
  active.recognition.onstart?.();
  input.stop();
  input.abort();
  assert.deepEqual(active.calls, ['start', 'stop', 'abort']);
  input.close();
  assert.equal(active.calls.filter(call => call === 'abort').length, 1);
});

test('unsupported recognition never calls start', () => {
  const { recognition, calls } = makeRecognition(false);
  const input = createSpeechInput(recognition);
  input.start();
  assert.deepEqual(calls, []);
  assert.equal(input.supported, false);
});

test('close aborts an active listener and detaches handlers', () => {
  const { recognition, calls } = makeRecognition();
  const input = createSpeechInput(recognition);
  input.start();
  recognition.onstart?.();
  input.close();
  assert.deepEqual(calls, ['start', 'abort']);
  assert.equal(recognition.onstart, null);
  assert.equal(recognition.onend, null);
  assert.equal(input.listening, false);
});
