import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSpeechOutput, pcmToWav, type AudioPlayerLike, type SpeechSynthesisLike } from '../src/data/speech-output.ts';

function makeSynthesis() {
  const spoken: string[] = [];
  let cancelled = 0;
  const synthesis: SpeechSynthesisLike = {
    speak: utterance => { spoken.push(utterance.text); },
    cancel: () => { cancelled += 1; },
  };
  return { synthesis, spoken, cancelled: () => cancelled };
}

function makePlayer() {
  const played: ArrayBuffer[] = [];
  let stopped = 0;
  const player: AudioPlayerLike = {
    async play(wav) { played.push(wav); },
    stop() { stopped += 1; },
  };
  return { player, played, stopped: () => stopped };
}

function pcmResponse(bytes: Uint8Array, ok = true) {
  return {
    ok,
    arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  } as unknown as Response;
}

test('pcmToWav writes the RIFF header and preserves PCM bytes', () => {
  const pcm = new Uint8Array([1, 2, 3, 4]).buffer;
  const wav = pcmToWav(pcm);
  const view = new DataView(wav);
  const text = (offset: number, length: number) => String.fromCharCode(...new Uint8Array(wav, offset, length));
  assert.equal(text(0, 4), 'RIFF');
  assert.equal(view.getUint32(4, true), 40);
  assert.equal(text(8, 4), 'WAVE');
  assert.equal(text(12, 4), 'fmt ');
  assert.equal(view.getUint32(24, true), 22050);
  assert.equal(view.getUint16(34, true), 16);
  assert.equal(text(36, 4), 'data');
  assert.equal(view.getUint32(40, true), 4);
  assert.deepEqual([...new Uint8Array(wav, 44)], [1, 2, 3, 4]);
});

test('Piper is preferred and receives sanitized text', async () => {
  const posts: Array<{ url: string; body: string }> = [];
  const fakeFetch = (async (url: string, init: RequestInit) => {
    posts.push({ url, body: String(init.body) });
    return pcmResponse(new Uint8Array([7, 8]));
  }) as unknown as typeof fetch;
  const { synthesis, spoken } = makeSynthesis();
  const { player, played } = makePlayer();
  const output = createSpeechOutput({ piperUrl: 'http://127.0.0.1:8787/', fetch: fakeFetch, synthesis, player });

  assert.equal(output.status().provider, 'piper');
  const provider = await output.speak('### Title\n**bold**\n```go\nsecret\n```');
  assert.equal(provider, 'piper');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, 'http://127.0.0.1:8787/api/voice/synthesize');
  assert.deepEqual(JSON.parse(posts[0].body), { text: 'Title\nbold\n Code block omitted.' });
  assert.equal(played.length, 1);
  assert.deepEqual(spoken, []);
});

test('Piper failure falls back to platform speech with the same sanitized text', async () => {
  const fakeFetch = (async () => pcmResponse(new Uint8Array(), false)) as unknown as typeof fetch;
  const { synthesis, spoken } = makeSynthesis();
  const { player, played } = makePlayer();
  const output = createSpeechOutput({ piperUrl: 'http://127.0.0.1:8787', fetch: fakeFetch, synthesis, player, lang: 'de-DE' });

  assert.equal(await output.speak('**hello**'), 'browser');
  assert.deepEqual(spoken, ['hello']);
  assert.equal(played.length, 0);
});

test('muted and empty speech are silent; stop cancels the platform speaker', async () => {
  const { synthesis, spoken, cancelled } = makeSynthesis();
  const { player, played, stopped } = makePlayer();
  const output = createSpeechOutput({ synthesis, player });

  assert.equal(await output.speak('   '), 'none');
  assert.equal(await output.speak('hello'), 'browser');
  assert.deepEqual(spoken, ['hello']);
  output.mute(true);
  assert.equal(output.status().muted, true);
  assert.equal(output.status().available, false);
  assert.equal(await output.speak('hello again'), 'none');
  assert.deepEqual(spoken, ['hello']);
  assert.equal(cancelled(), 1);
  assert.equal(stopped(), 1);
  output.close();
  assert.equal(cancelled(), 2);
  assert.equal(stopped(), 2);
  assert.equal(played.length, 0);
});

test('no Piper and no platform speaker reports none without throwing', async () => {
  const output = createSpeechOutput({ synthesis: null as never, player: null as never });
  assert.equal(output.status().provider, 'none');
  assert.equal(await output.speak('hello'), 'none');
});
