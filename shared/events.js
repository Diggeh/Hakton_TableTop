/**
 * Wire contract shared by renderer and backend. Pure constants and
 * runtime-agnostic helpers only: no Node, Electron, or DOM imports allowed in /shared.
 */
export const DEFAULT_PORT = 3001;
export const PEER_PATH = '/peerjs';
export const DEFAULT_SESSION_ID = 'default';
export const DEFAULT_SESSION_NAME = 'Hakton Tabletop Session';

export const DEFAULT_GRID_SIZE = 35;
export const MIN_GRID_SIZE = 16;
export const MAX_GRID_SIZE = 140;

export const MAX_DISPLAY_NAME_LENGTH = 32;
export const MAX_SESSION_ID_LENGTH = 64;

/** Maximum number of simultaneous participants in the P2P voice mesh (N*(N-1)/2 links). */
export const MAX_VOICE_PEERS = 8;
export const MAX_PEER_ID_LENGTH = 128;

export const EVENTS = Object.freeze({
  // Built-in socket.io lifecycle is used for connect/disconnect/connect_error.

  // Server Lifecycle
  SERVER_STATUS: 'server:status',
  SERVER_SHUTDOWN: 'server:shutdown',

  // Session Lifecycle & Player Identification
  SESSION_JOIN: 'session:join',
  SESSION_LEAVE: 'session:leave',
  SESSION_END: 'session:end',
  SESSION_WELCOME: 'session:welcome',
  SESSION_PARTICIPANT_JOINED: 'session:participant:joined',
  SESSION_PARTICIPANT_LEFT: 'session:participant:left',
  SESSION_PARTICIPANTS_UPDATE: 'session:participants:update',
  SESSION_ERROR: 'session:error',
  SESSION_NETWORK_MODE: 'session:network-mode',

  // Board & Game State (existing contracts)
  SESSION_STATE: 'session:state',
  SESSION_PEERS: 'session:peers',
  STATE_REQUEST: 'state:request',
  TOKEN_MOVE: 'token:move',
  TOKEN_MOVED: 'token:moved',
  TOKEN_DRAG: 'token:drag',
  SESSION_PING: 'session:ping',
  TOKENS_MOVE: 'tokens:move',
  TOKENS_MOVED: 'tokens:moved',
  TOKEN_CREATE: 'token:create',
  TOKEN_CREATED: 'token:created',
  TOKEN_UPDATE: 'token:update',
  TOKEN_UPDATED: 'token:updated',
  TOKEN_DELETE: 'token:delete',
  TOKEN_DELETED: 'token:deleted',

  // Chat & 3D Dice Rolling Sync
  CHAT_SEND: 'chat:send',
  CHAT_MESSAGE: 'chat:message',
  CHAT_HISTORY: 'chat:history',
  DICE_ROLL: 'dice:roll',
  DICE_ROLLED: 'dice:rolled',

  // WebRTC voice mesh signaling (audio never touches the host; only Peer IDs do)
  VOICE_JOIN: 'voice:join',
  VOICE_LEAVE: 'voice:leave',
  VOICE_MEDIA_STATE: 'voice:media-state',
  VOICE_PEER_JOINED: 'player_joined',
  VOICE_PEER_LEFT: 'player_left',

  // Scenes / shared board settings
  MAP_SELECT: 'map:select',
  MAP_SELECTED: 'map:selected',
  MAP_UPDATE: 'map:update',
  MAP_UPDATED: 'map:updated',
  MAP_DELETE: 'map:delete',
  MAP_DELETED: 'map:deleted',

  // Ephemeral live measurement ruler
  RULER_UPDATE: 'ruler:update',
  RULER_CLEAR: 'ruler:clear',

  // Persistent table-synced Area of Effect (AOE) shapes
  AOE_UPSERT: 'aoe:upsert',
  AOE_DELETE: 'aoe:delete',
  AOE_CLEAR: 'aoe:clear',
  AOE_UPDATED: 'aoe:updated',

  // DM one-click camera sync
  VIEW_SYNC: 'view:sync',
  VIEW_SYNCED: 'view:synced',

  // Character sheets bound to Character Tokens
  CHARACTER_CREATE: 'character:create',
  CHARACTER_CREATED: 'character:created',
  CHARACTER_DELETE: 'character:delete',
  CHARACTER_DELETED: 'character:deleted',

  // Continuous auto-save
  AUTOSAVE_COMMIT: 'autosave:commit',
  AUTOSAVE_SAVED: 'autosave:saved',
  AUTOSAVE_ERROR: 'autosave:error',
});

/** Document kinds accepted by the autosave protocol. */
export const AUTOSAVE_KINDS = Object.freeze({
  CHARACTER: 'character',
  DM_RECORD: 'dm-record',
  BOARD: 'board',
});

export const CONNECTION_STATUS = Object.freeze({
  DISCONNECTED: 'disconnected',
  CONNECTING: 'connecting',
  CONNECTED: 'connected',
  RECONNECTING: 'reconnecting',
  FAILED: 'failed',
});

export const ROLES = Object.freeze({
  DM: 'dm',
  PLAYER: 'player',
});

export const SERVER_STATE = Object.freeze({
  STOPPED: 'stopped',
  STARTING: 'starting',
  RUNNING: 'running',
  STOPPING: 'stopping',
  ERROR: 'error',
});

export const VOICE_SIGNALING_MODE = Object.freeze({
  LOCAL: 'local',
  INTERNET: 'internet',
});

/**
 * Error codes returned in session acknowledgments and error events.
 */
export const ERROR_CODES = Object.freeze({
  INVALID_PAYLOAD: 'E_INVALID_PAYLOAD',
  INVALID_SESSION: 'E_INVALID_SESSION',
  INVALID_DISPLAY_NAME: 'E_INVALID_DISPLAY_NAME',
  DUPLICATE_SESSION_MEMBER: 'E_DUPLICATE_SESSION_MEMBER',
  DUPLICATE_PLAYER_IDENTITY: 'E_DUPLICATE_PLAYER_IDENTITY',
  UNAUTHORIZED_ROLE: 'E_UNAUTHORIZED_ROLE',
  UNAUTHORIZED_IDENTITY: 'E_UNAUTHORIZED_IDENTITY',
  SESSION_NOT_FOUND: 'E_SESSION_NOT_FOUND',
  SERVER_SHUTTING_DOWN: 'E_SERVER_SHUTTING_DOWN',
  VOICE_MESH_FULL: 'E_VOICE_MESH_FULL',
  INVALID_PEER_ID: 'E_INVALID_PEER_ID',
  DUPLICATE_PEER_ID: 'E_DUPLICATE_PEER_ID',
  NOT_JOINED: 'E_NOT_JOINED',
});
