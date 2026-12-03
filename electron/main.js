import { app, BrowserWindow, clipboard, dialog, ipcMain, session, shell } from 'electron';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkpoint } from '../database/index.js';
import { openDatabaseWithRecovery } from '../database/recovery.js';
import { createBackup, startBackupSchedule } from '../database/backup.js';
import { createRepositories } from '../database/repositories.js';
import { seedIfEmpty } from '../database/seed.js';
import { initStorage } from '../storage/index.js';
import {
  getLocalIpAddresses,
  getServerStatus,
  startServer,
  stopServer,
} from '../backend/server.js';
import { createAssetService } from '../backend/assetService.js';
import { registerAssetIpcHandlers } from './assetIpc.js';
import { DEFAULT_PORT } from '../shared/events.js';
import { MAX_ASSET_BYTES, sanitizeProxyAssetPath } from '../src/net/webrtcProtocol.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_URL = process.env.VITE_DEV_SERVER_URL; // set by `npm run dev`
const APP_ICON = path.join(__dirname, '../dist/untitled-vtt.png');

// Keep the original Chromium profile and campaign database after the rename.
if (!app.commandLine.hasSwitch('user-data-dir')) {
  const dataPath = path.join(app.getPath('appData'), 'Hakton');
  mkdirSync(dataPath, { recursive: true });
  app.setPath('userData', dataPath);
}

let db = null;
let repos = null;
let storage = null;
let server = null;
let mainWindow = null;
let popoutWindow = null;
let recoveryInfo = null;
let stopBackups = null;
let currentUser = null;

// Unlock desktop audio playback without requiring an extra click barrier.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// Only one Hakton instance: a second one would fight over the port and SQLite file.
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!mainWindow.isVisible()) mainWindow.show();
    mainWindow.focus();
  });
  app.whenReady().then(bootstrap).catch(fatal);
}

function buildServerInfo() {
  if (!server) {
    return {
      running: false,
      url: null,
      port: null,
      hostSecret: null,
      sessionId: null,
      lanIps: getLocalIpAddresses(),
      lanUrls: [],
      status: getServerStatus(),
    };
  }
  return {
    running: true,
    url: server.localUrl,
    port: server.port,
    hostSecret: server.hostSecret,
    sessionId: server.sessionId,
    lanIps: server.lanIps,
    lanUrls: server.lanUrls,
    roomCode: server.roomCode,
    internetCode: server.internetCode,
    status: server.getStatus(),
  };
}

