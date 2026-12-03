import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  MAX_HISTORY_ENTRIES,
  historyStore,
} from '../../src/canvas/historyStore.js';

describe('Canvas Undo/Redo historyStore (Ctrl+Z / Ctrl+Y)', () => {
  beforeEach(() => {
    historyStore.getState().clear();
    historyStore.getState().setMapScope(1);
  });

  it('pushes, undoes, and redoes commands in order while guarding against re-entrancy', async () => {
    const store = historyStore.getState();
    const log = [];

    store.push({ type: 'token:move', label: 'token move', moves: [{ id: 't1', from: { x: 0, y: 0 }, to: { x: 40, y: 0 } }] });
    store.push({ type: 'aoe:upsert', label: 'cone AOE', before: null, after: { id: 'a1' } });
    assert.equal(historyStore.getState().past.length, 2);

    const executor = async (entry, dir) => {
      log.push(`${dir}:${entry.type}`);
      // Pushing while replaying must be ignored
      historyStore.getState().push({ type: 'spurious', label: 'ignored' });
    };

    const ok1 = await historyStore.getState().undo(executor);
    assert.equal(ok1, true);
    assert.equal(historyStore.getState().past.length, 1);
    assert.equal(historyStore.getState().future.length, 1);
    assert.equal(log[0], 'undo:aoe:upsert');

    const ok2 = await historyStore.getState().redo(executor);
    assert.equal(ok2, true);
    assert.equal(historyStore.getState().past.length, 2);
    assert.equal(historyStore.getState().future.length, 0);
    assert.equal(log[1], 'redo:aoe:upsert');
  });

  it('caps history stack, remaps token UUIDs across past & future, and resets on scene switch', async () => {
    const store = historyStore.getState();
    for (let i = 0; i < MAX_HISTORY_ENTRIES + 12; i += 1) {
      store.push({ type: 'token:create', label: 'token', token: { id: `tmp-${i}` } });
    }
    assert.equal(historyStore.getState().past.length, MAX_HISTORY_ENTRIES);

    store.remapTokenId(`tmp-${MAX_HISTORY_ENTRIES + 11}`, 'server-uuid-99');
    const latest = historyStore.getState().past.at(-1);
    assert.equal(latest.token.id, 'server-uuid-99');

    historyStore.getState().setMapScope(2);
    assert.equal(historyStore.getState().past.length, 0);
    assert.equal(historyStore.getState().future.length, 0);
  });
});
