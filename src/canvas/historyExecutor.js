import { canvasStore } from './canvasStore.js';
import { sessionStore } from '../store/sessionStore.js';
import { historyStore } from './historyStore.js';
import {
  createToken,
  deleteAoeShape,
  deleteToken,
  emitTokenMove,
  updateToken,
  upsertAoeShape,
} from '../net/socket.js';

/**
 * Executes a single reversible canvas command in `undo` or `redo` direction.
 */
export async function executeHistoryCommand(entry, direction) {
  if (!entry || !entry.type) return;
  const isUndo = direction === 'undo';

  switch (entry.type) {
    case 'token:move': {
      const moves = Array.isArray(entry.moves) ? entry.moves : [];
      await Promise.all(
        moves.map((m) => {
          const target = isUndo ? m.from : m.to;
          if (!target) return Promise.resolve();
          return emitTokenMove(m.id, target.x, target.y);
        }),
      );
      break;
    }

    case 'token:create': {
      const snap = entry.token;
      if (!snap) break;
      if (isUndo) {
        if (snap.id) {
          canvasStore.getState().setSelection(
            canvasStore.getState().selectedIds.filter((id) => id !== snap.id),
          );
          await deleteToken(snap.id);
        }
      } else {
        const res = await createToken(snap);
        const created = res?.token;
        if (created?.id && snap.id && created.id !== snap.id) {
          historyStore.getState().remapTokenId(snap.id, created.id);
        }
      }
      break;
    }

    case 'token:delete': {
      const snapshots = Array.isArray(entry.tokens) ? entry.tokens : [];
      if (isUndo) {
        for (const snap of snapshots) {
          const res = await createToken(snap);
          const recreated = res?.token;
          if (recreated?.id && snap.id && recreated.id !== snap.id) {
            historyStore.getState().remapTokenId(snap.id, recreated.id);
          }
        }
      } else {
        for (const snap of snapshots) {
          if (snap?.id) await deleteToken(snap.id);
        }
      }
      break;
    }

    case 'token:update': {
      const updates = Array.isArray(entry.updates) ? entry.updates : [];
      for (const item of updates) {
        if (!item?.id) continue;
        const patch = isUndo ? item.before : item.after;
        const pos = isUndo ? item.fromPos : item.toPos;
        const current = sessionStore.getState().tokens[item.id];
        if (current && patch) {
          sessionStore.getState().upsertToken({
            ...current,
            ...patch,
            ...(pos ? { x: pos.x, y: pos.y } : {}),
          });
        }
        if (pos) {
          await emitTokenMove(item.id, pos.x, pos.y);
        }
        if (patch && Object.keys(patch).length > 0) {
          await updateToken(item.id, patch);
        }
      }
      break;
    }

    case 'fog:change': {
      const target = isUndo ? entry.before : entry.after;
      if (!target) break;
      canvasStore.getState().setFogState({
        fogShapes: Array.isArray(target.fogShapes) ? target.fogShapes : [],
        walls: Array.isArray(target.walls) ? target.walls : [],
      });
      break;
    }

    case 'aoe:upsert': {
      if (isUndo) {
        if (entry.before) {
          await upsertAoeShape(entry.before);
        } else if (entry.after?.id) {
          await deleteAoeShape(entry.after.id);
        }
      } else if (entry.after) {
        await upsertAoeShape(entry.after);
      }
      break;
    }

    case 'aoe:delete': {
      if (!entry.shape) break;
      if (isUndo) {
        await upsertAoeShape(entry.shape);
      } else {
        await deleteAoeShape(entry.shape.id);
      }
      break;
    }

    case 'aoe:clear': {
      const shapes = Array.isArray(entry.shapes) ? entry.shapes : [];
      if (isUndo) {
        for (const s of shapes) {
          await upsertAoeShape(s);
        }
      } else {
        for (const s of shapes) {
          if (s?.id) await deleteAoeShape(s.id);
        }
      }
      break;
    }

    default:
      break;
  }
}
