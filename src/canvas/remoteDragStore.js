import { createStore } from 'zustand/vanilla';

// Preview coordinates never enter the persisted board state.
export const remoteDragStore = createStore(() => ({}));
const groups = new Map();

export function receiveRemoteDrag({ senderId, ids, dx, dy }, tokens) {
  const next = { ...remoteDragStore.getState() };
  let group = groups.get(senderId);
  if (Array.isArray(ids)) {
    for (const id of group?.keys() ?? []) {
      if (next[id]?.senderId === senderId) delete next[id];
    }
    group = new Map();
    for (const id of ids) {
      if (Object.hasOwn(tokens, id)) group.set(id, tokens[id]);
    }
    if (group.size) groups.set(senderId, group);
    else groups.delete(senderId);
  }
  if (!group) return;
  for (const [id, start] of group) {
    next[id] = { senderId, x: start.x + dx, y: start.y + dy };
  }
  remoteDragStore.setState(next, true);
}

export function clearRemoteDrags() {
  groups.clear();
  remoteDragStore.setState({}, true);
}
