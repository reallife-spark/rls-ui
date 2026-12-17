import assert from 'node:assert/strict';
import test from 'node:test';

import { currentConfig, loadOverrides, setActiveWorkspace } from '../src/persistence.ts';

function stubStorage(initial: Record<string, string>) {
  const store = new Map(Object.entries(initial));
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

const leaf = (id: string, view: string) => ({ id, type: 'leaf', view });
const legacyWorkspace = (id: string, view: string) => ({
  id,
  main: { id: `${id}-root`, type: 'split', direction: 'horizontal', ratio: [1], children: [leaf(`${id}-leaf`, view)] },
});

test('pre-parity view ids migrate once and never again', () => {
  const storage = stubStorage({
    'rls-ui:config': JSON.stringify({
      workspaces: {
        vm: legacyWorkspace('vm', 'vm'),
        desktop: legacyWorkspace('desktop', 'vm-display'),
      },
    }),
  });
  try {
    // Overrides are migrated on read.
    const overrides = loadOverrides();
    assert.equal((overrides.workspaces?.vm.main.children[0] as { view: string }).view, 'collabora');
    assert.equal((overrides.workspaces?.desktop.main.children[0] as { view: string }).view, 'vm');

    // A setter persists the migrated tree with the schema marker.
    setActiveWorkspace('vm');
    const stored = JSON.parse(storage.store.get('rls-ui:config') || '{}');
    assert.equal(stored.uiSchema, 2);
    assert.equal(stored.workspaces.vm.main.children[0].view, 'collabora');
    assert.equal(stored.workspaces.desktop.main.children[0].view, 'vm');

    // Reloading the persisted config does not remap `vm` into `collabora`.
    const config = currentConfig();
    assert.equal((config.workspaces.vm.main.children[0] as { view: string }).view, 'collabora');
    assert.equal((config.workspaces.desktop.main.children[0] as { view: string }).view, 'vm');
  } finally {
    storage.restore();
  }
});