function registerIpcHandlers() {
  ipcMain.on('hakton:quit', (event) => {
    if (mainWindow && event.senderFrame === mainWindow.webContents.mainFrame) app.quit();
  });

  ipcMain.handle('hakton:clipboard:copy-room-code', (event, code) => {
    if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame ||
        typeof code !== 'string' || !/^[a-z0-9-]{1,128}$/i.test(code)) return false;
    clipboard.writeText(code);
    return true;
  });

  ipcMain.handle('hakton:assets:read-shared-image', async (event, requestedPath) => {
    const assetPath = sanitizeProxyAssetPath(requestedPath);
    if (!mainWindow || event.senderFrame !== mainWindow.webContents.mainFrame ||
        !server || !assetPath?.startsWith('/assets/')) {
      throw new Error('Map image is not available from the local host.');
    }
    // Use the embedded server's loopback address directly. Renderer fetches
    // can be blocked by browser network rules before reaching this endpoint.
    const response = await fetch(new URL(assetPath, server.localUrl), {
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`Host returned ${response.status} for asset.`);
    }
    const mimeType = response.headers.get('content-type');
    const size = Number(response.headers.get('content-length'));
    if (!mimeType?.startsWith('image/') || !Number.isSafeInteger(size) || size <= 0 || size > MAX_ASSET_BYTES) {
      await response.body?.cancel();
      throw new Error(size > MAX_ASSET_BYTES
        ? 'Asset exceeds 25 MiB P2P transfer limit.'
        : 'Host did not return an image file.');
    }
    return { mimeType, bytes: await response.arrayBuffer() };
  });

  ipcMain.handle('hakton:user:has-account', () => ({
    ok: true,
    hasAccount: Boolean(repos?.users?.hasAny()),
  }));

  ipcMain.handle('hakton:user:get-current', () => {
    if (!currentUser && repos?.users?.hasAny()) {
      currentUser = repos.users.first();
    }
    return {
      ok: true,
      hasAccount: Boolean(repos?.users?.hasAny()),
      user: currentUser,
    };
  });

  ipcMain.handle('hakton:user:create', (_event, credentials = {}) => {
    try {
      const user = repos.users.create(credentials);
      currentUser = user;
      return { ok: true, user };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('hakton:user:login', (_event, credentials = {}) => {
    try {
      const user = repos.users.authenticate(credentials);
      if (!user) {
        return { ok: false, error: 'Invalid account name or password.' };
      }
      currentUser = user;
      return { ok: true, user };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('hakton:user:logout', () => {
    currentUser = null;
    return { ok: true };
  });

  ipcMain.handle('hakton:campaigns:list', () => {
    try {
      return { ok: true, campaigns: repos.campaigns.list() };
    } catch (err) {
      return { ok: false, error: err.message, campaigns: [] };
    }
  });

  ipcMain.handle('hakton:campaigns:create', (_event, payload = {}) => {
    try {
      const campaign = repos.campaigns.create(payload);
      return { ok: true, campaign };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('hakton:campaigns:update', (_event, payload = {}) => {
    try {
      const campaign = repos.campaigns.update(payload?.id, payload);
      return { ok: Boolean(campaign), campaign };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('hakton:campaigns:delete', (_event, payload = {}) => {
    try {
      const deleted = repos.campaigns.delete(payload?.id);
      return { ok: true, deleted };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  const resolveNotesOwner = (payload) =>
    currentUser?.id || (typeof payload?.ownerId === 'string' ? payload.ownerId.trim() : '');

  ipcMain.handle('hakton:notes:list', (_event, payload = {}) => {
    try {
      const ownerId = resolveNotesOwner(payload);
      if (!ownerId) return { ok: false, error: 'Account required.', folders: [], notes: [] };
      if (payload?.importLegacyDm && repos?.dmRecords?.listAll) {
        repos.notes.importLegacyDmNotes(ownerId, repos.dmRecords.listAll());
      }
      return { ok: true, ...repos.notes.list(ownerId) };
    } catch (err) {
      return { ok: false, error: err.message, folders: [], notes: [] };
    }
  });

  ipcMain.handle('hakton:notes:create-folder', (_event, payload = {}) => {
    try {
      const ownerId = resolveNotesOwner(payload);
      const folder = repos.notes.createFolder({ ...payload, ownerId });
      return { ok: true, folder };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('hakton:notes:rename-folder', (_event, payload = {}) => {
    try {
      const ownerId = resolveNotesOwner(payload);
      const folder = repos.notes.renameFolder({ ...payload, ownerId });
      return { ok: Boolean(folder), folder };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('hakton:notes:delete-folder', (_event, payload = {}) => {
    try {
      const ownerId = resolveNotesOwner(payload);
      const result = repos.notes.deleteFolder({ id: payload?.id, ownerId });
      return { ok: true, ...result };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('hakton:notes:create-note', (_event, payload = {}) => {
    try {
      const ownerId = resolveNotesOwner(payload);
      const note = repos.notes.createNote({ ...payload, ownerId });
      return { ok: true, note };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('hakton:notes:update-note', (_event, payload = {}) => {
    try {
      const ownerId = resolveNotesOwner(payload);
      const note = repos.notes.updateNote({ ...payload, ownerId });
      return { ok: Boolean(note), note };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('hakton:notes:delete-note', (_event, payload = {}) => {
    try {
      const ownerId = resolveNotesOwner(payload);
      const deleted = repos.notes.deleteNote({ id: payload?.id, ownerId });
      return { ok: true, deleted };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('hakton:server-info', () => buildServerInfo());

  ipcMain.handle('hakton:server-status', () => getServerStatus());

  ipcMain.handle('hakton:recovery-status', () => recoveryInfo);

  ipcMain.handle('hakton:server-start', async (_event, opts = {}) => {
    try {
      if (server) {
        await stopServer();
        server = null;
      }
      const targetPort =
        opts?.port !== undefined
          ? Number(opts.port)
          : Number(process.env.HAKTON_PORT) || DEFAULT_PORT;

      server = await startServer({
        repos,
        storage,
        port: targetPort,
        host: opts?.host || '0.0.0.0',
        sessionId: opts?.sessionId,
        sessionName: opts?.sessionName,
      });
      console.log(`[hakton] backend listening on :${server.port}`);
      return {
        ok: true,
        ...buildServerInfo(),
      };
    } catch (err) {
      console.error('[hakton] failed to start host server:', err.message);
      return {
        ok: false,
        error: err.message,
        code: err.code || 'E_SERVER_START_FAILED',
        ...buildServerInfo(),
      };
    }
  });

  ipcMain.handle('hakton:server-stop', async () => {
    try {
      await stopServer();
      server = null;
      console.log('[hakton] backend stopped');
      return {
        ok: true,
        ...buildServerInfo(),
      };
    } catch (err) {
      return {
        ok: false,
        error: err.message,
        ...buildServerInfo(),
      };
    }
  });

  // Narrowly scoped Asset Management & Catalog IPC operations
  const assetService = createAssetService({
    storage,
    repos,
    getBaseUrl: () => (server ? server.localUrl ?? `http://127.0.0.1:${server.port}` : null),
  });
  registerAssetIpcHandlers({
    ipcMain,
    dialog,
    getMainWindow: () => mainWindow,
    assetService,
  });

  ipcMain.handle('hakton:popout:set-always-on-top', (_event, enabled) => {
    if (!popoutWindow || popoutWindow.isDestroyed()) {
      return { ok: false, alwaysOnTop: false };
    }
    const next = Boolean(enabled);
    popoutWindow.setAlwaysOnTop(next, 'floating');
    return { ok: true, alwaysOnTop: next };
  });

  ipcMain.handle('hakton:popout:focus', () => {
    if (!popoutWindow || popoutWindow.isDestroyed()) {
      return { ok: false };
    }
    if (popoutWindow.isMinimized()) popoutWindow.restore();
    popoutWindow.show();
    popoutWindow.focus();
    return { ok: true };
  });
}

async function bootstrap() {
  // 1. Storage & Database (integrity check + automatic backup restore)
  storage = initStorage(app.getPath('userData'));
  const opened = openDatabaseWithRecovery({
    filePath: storage.dbPath,
    backupDir: storage.backupsDir,
  });
  db = opened.db;
  recoveryInfo = opened.recovery;

  if (recoveryInfo.recovered) {
    console.warn(`[hakton] recovered database from ${recoveryInfo.backupUsed}`);
  }
  if (recoveryInfo.corruptFile) {
    console.warn(`[hakton] corrupt database preserved at ${recoveryInfo.corruptFile}`);
  }

  repos = createRepositories(db);
  await seedIfEmpty(repos, storage);

  // Snapshot every five minutes so a hard crash never loses more than that.
  stopBackups = startBackupSchedule(db, storage.backupsDir, { intervalMs: 5 * 60 * 1000 });

  // 2. Grant audio/video media permissions for WebRTC voice & camera capture
  const allowedMediaPermissions = new Set([
    'media',
    'audioCapture',
    'videoCapture',
    'mediaKeySystem',
  ]);
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    callback(allowedMediaPermissions.has(permission));
  });
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) =>
    allowedMediaPermissions.has(permission),
  );

  // 3. Register IPC bridge handlers before launching renderer
  registerIpcHandlers();

  // 3. Embedded backend (Socket.IO + PeerJS signaling)
  const port = Number(process.env.HAKTON_PORT) || DEFAULT_PORT;
  try {
    server = await startServer({ repos, storage, port });
    console.log(`[hakton] backend listening on :${server.port}`);
  } catch (err) {
    console.error(`[hakton] initial host startup failed on port ${port}:`, err.message);
  }

  // 4. UI
  createWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    title: 'Untitled VTT',
    icon: APP_ICON,
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#091540',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'), // preload must be CommonJS
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.on('closed', () => {
    if (popoutWindow && !popoutWindow.isDestroyed()) {
      popoutWindow.close();
    }
    popoutWindow = null;
    mainWindow = null;
  });

  // Allow the Voice & Video Call pop-out child window; open any external URLs in the OS browser.
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === 'hakton-video-popout') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 580,
          height: 390,
          minWidth: 280,
          minHeight: 200,
          backgroundColor: '#0b1924',
          autoHideMenuBar: true,
          title: 'Untitled VTT — Voice & Video Call',
          icon: APP_ICON,
          alwaysOnTop: false,
          webPreferences: {
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        },
      };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('did-create-window', (childWindow, details) => {
    if (details?.frameName !== 'hakton-video-popout') return;
    if (popoutWindow && !popoutWindow.isDestroyed() && popoutWindow !== childWindow) {
      popoutWindow.close();
    }
    popoutWindow = childWindow;
    childWindow.setMenuBarVisibility(false);
    childWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    childWindow.on('closed', () => {
      if (popoutWindow === childWindow) {
        popoutWindow = null;
      }
    });
  });

  if (DEV_URL) {
    mainWindow.loadURL(DEV_URL);
    mainWindow.webContents.openDevTools({ mode: 'detach' });
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist/index.html'));
  }
}

let shuttingDown = false;
app.on('before-quit', (event) => {
  if (shuttingDown) return;
  shuttingDown = true;
  event.preventDefault();
  stopBackups?.();
  stopBackups = null;
  Promise.resolve(stopServer())
    .catch(() => {})
    .finally(() => {
      server = null;
      // Final snapshot + WAL checkpoint so the next launch starts clean.
      try {
        if (db && storage?.backupsDir) createBackup(db, storage.backupsDir);
      } catch (error) {
        console.warn('[hakton] shutdown backup failed:', error?.message ?? error);
      }
      try {
        if (db) checkpoint(db);
      } catch {
        // Ignore checkpoint errors during shutdown.
      }
      try {
        db?.close();
      } catch {
        // Ignore close errors during shutdown.
      }
      app.exit(0);
    });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

function fatal(err) {
  console.error('[hakton] fatal during bootstrap:', err);
  app.exit(1);
}
