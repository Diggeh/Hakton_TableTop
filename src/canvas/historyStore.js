import { createStore } from 'zustand/vanilla';
import { useStore } from 'zustand';

export const MAX_HISTORY_ENTRIES = 50;

let toastTimer = null;

function replaceIdInEntry(entry, oldId, newId) {
  if (!entry || !oldId || !newId || oldId === newId) return entry;
  switch (entry.type) {
    case 'token:move':
      return {
        ...entry,
        moves: Array.isArray(entry.moves)
          ? entry.moves.map((m) => (m.id === oldId ? { ...m, id: newId } : m))
          : [],
      };
    case 'token:create':
      return {
        ...entry,
        token:
          entry.token?.id === oldId
            ? { ...entry.token, id: newId }
            : entry.token,
      };
    case 'token:delete':
      return {
        ...entry,
        tokens: Array.isArray(entry.tokens)
          ? entry.tokens.map((t) => (t.id === oldId ? { ...t, id: newId } : t))
          : [],
      };
    case 'token:update':
      return {
        ...entry,
        updates: Array.isArray(entry.updates)
          ? entry.updates.map((u) => (u.id === oldId ? { ...u, id: newId } : u))
          : [],
      };
    default:
      return entry;
  }
}

/**
 * Scene-scoped Undo / Redo command stack for canvas edits (Ctrl+Z / Ctrl+Y).
 */
export const historyStore = createStore((set, get) => ({
  mapId: null,
  past: [],
  future: [],
  isReplaying: false,
  toast: null,

  setMapScope: (mapId) =>
    set((state) => {
      const normalized = mapId ?? null;
      if (normalized === state.mapId) return state;
      return {
        mapId: normalized,
        past: [],
        future: [],
      };
    }),

  clear: () => {
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    set({ mapId: null, past: [], future: [], isReplaying: false, toast: null });
  },

  push: (entry) =>
    set((state) => {
      if (state.isReplaying || !entry || typeof entry !== 'object') return state;
      const stamped = { ...entry, mapId: entry.mapId ?? state.mapId };
      const nextPast = [...state.past, stamped];
      const trimmed =
        nextPast.length > MAX_HISTORY_ENTRIES
          ? nextPast.slice(nextPast.length - MAX_HISTORY_ENTRIES)
          : nextPast;
      return {
        past: trimmed,
        future: [],
      };
    }),

  remapTokenId: (oldId, newId) =>
    set((state) => {
      if (!oldId || !newId || oldId === newId) return state;
      return {
        past: state.past.map((entry) => replaceIdInEntry(entry, oldId, newId)),
        future: state.future.map((entry) => replaceIdInEntry(entry, oldId, newId)),
      };
    }),

  showToast: (message) => {
    if (!message) return;
    if (toastTimer) {
      clearTimeout(toastTimer);
      toastTimer = null;
    }
    const id = Date.now() + Math.random();
    set({ toast: { id, message } });
    toastTimer = setTimeout(() => {
      toastTimer = null;
      set((state) => (state.toast?.id === id ? { toast: null } : state));
    }, 2200);
  },

  undo: async (executor) => {
    const state = get();
    if (state.isReplaying || state.past.length === 0) return false;
    const entry = state.past[state.past.length - 1];
    const remainingPast = state.past.slice(0, -1);

    set({
      past: remainingPast,
      isReplaying: true,
    });

    try {
      if (typeof executor === 'function') {
        await executor(entry, 'undo');
      }
      set((latest) => ({
        future: [entry, ...latest.future].slice(0, MAX_HISTORY_ENTRIES),
        isReplaying: false,
      }));
      get().showToast(`Undid ${entry.label || 'change'}`);
      return true;
    } catch {
      set({ isReplaying: false });
      return false;
    }
  },

  redo: async (executor) => {
    const state = get();
    if (state.isReplaying || state.future.length === 0) return false;
    const [entry, ...remainingFuture] = state.future;

    set({
      future: remainingFuture,
      isReplaying: true,
    });

    try {
      if (typeof executor === 'function') {
        await executor(entry, 'redo');
      }
      set((latest) => {
        const nextPast = [...latest.past, entry];
        return {
          past:
            nextPast.length > MAX_HISTORY_ENTRIES
              ? nextPast.slice(nextPast.length - MAX_HISTORY_ENTRIES)
              : nextPast,
          isReplaying: false,
        };
      });
      get().showToast(`Redid ${entry.label || 'change'}`);
      return true;
    } catch {
      set({ isReplaying: false });
      return false;
    }
  },
}));

export const useHistory = (selector) => useStore(historyStore, selector);
