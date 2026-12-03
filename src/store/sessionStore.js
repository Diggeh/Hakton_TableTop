import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';
import { CONNECTION_STATUS, ROLES, VOICE_SIGNALING_MODE } from '../../shared/events.js';
import { normalizeOwnerRole, sanitizeCombat } from '../../shared/combat.js';
import { canvasStore } from '../canvas/canvasStore.js';
import { historyStore } from '../canvas/historyStore.js';
import { parseTimestampMs } from '../ui/chatTimeline.js';

/** Normalize a wire token (camelCase) or raw SQLite row (snake_case). */
function normalizeToken(token) {
  if (!token) return null;
  const sanitizedCombat = token.combat ? sanitizeCombat(token.combat) : null;
  return {
    id: token.id,
    mapId: token.mapId ?? token.map_id ?? null,
    label: token.label,
    x: token.x,
    y: token.y,
    ownerId: token.ownerId ?? token.owner_id ?? null,
    ownerRole: normalizeOwnerRole(token.ownerRole ?? token.owner_role),
    locked: Boolean(token.locked),
    color: token.color ?? null,
    category:
      token.category ||
      (Boolean(token.isMap ?? token.is_map) ? 'maps' : 'characters'),
    isMap: Boolean(token.isMap ?? token.is_map),
    imageUrl: token.imageUrl ?? token.image_url ?? null,
    width: token.width ?? null,
    height: token.height ?? null,
    light: token.light
      ? {
          enabled: Boolean(token.light.enabled),
          type: token.light.type || 'torch',
          range: Number(token.light.range) || 30,
          angle: Number(token.light.angle) || 90,
          rotation: Number(token.light.rotation) || 0,
        }
      : null,
    combat: sanitizedCombat
      ? {
          ...sanitizedCombat,
          hpHidden: Boolean(token.combat?.hpHidden),
        }
      : null,
    rotation: Number.isFinite(Number(token.rotation))
      ? ((Number(token.rotation) % 360) + 360) % 360
      : Number.isFinite(Number(token.light?.rotation))
        ? ((Number(token.light.rotation) % 360) + 360) % 360
        : 0,
  };
}

/** Normalize a wire character (camelCase) or raw SQLite row (snake_case). */
export function normalizeCharacter(character) {
  if (!character?.id) return null;
  return {
    id: character.id,
    ownerId: character.ownerId ?? character.owner_id ?? null,
    name: character.name ?? 'Unnamed',
    classLevel: character.classLevel ?? character.class_level ?? null,
    sheetData: character.sheetData ?? character.sheet_data ?? {},
    inventoryData: character.inventoryData ?? character.inventory_data ?? {},
    revision: Number.isInteger(character.revision) ? character.revision : null,
    updatedAt: character.updatedAt ?? character.updated_at ?? null,
  };
}

/** Normalize a wire DM record or raw SQLite row. */
export function normalizeDmRecord(record) {
  if (!record?.id) return null;
  return {
    id: record.id,
    category: record.category ?? 'session-notes',
    title: record.title ?? 'Session notes',
    data: record.data ?? {},
    revision: Number.isInteger(record.revision) ? record.revision : null,
    updatedAt: record.updatedAt ?? record.updated_at ?? null,
  };
}

const toRecordMap = (items, normalize) =>
  Object.fromEntries(
    (Array.isArray(items) ? items : [])
      .map(normalize)
      .filter(Boolean)
      .map((item) => [item.id, item]),
  );

/**
 * Pure reducer for a confirmed autosave document. Used both by the local save
 * ack and by peer broadcasts, so the merge rules live in exactly one place.
 * @returns {object} the partial state to merge (or the original state object).
 */
