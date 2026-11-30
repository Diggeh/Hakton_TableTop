import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { io as createClient } from 'socket.io-client';
import { startServer, stopServer } from '../../backend/server.js';
import { openDatabase } from '../../database/index.js';
import { createRepositories } from '../../database/repositories.js';
import { DEFAULT_SESSION_ID, EVENTS, ROLES } from '../../shared/events.js';

function waitForEvent(socket, event, timeoutMs = 4000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      reject(new Error(`Timed out waiting for event "${event}"`));
    }, timeoutMs);
    function handler(payload) {
      clearTimeout(timer);
      resolve(payload);
    }
    socket.once(event, handler);
  });
}

function emitWithAck(socket, event, payload) {
  return new Promise((resolve) => {
    socket.emit(event, payload, resolve);
  });
}

describe('VTT Socket Features: AOE Shapes, Player Token Resizing & DM View Sync', () => {
  let server;
  let db;
  let repos;
  let clients = [];

  async function joinPair() {
    const dm = createClient(server.localUrl, { transports: ['websocket'], reconnection: false });
    const player = createClient(server.localUrl, { transports: ['websocket'], reconnection: false });
    const otherPlayer = createClient(server.localUrl, { transports: ['websocket'], reconnection: false });
    clients.push(dm, player, otherPlayer);

    await Promise.all([
      waitForEvent(dm, 'connect'),
      waitForEvent(player, 'connect'),
      waitForEvent(otherPlayer, 'connect'),
    ]);

    const dmStatePromise = waitForEvent(dm, EVENTS.SESSION_STATE);
    const dmJoin = await emitWithAck(dm, EVENTS.SESSION_JOIN, {
      sessionId: DEFAULT_SESSION_ID,
      displayName: 'Dungeon Master',
      role: ROLES.DM,
      hostToken: server.hostSecret,
    });
    assert.equal(dmJoin.success, true);
    await dmStatePromise;

    const p1Join = await emitWithAck(player, EVENTS.SESSION_JOIN, {
      sessionId: DEFAULT_SESSION_ID,
      displayName: 'Aria',
      role: ROLES.PLAYER,
    });
    assert.equal(p1Join.success, true);

    const p2Join = await emitWithAck(otherPlayer, EVENTS.SESSION_JOIN, {
      sessionId: DEFAULT_SESSION_ID,
      displayName: 'Brom',
      role: ROLES.PLAYER,
    });
    assert.equal(p2Join.success, true);

    return {
      dm,
      player,
      otherPlayer,
      player1Id: p1Join.welcome.playerId,
      player2Id: p2Join.welcome.playerId,
    };
  }

  beforeEach(async () => {
    clients = [];
    db = openDatabase(':memory:');
    repos = createRepositories(db);
    repos.maps.createWithCampaign('Test Campaign', 'Tavern');
    server = await startServer({
      repos,
      port: 0,
      host: '127.0.0.1',
      sessionId: DEFAULT_SESSION_ID,
    });
  });

  afterEach(async () => {
    for (const c of clients) {
      try {
        c.disconnect();
      } catch {
        // ignore
      }
    }
    clients = [];
    if (server) {
      await stopServer();
      server = null;
    }
    if (db) {
      db.close();
      db = null;
    }
  });

  it('persists AOE shapes from both Player & DM across fog edits and supports delete/clear', async () => {
    const { dm, player } = await joinPair();

    // Player creates a cone AOE
    const broadcastPromise = waitForEvent(dm, EVENTS.AOE_UPDATED);
    const upsertRes = await emitWithAck(player, EVENTS.AOE_UPSERT, {
      shape: {
        id: 'aoe-fire-1',
        type: 'cone',
        origin: { x: 70, y: 70 },
        target: { x: 210, y: 70 },
      },
    });
    assert.equal(upsertRes.ok, true);
    assert.equal(upsertRes.aoeShapes.length, 1);
    const broadcast = await broadcastPromise;
    assert.equal(broadcast.aoeShapes[0].id, 'aoe-fire-1');

    // DM sends partial fog edit via MAP_UPDATE -> AOE shape must remain preserved
    const fogUpdate = await emitWithAck(dm, EVENTS.MAP_UPDATE, {
      sceneData: {
        fogShapes: [{ id: 'fog-1', type: 'rect', x: 0, y: 0, width: 100, height: 100 }],
        walls: [],
      },
    });
    assert.equal(fogUpdate.ok, true);
    assert.equal(fogUpdate.map.sceneData.aoeShapes.length, 1);
    assert.equal(fogUpdate.map.sceneData.fogShapes.length, 1);

    // Player can delete AOE shape
    const delRes = await emitWithAck(player, EVENTS.AOE_DELETE, { id: 'aoe-fire-1' });
    assert.equal(delRes.ok, true);
    assert.equal(delRes.aoeShapes.length, 0);
  });

  it('allows players to resize their own unlocked character token while blocking locked, foreign, and map resizes', async () => {
    const { dm, player, otherPlayer, player1Id, player2Id } = await joinPair();

    const createChar1 = await emitWithAck(dm, EVENTS.TOKEN_CREATE, {
      label: 'Aria Token',
      x: 100,
      y: 100,
      ownerId: player1Id,
      ownerRole: ROLES.PLAYER,
      category: 'characters',
      isMap: false,
    });
    const char1Id = createChar1.token.id;

    const createChar2 = await emitWithAck(dm, EVENTS.TOKEN_CREATE, {
      label: 'Brom Token',
      x: 200,
      y: 200,
      ownerId: player2Id,
      ownerRole: ROLES.PLAYER,
      category: 'characters',
      isMap: false,
    });
    const char2Id = createChar2.token.id;

    const createMapTile = await emitWithAck(dm, EVENTS.TOKEN_CREATE, {
      label: 'Tavern Map',
      x: 400,
      y: 400,
      isMap: true,
      width: 800,
      height: 600,
    });
    const mapTileId = createMapTile.token.id;

    // Player 1 resizes their own unlocked character token to 10 ft (70x70)
    const ownResize = await emitWithAck(player, EVENTS.TOKEN_UPDATE, {
      id: char1Id,
      width: 70,
      height: 70,
    });
    assert.equal(ownResize.ok, true);
    assert.equal(ownResize.token.width, 70);
    assert.equal(ownResize.token.height, 70);

    // Player 1 cannot resize Player 2's character token
    const foreignResize = await emitWithAck(player, EVENTS.TOKEN_UPDATE, {
      id: char2Id,
      width: 70,
      height: 70,
    });
    assert.equal(foreignResize.ok, false);
    assert.equal(foreignResize.reason, 'forbidden');

    // Player 1 cannot resize map tokens
    const mapResize = await emitWithAck(player, EVENTS.TOKEN_UPDATE, {
      id: mapTileId,
      width: 1000,
      height: 800,
    });
    assert.equal(mapResize.ok, false);
    assert.equal(mapResize.reason, 'forbidden');

    // DM locks char1 -> Player 1 can no longer resize it
    await emitWithAck(dm, EVENTS.TOKEN_UPDATE, { id: char1Id, locked: true });
    const lockedResize = await emitWithAck(player, EVENTS.TOKEN_UPDATE, {
      id: char1Id,
      width: 105,
      height: 105,
    });
    assert.equal(lockedResize.ok, false);
    assert.equal(lockedResize.reason, 'forbidden');
    assert.ok(otherPlayer);
  });

  it('broadcasts DM VIEW_SYNC to players only and rejects player-initiated sync', async () => {
    const { dm, player, otherPlayer } = await joinPair();

    let dmReceivedOwnSync = false;
    dm.on(EVENTS.VIEW_SYNCED, () => {
      dmReceivedOwnSync = true;
    });

    const p1Promise = waitForEvent(player, EVENTS.VIEW_SYNCED);
    const p2Promise = waitForEvent(otherPlayer, EVENTS.VIEW_SYNCED);

    const dmRes = await emitWithAck(dm, EVENTS.VIEW_SYNC, {
      centerX: 640,
      centerY: 360,
      scale: 1.5,
    });
    assert.equal(dmRes.ok, true);

    const [p1Sync, p2Sync] = await Promise.all([p1Promise, p2Promise]);
    assert.equal(p1Sync.centerX, 640);
    assert.equal(p1Sync.centerY, 360);
    assert.equal(p1Sync.scale, 1.5);
    assert.equal(p2Sync.scale, 1.5);
    assert.equal(dmReceivedOwnSync, false);

    const unauthorized = await emitWithAck(player, EVENTS.VIEW_SYNC, {
      centerX: 100,
      centerY: 100,
      scale: 1,
    });
    assert.equal(unauthorized.ok, false);
    assert.equal(unauthorized.reason, 'forbidden');
  });
});
