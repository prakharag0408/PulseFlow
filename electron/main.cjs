const { app, BrowserWindow, shell, dialog } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

let mainWindow = null;
let serverRef = null;
let wssRef = null;
let dhanRef = null;
let kiteRef = null;
const PORT = 18787;

async function startBackend() {
  const serverPath = path.join(__dirname, '..', 'server', 'index.js');
  const mod = await import(pathToFileURL(serverPath).href);
  if (mod && typeof mod.startBridgeServer === 'function') {
    const started = await mod.startBridgeServer(PORT, () => {
      setTimeout(() => app.quit(), 400);
    });
    serverRef = started.server;
    wssRef = started.wss;
    dhanRef = started.dhanClient;
    kiteRef = started.kiteMcpClient;
  }
}

async function createWindow() {
  try {
    await startBackend();
  } catch (err) {
    dialog.showErrorBox(
      'PulseFlow Startup Error',
      `Could not start the local backend server on port ${PORT}.\n\n${err instanceof Error ? err.message : String(err)}`
    );
    app.quit();
    return;
  }

  const { screen } = require('electron');
  const { width: scrW, height: scrH } = screen.getPrimaryDisplay().workAreaSize;
  mainWindow = new BrowserWindow({
    width: Math.min(1460, scrW),
    height: Math.min(900, scrH),
    minWidth: 480,
    minHeight: 360,
    title: 'PulseFlow — Live Option Chain & Writer Terminal',
    backgroundColor: '#090d12',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // Restrict external links strictly to http/https
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    try {
      const parsed = new URL(url);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
        shell.openExternal(url);
      }
    } catch {
      // ignore invalid URLs
    }
    return { action: 'deny' };
  });

  await mainWindow.loadURL(`http://127.0.0.1:${PORT}`);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  app.whenReady().then(() => {
    void createWindow();
  });

  app.on('window-all-closed', () => {
    try { dhanRef?.stop?.(); } catch { /* ignore */ }
    try { kiteRef?.stop?.(); } catch { /* ignore */ }
    try { wssRef?.close?.(); } catch { /* ignore */ }
    try { serverRef?.close?.(); } catch { /* ignore */ }
    if (process.platform !== 'darwin') app.quit();
  });
}
