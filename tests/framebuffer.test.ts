import assert from 'node:assert/strict';
import test from 'node:test';

import { attachFramebuffer, setFramebufferFactory } from '../src/data/framebuffer.ts';

test('framebuffer uses the daemon websocket proxy, never the guest-only VNC port', async () => {
  const calls: Array<{ target: HTMLElement; url: string }> = [];
  const target = {} as HTMLElement;
  setFramebufferFactory((element, url) => {
    calls.push({ target: element, url });
    return { disconnect() {} };
  });
  try {
    const frame = await attachFramebuffer(target, 'http://127.0.0.1:8787/ws/desktop/desk-1');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].target, target);
    assert.equal(calls[0].url, 'ws://127.0.0.1:8787/ws/desktop/desk-1');
    assert.equal(typeof frame.disconnect, 'function');
  } finally {
    setFramebufferFactory(null);
  }
});

test('framebuffer upgrades https proxy URLs to secure websockets', async () => {
  let seen = '';
  setFramebufferFactory((_element, url) => {
    seen = url;
    return { disconnect() {} };
  });
  try {
    await attachFramebuffer({} as HTMLElement, 'https://rls.local/ws/desktop/desk-2');
    assert.equal(seen, 'wss://rls.local/ws/desktop/desk-2');
  } finally {
    setFramebufferFactory(null);
  }
});

test('framebuffer rejects a non-daemon proxy URL locally', async () => {
  let calls = 0;
  setFramebufferFactory(() => { calls++; return { disconnect() {} }; });
  try {
    await assert.rejects(() => attachFramebuffer({} as HTMLElement, 'not a url'));
    assert.equal(calls, 0);
  } finally {
    setFramebufferFactory(null);
  }
});