function mergeSavedDocument(state, document) {
  if (!document?.kind) return state;

  if (document.kind === 'character') {
    const id = document.id ?? document.scopeId;
    const merged = normalizeCharacter({ ...(state.characters[id] ?? {}), ...document, id });
    if (!merged) return state;
    return { characters: { ...state.characters, [id]: merged } };
  }

  if (document.kind === 'dm-record') {
    const id = document.id ?? document.scopeId;
    const merged = normalizeDmRecord({ ...(state.dmRecords[id] ?? {}), ...document, id });
    if (!merged) return state;
    return { dmRecords: { ...state.dmRecords, [id]: merged } };
  }

  if (document.kind === 'board' && state.board) {
    if (`campaign:${state.board.campaignId}` !== document.scopeId) return state;
    return {
      board: {
        ...state.board,
        revision: document.revision ?? state.board.revision,
        updatedAt: document.updatedAt ?? state.board.updatedAt,
      },
    };
  }

  return state;
}

/**
 * Normalizes either a server `chat_messages` row (`{ id, sender_name, payload, created_at }`)
 * or a local `RollResult` into a uniform roll log entry.
 */
export function normalizeRollEntry(entry, fallbackName = 'Adventurer') {
  if (!entry || typeof entry !== 'object') return null;
  const payload = entry.payload && typeof entry.payload === 'object' ? entry.payload : entry;
  const clientRollId = payload.clientRollId || entry.clientRollId || entry.id;
  if (!clientRollId) return null;

  const rawCreatedAt = entry.created_at || entry.createdAt;
  const parsedMs = parseTimestampMs(rawCreatedAt);
  const dateObj = parsedMs > 0 ? new Date(parsedMs) : new Date();
  const createdAt = dateObj.toISOString();
  const time = dateObj.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  return {
    id: entry.id || `roll_${clientRollId}`,
    clientRollId,
    senderId: entry.sender_id ?? entry.senderId ?? 'local',
    senderName: entry.sender_name ?? entry.senderName ?? fallbackName,
    recipientId: entry.recipient_id ?? entry.recipientId ?? null,
    formula: payload.formula,
    visibility: payload.visibility || 'public',
    label: payload.label ?? null,
    dice: Array.isArray(payload.dice) ? payload.dice : [],
    modifier: Number(payload.modifier) || 0,
    total: Number(payload.total) || 0,
    isHistorical: Boolean(entry.isHistorical),
    createdAt,
    time,
  };
}

/**
 * Vanilla Zustand store: lives outside the React tree so the network layer
 * (and canvas tools and asset catalogs) can read/write it without components mounted.
 */
