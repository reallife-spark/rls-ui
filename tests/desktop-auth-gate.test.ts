import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const viewSource = readFileSync(new URL('../src/views/opencode.ts', import.meta.url), 'utf8');
const markupSource = readFileSync(new URL('../src/views/markup.ts', import.meta.url), 'utf8');
const gateSource = readFileSync(new URL('../server/auth_http.go', import.meta.url), 'utf8');

/** Pull the wire name from each side instead of importing the view module. */
function constant(source: string, pattern: RegExp, name: string): string {
  const match = pattern.exec(source);
  assert.ok(match, `${name} is no longer declared`);
  return match[1];
}

test('the gate message has one name on both sides of the origin boundary', () => {
  const go = constant(gateSource, /openCodeAuthMessage\s*=\s*"([^"]+)"/, 'openCodeAuthMessage');
  const ts = constant(viewSource, /OPENCODE_AUTH_MESSAGE = '([^']+)'/, 'OPENCODE_AUTH_MESSAGE');
  assert.equal(ts, go, 'the cockpit listener and the gate page disagree on the message name');
  assert.equal(go, 'rls-auth-required');
});

test('the cockpit accepts the gate message only from the frame origin', () => {
  assert.match(viewSource, /window\.addEventListener\('message'/);
  assert.match(viewSource, /event\.origin !== uiOrigin\(\)/);
});

test('a rejected frame is not treated as loaded', () => {
  // The gate's page is a real document, so `load` fires; the rejection has to
  // win over the load handler or the pane hides the banner and looks healthy.
  assert.match(viewSource, /frame\.dataset\.authRequired = 'true'/);
  assert.match(viewSource, /if \(frame\.dataset\.authRequired === 'true'\) return;/);
  assert.match(viewSource, /frame\.dataset\.loaded = 'false'/);
});

test('the auth banner reloads the cockpit instead of retrying the frame', () => {
  assert.match(viewSource, /showBanner\([^)]*'page'\)/);
  assert.match(viewSource, /banner\.dataset\.action === 'page'[\s\S]{0,160}window\.location\.reload\(\)/);
});

test('the desktop frame stays unsandboxed so it keeps its session cookie', () => {
  const frame = /<iframe[^>]*id="opencode-desktop-frame"[^>]*>/.exec(markupSource);
  assert.ok(frame, 'the desktop frame element is missing');
  assert.ok(!/sandbox=/.test(frame[0]), 'a sandboxed frame loses the host cookie and cannot postMessage');
});

test('the gate never prompts for credentials', () => {
  assert.ok(!/Header\(\)\.Set\("WWW-Authenticate"/.test(gateSource), 'the gate must not issue a browser challenge');
  const page = /const authRequiredPageTemplate = `([\s\S]*?)`/.exec(gateSource);
  assert.ok(page, 'the sign-in page template is missing');
  assert.match(page[1], /target="_top"/, 'the sign-in link must escape the frame');
  assert.ok(!/<input/i.test(page[1]), 'the sign-in page must not collect credentials');
});
