import assert from 'node:assert/strict';
import test from 'node:test';

import { loadOverrides, setActiveWorkspace, setOfficeOverride } from '../src/persistence.ts';

function stubLocalStorage() {
  const store = new Map<string, string>();
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    },
  });
  return { store, restore: () => Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: original }) };
}

test('setOfficeOverride writes office endpoints into rls-ui:config without dropping other overrides', () => {
  const ls = stubLocalStorage();
  try {
    setActiveWorkspace('vm');
    setOfficeOverride({ editorBaseUrl: 'http://editor:9980', wopiBaseUrl: 'http://wopi:8090' });
    const overrides = loadOverrides();
    assert.equal(overrides.active, 'vm');
    assert.equal(overrides.office?.editorBaseUrl, 'http://editor:9980');
    assert.equal(overrides.office?.wopiBaseUrl, 'http://wopi:8090');
  } finally {
    ls.restore();
  }
});

test('setOfficeOverride merges partial patches so earlier office fields survive', () => {
  const ls = stubLocalStorage();
  try {
    setOfficeOverride({ editorBaseUrl: 'http://editor:9980', wopiBaseUrl: 'http://wopi:8090' });
    setOfficeOverride({ document: 'notes.docx' });
    const office = loadOverrides().office!;
    assert.equal(office.editorBaseUrl, 'http://editor:9980');
    assert.equal(office.wopiBaseUrl, 'http://wopi:8090');
    assert.equal(office.document, 'notes.docx');
  } finally {
    ls.restore();
  }
});