export const sessionStore = createStore((set) => ({
  // Networking & Session state
  connection: CONNECTION_STATUS.DISCONNECTED,
  connectionError: null,
  serverInfo: null,
  session: null,
  currentUser: null,
  participants: [],
  sessionEndedReason: null,
  voiceSignalingMode: VOICE_SIGNALING_MODE.LOCAL,
  internetBridge: {
    enabled: true,
    status: 'offline', // 'offline' | 'connecting' | 'ready' | 'error'
    error: null,
    peerId: null,
    code: null,
    peerCount: 0,
  },

  // Board state (existing)
  map: null,
  maps: [], // all maps in the active campaign
  tokens: {}, // id -> { id, label, x, y, ownerId, locked, color }
  board: null, // { campaignId, revision, data, updatedAt } | null
  lastMoveLatencyMs: null,
  sceneAssets: {}, // sceneKey -> { tokens: {}, fogShapes: [], walls: [] }

  // Autosaved documents
  characters: {}, // id -> normalized character
  dmRecords: {}, // id -> normalized DM record

  // Selected catalog asset references for tabletop integration (map background & token placement)
  selectedMapAsset: null, // { id, name, url, width, height, format, mimeType } | null
  selectedTokenAsset: null, // { id, name, url, width, height, format, mimeType } | null

  // Ephemeral remote ruler measurements keyed by senderId
  remoteRulers: {}, // senderId -> { senderId, senderName, role, points, mode, feetPerCell, color }

  // 3D Dice Rolling state (client-sided 3D simulation + synchronized roll log)
  activeRoll: null, // Currently tumbling 3D roll on this client
  settledTrayRoll: null, // Roll result that popped into the Dice Tray after settling
  rollHistory: [], // Ordered list of normalized roll entries (local + remote)
  sessionJoinedAt: null,

  setConnection: (connection, connectionError = null) =>
    set({ connection, connectionError }),

  setSessionEnded: (reason) =>
    set({ sessionEndedReason: reason || 'Host ended the session.' }),

  clearSessionEnded: () => set({ sessionEndedReason: null }),

  setVoiceSignalingMode: (voiceSignalingMode) =>
    set({
      voiceSignalingMode:
        voiceSignalingMode === VOICE_SIGNALING_MODE.INTERNET
          ? VOICE_SIGNALING_MODE.INTERNET
          : VOICE_SIGNALING_MODE.LOCAL,
    }),

  setInternetBridge: (patch = {}) =>
    set((state) => ({
      internetBridge: {
        ...state.internetBridge,
        ...patch,
      },
    })),

  setServerInfo: (serverInfo) =>
    set({
      serverInfo: serverInfo
        ? {
            running: Boolean(serverInfo.running),
            url: serverInfo.url ?? null,
            port: serverInfo.port ?? null,
            sessionId: serverInfo.sessionId ?? null,
            lanIps: Array.isArray(serverInfo.lanIps) ? serverInfo.lanIps : [],
            lanUrls: Array.isArray(serverInfo.lanUrls) ? serverInfo.lanUrls : [],
            roomCode: serverInfo.roomCode ?? serverInfo.status?.roomCode ?? null,
            internetCode: serverInfo.internetCode ?? serverInfo.status?.internetCode ?? null,
          }
        : null,
    }),

  setSession: (session) => set({ session }),

  setCurrentUser: (currentUser) => set({ currentUser }),

  applyWelcome: (welcome, { isHost = false } = {}) => {
    if (!welcome || typeof welcome !== 'object') return;
    set((state) => ({
      connection: CONNECTION_STATUS.CONNECTED,
      connectionError: null,
      sessionJoinedAt: state.sessionJoinedAt ?? Date.now(),
      session: {
        id: welcome.sessionId,
        name: welcome.sessionName ?? welcome.serverStatus?.sessionName ?? welcome.sessionId,
        serverStatus: welcome.serverStatus ?? null,
      },
      currentUser: {
        id: welcome.playerId,
        displayName: welcome.displayName,
        role: welcome.role,
        reconnectToken: welcome.reconnectToken,
        isHost: Boolean(isHost || welcome.role === ROLES.DM),
      },
      participants: Array.isArray(welcome.participants) ? welcome.participants : [],
      voiceSignalingMode:
        welcome.serverStatus?.voiceSignalingMode === VOICE_SIGNALING_MODE.INTERNET
          ? VOICE_SIGNALING_MODE.INTERNET
          : VOICE_SIGNALING_MODE.LOCAL,
    }));
  },

  setParticipants: (participants) =>
    set({ participants: Array.isArray(participants) ? participants : [] }),

  upsertParticipant: (participant) =>
    set((state) => {
      if (!participant?.id) return state;
      const exists = state.participants.some((p) => p.id === participant.id);
      const next = exists
        ? state.participants.map((p) => (p.id === participant.id ? { ...p, ...participant } : p))
        : [...state.participants, participant];
      return { participants: next };
    }),

  markParticipantLeft: (participant) =>
    set((state) => {
      if (!participant?.id) return state;
      const next = state.participants.map((p) =>
        p.id === participant.id ? { ...p, ...participant, connected: false } : p,
      );
      return { participants: next };
    }),

  removeParticipant: (playerId) =>
    set((state) => ({
      participants: state.participants.filter((p) => p.id !== playerId),
    })),

  resetSession: () =>
    set((state) => ({
      session: null,
      currentUser: null,
      participants: [],
      connectionError: null,
      sessionJoinedAt: null,
      remoteRulers: {},
      voiceSignalingMode: VOICE_SIGNALING_MODE.LOCAL,
      internetBridge: {
        ...state.internetBridge,
        status: 'offline',
        error: null,
        peerId: null,
        code: null,
        peerCount: 0,
      },
    })),

  // Board actions (existing)
  setMap: (map) => set({ map: map ?? null }),

  applySnapshot: (snapshot = {}) => {
    set((state) => {
      const next = {
        map: snapshot.map ?? null,
        tokens: Array.isArray(snapshot.tokens)
          ? Object.fromEntries(
              snapshot.tokens
                .map(normalizeToken)
                .filter(Boolean)
                .map((token) => [token.id, token]),
            )
          : {},
      };
      if (Array.isArray(snapshot.maps)) next.maps = snapshot.maps;
      if (snapshot.board !== undefined) next.board = snapshot.board ?? null;
      if (Array.isArray(snapshot.characters)) {
        next.characters = toRecordMap(snapshot.characters, normalizeCharacter);
      }
      if (Array.isArray(snapshot.dmRecords)) {
        next.dmRecords = toRecordMap(snapshot.dmRecords, normalizeDmRecord);
      }
      if (Array.isArray(snapshot.rollHistory)) {
        const joinedAt = state.sessionJoinedAt ?? Date.now();
        const byKey = new Map();
        for (const existing of state.rollHistory) {
          byKey.set(existing.clientRollId || existing.id, existing);
        }
        for (const rawRoll of snapshot.rollHistory) {
          const normalized = normalizeRollEntry(rawRoll);
          if (!normalized) continue;
          const key = normalized.clientRollId || normalized.id;
          const existing = byKey.get(key);
          const ts = parseTimestampMs(normalized.createdAt);
          const isHistorical = existing
            ? existing.isHistorical
            : ts > 0 && ts < joinedAt;
          byKey.set(key, { ...(existing ?? {}), ...normalized, isHistorical });
        }
        next.rollHistory = Array.from(byKey.values()).sort(
          (a, b) => parseTimestampMs(a.createdAt) - parseTimestampMs(b.createdAt),
        );
      }
      return next;
    });
    if (snapshot.map?.sceneData) {
      canvasStore.getState().setFogState({
        fogShapes: Array.isArray(snapshot.map.sceneData.fogShapes)
          ? snapshot.map.sceneData.fogShapes
          : [],
        walls: Array.isArray(snapshot.map.sceneData.walls)
          ? snapshot.map.sceneData.walls
          : [],
        aoeShapes: Array.isArray(snapshot.map.sceneData.aoeShapes)
          ? snapshot.map.sceneData.aoeShapes
          : [],
      });
    }
    if (snapshot.map?.id != null) {
      historyStore.getState().setMapScope(snapshot.map.id);
    }
  },

  applyMapSelected: ({ map, maps, tokens } = {}) => {
    set((state) => ({
      map: map !== undefined ? map ?? null : state.map,
      maps: Array.isArray(maps) ? maps : state.maps,
      tokens: Array.isArray(tokens)
        ? Object.fromEntries(
            tokens
              .map(normalizeToken)
              .filter(Boolean)
              .map((token) => [token.id, token]),
          )
        : {},
      selectedMapAsset: null,
      remoteRulers: {},
    }));
    canvasStore.getState().clearSelection();
    canvasStore.getState().setFogState({
      fogShapes: Array.isArray(map?.sceneData?.fogShapes) ? map.sceneData.fogShapes : [],
      walls: Array.isArray(map?.sceneData?.walls) ? map.sceneData.walls : [],
      aoeShapes: Array.isArray(map?.sceneData?.aoeShapes) ? map.sceneData.aoeShapes : [],
    });
    historyStore.getState().setMapScope(map?.id ?? null);
  },

  applyMapUpdated: (updatedMap) => {
    if (!updatedMap) return;
    set((state) => {
      const nextMaps = Array.isArray(state.maps)
        ? state.maps.some((m) => m.id === updatedMap.id)
          ? state.maps.map((m) => (m.id === updatedMap.id ? { ...m, ...updatedMap } : m))
          : [...state.maps, updatedMap]
        : state.maps;
      const isActive = !state.map || state.map.id === updatedMap.id;
      return {
        maps: nextMaps,
        ...(isActive ? { map: { ...(state.map ?? {}), ...updatedMap } } : {}),
      };
    });
    const activeId = sessionStore.getState().map?.id;
    if (updatedMap.sceneData && (!activeId || activeId === updatedMap.id)) {
      canvasStore.getState().setFogState({
        fogShapes: Array.isArray(updatedMap.sceneData.fogShapes)
          ? updatedMap.sceneData.fogShapes
          : [],
        walls: Array.isArray(updatedMap.sceneData.walls)
          ? updatedMap.sceneData.walls
          : [],
        aoeShapes: Array.isArray(updatedMap.sceneData.aoeShapes)
          ? updatedMap.sceneData.aoeShapes
          : [],
      });
    }
  },

  applyAoeUpdated: ({ mapId, aoeShapes } = {}) => {
    const cleanShapes = Array.isArray(aoeShapes) ? aoeShapes : [];
    const activeId = sessionStore.getState().map?.id;
    set((state) => {
      const targetId = mapId ?? state.map?.id;
      const nextMaps = Array.isArray(state.maps)
        ? state.maps.map((m) =>
            m.id === targetId
              ? {
                  ...m,
                  sceneData: {
                    ...(m.sceneData ?? { fogShapes: [], walls: [] }),
                    aoeShapes: cleanShapes,
                  },
                }
              : m,
          )
        : state.maps;
      const isActive = !state.map || state.map.id === targetId;
      return {
        maps: nextMaps,
        ...(isActive && state.map
          ? {
              map: {
                ...state.map,
                sceneData: {
                  ...(state.map.sceneData ?? { fogShapes: [], walls: [] }),
                  aoeShapes: cleanShapes,
                },
              },
            }
          : {}),
      };
    });
    if (!activeId || !mapId || activeId === mapId) {
      canvasStore.getState().setAoeShapes(cleanShapes);
    }
  },

  upsertToken: (token) =>
    set((state) => {
      const normalized = normalizeToken(token);
      if (!normalized) return state;
      return {
        tokens: { ...state.tokens, [normalized.id]: normalized },
      };
    }),

  removeToken: (id) =>
    set((state) => {
      if (!state.tokens[id]) return state;
      const next = { ...state.tokens };
      delete next[id];
      return { tokens: next };
    }),

  upsertCharacter: (character) =>
    set((state) => {
      const normalized = normalizeCharacter(character);
      if (!normalized) return state;
      return {
        characters: { ...state.characters, [normalized.id]: normalized },
      };
    }),

  removeCharacter: (id) =>
    set((state) => {
      if (!state.characters[id]) return state;
      const next = { ...state.characters };
      delete next[id];
      return { characters: next };
    }),

  moveToken: (id, x, y) =>
    set((s) =>
      s.tokens[id] ? { tokens: { ...s.tokens, [id]: { ...s.tokens[id], x, y } } } : s,
    ),

  setMoveLatency: (lastMoveLatencyMs) =>
    set({ lastMoveLatencyMs: Number.isFinite(lastMoveLatencyMs) ? lastMoveLatencyMs : null }),

  setTokens: (tokens) => set({ tokens: tokens || {} }),

  saveSceneSnapshot: (sceneKey, overrides = {}) =>
    set((state) => {
      if (!sceneKey) return state;
      const key = String(sceneKey).trim().toLowerCase();
      const currentTokens = overrides.tokens ?? state.tokens;
      const currentFog = overrides.fogShapes ?? canvasStore.getState().fogShapes;
      const currentWalls = overrides.walls ?? canvasStore.getState().walls;
      const currentMap = overrides.map ?? state.map;
      const currentSelectedMapAsset = overrides.selectedMapAsset ?? state.selectedMapAsset;
      const clonedTokens = currentTokens
        ? Object.fromEntries(
            Object.entries(currentTokens).map(([id, tok]) => [
              id,
              {
                ...tok,
                light: tok?.light ? { ...tok.light } : null,
              },
            ]),
          )
        : {};
      return {
        sceneAssets: {
          ...state.sceneAssets,
          [key]: {
            tokens: clonedTokens,
            fogShapes: Array.isArray(currentFog)
              ? currentFog.map((s) => ({
                  ...s,
                  ...(Array.isArray(s.points) ? { points: [...s.points] } : {}),
                }))
              : [],
            walls: Array.isArray(currentWalls)
              ? currentWalls.map((w) => ({
                  ...w,
                  p1: w.p1 ? { ...w.p1 } : w.p1,
                  p2: w.p2 ? { ...w.p2 } : w.p2,
                }))
              : [],
            map: currentMap ? { ...currentMap } : null,
            selectedMapAsset: currentSelectedMapAsset ? { ...currentSelectedMapAsset } : null,
          },
        },
      };
    }),

  loadSceneAssets: (sceneKey) => {
    if (!sceneKey) return;
    const key = String(sceneKey).trim().toLowerCase();
    const state = sessionStore.getState();
    const saved = state.sceneAssets[key];
    if (saved) {
      const clonedTokens = saved.tokens
        ? Object.fromEntries(
            Object.entries(saved.tokens).map(([id, tok]) => [
              id,
              {
                ...tok,
                light: tok?.light ? { ...tok.light } : null,
              },
            ]),
          )
        : {};
      set({
        tokens: clonedTokens,
        map: saved.map ? { ...saved.map } : state.map,
        selectedMapAsset: saved.selectedMapAsset ? { ...saved.selectedMapAsset } : null,
      });
      canvasStore.getState().setFogState({
        fogShapes: Array.isArray(saved.fogShapes)
          ? saved.fogShapes.map((s) => ({
              ...s,
              ...(Array.isArray(s.points) ? { points: [...s.points] } : {}),
            }))
          : [],
        walls: Array.isArray(saved.walls)
          ? saved.walls.map((w) => ({
              ...w,
              p1: w.p1 ? { ...w.p1 } : w.p1,
              p2: w.p2 ? { ...w.p2 } : w.p2,
            }))
          : [],
      });
    } else {
      // Clean slate for newly activated scene (clear stale selectedMapAsset too)
      set({ tokens: {}, selectedMapAsset: null });
      canvasStore.getState().clearFog();
    }
  },

  // Autosaved document actions -------------------------------------------------
  setCharacters: (characters) =>
    set({ characters: toRecordMap(characters, normalizeCharacter) }),

  upsertCharacter: (character) =>
    set((state) => {
      const normalized = normalizeCharacter(character);
      if (!normalized) return state;
      return { characters: { ...state.characters, [normalized.id]: normalized } };
    }),

  /** Local-first edit. Nested `sheetData.hp`/`inventoryData` are merged, not replaced. */
  patchCharacter: (id, patch = {}) =>
    set((state) => {
      const existing = state.characters[id];
      if (!existing) return state;

      const next = { ...existing, ...patch };
      if (patch.sheetData) {
        next.sheetData = { ...existing.sheetData, ...patch.sheetData };
        if (patch.sheetData.hp) {
          next.sheetData.hp = { ...(existing.sheetData?.hp ?? {}), ...patch.sheetData.hp };
        }
      }
      if (patch.inventoryData) {
        next.inventoryData = { ...existing.inventoryData, ...patch.inventoryData };
      }
      return { characters: { ...state.characters, [id]: next } };
    }),

  upsertDmRecord: (record) =>
    set((state) => {
      const normalized = normalizeDmRecord(record);
      if (!normalized) return state;
      return { dmRecords: { ...state.dmRecords, [normalized.id]: normalized } };
    }),

  patchDmRecord: (id, patch = {}) =>
    set((state) => {
      const existing = state.dmRecords[id];
      if (!existing) return state;
      return {
        dmRecords: {
          ...state.dmRecords,
          [id]: { ...existing, ...patch, data: { ...existing.data, ...(patch.data ?? {}) } },
        },
      };
    }),

  /** Applies a confirmed autosave result (own save or a peer broadcast). */
  applySavedDocument: (document) => set((state) => mergeSavedDocument(state, document)),

  /** A revision conflict: the server copy wins and the local edit is dropped. */
  applyConflictDocument: (document) =>
    set((state) => {
      if (!document?.current) return state;
      if (document.kind === 'character') {
        const normalized = normalizeCharacter(document.current);
        if (!normalized) return state;
        return { characters: { ...state.characters, [normalized.id]: normalized } };
      }
      if (document.kind === 'dm-record') {
        const normalized = normalizeDmRecord(document.current);
        if (!normalized) return state;
        return { dmRecords: { ...state.dmRecords, [normalized.id]: normalized } };
      }
      return state;
    }),

  applyAutosaveSaved: (payload = {}) =>
    set((state) => {
      let next = state;
      for (const document of payload.documents ?? []) {
        next = mergeSavedDocument(next, document);
      }
      return next;
    }),

  // Asset Catalog selection actions
  setSelectedMapAsset: (asset) =>
    set({
      selectedMapAsset: asset
        ? {
            id: asset.id,
            name: asset.name,
            url: asset.url,
            width: asset.width,
            height: asset.height,
            format: asset.format,
            mimeType: asset.mimeType,
          }
        : null,
    }),

  setSelectedTokenAsset: (asset) =>
    set({
      selectedTokenAsset: asset
        ? {
            id: asset.id,
            name: asset.name,
            url: asset.url,
            width: asset.width,
            height: asset.height,
            format: asset.format,
            mimeType: asset.mimeType,
          }
        : null,
    }),

  // Dice Rolling actions
  startLocalRoll: (roll, senderName = 'Adventurer') =>
    set({
      activeRoll: {
        ...roll,
        senderName,
        startedAt: Date.now(),
      },
    }),

  settleRollIntoTray: (roll) =>
    set((state) => ({
      settledTrayRoll: {
        ...(roll || state.activeRoll),
        settledAt: Date.now(),
      },
    })),

  clearActiveRoll: () => set({ activeRoll: null }),

  clearSettledTrayRoll: () => set({ settledTrayRoll: null }),

  appendRollRecord: (rawRecord, fallbackName) =>
    set((state) => {
      const normalized = normalizeRollEntry(
        { ...rawRecord, isHistorical: Boolean(rawRecord?.isHistorical) },
        fallbackName || state.currentUser?.displayName || 'Adventurer',
      );
      if (!normalized) return state;
      const existingIndex = state.rollHistory.findIndex(
        (r) => r.clientRollId === normalized.clientRollId || r.id === normalized.id,
      );
      if (existingIndex >= 0) {
        const updated = [...state.rollHistory];
        updated[existingIndex] = { ...updated[existingIndex], ...normalized };
        return { rollHistory: updated };
      }
      return { rollHistory: [...state.rollHistory, normalized] };
    }),

  upsertRemoteRuler: (ruler) =>
    set((state) => {
      if (!ruler?.senderId || !Array.isArray(ruler.points) || ruler.points.length < 2) {
        return state;
      }
      return {
        remoteRulers: {
          ...state.remoteRulers,
          [ruler.senderId]: ruler,
        },
      };
    }),

  removeRemoteRuler: (senderId) =>
    set((state) => {
      if (!senderId || !(senderId in state.remoteRulers)) return state;
      const next = { ...state.remoteRulers };
      delete next[senderId];
      return { remoteRulers: next };
    }),
}));

/** React binding. Always pass a selector to avoid whole-store re-renders. */
export const useSession = (selector) => useStore(sessionStore, selector);
