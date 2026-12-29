const { app, BrowserWindow, shell } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');

let mainWindow = null;
let serverRef = null;
const PORT = 18787;

async function startBackend() {
  const serverPath = path.join(__dirname, '..', 'server', 'index.js');
  const mod = await import(pathToFileURL(serverPath).href);
  if (mod && typeof mod.startBridgeServer === 'function') {
    const started = await mod.startBridgeServer(PORT);
    serverRef = started.server;
  }
}

async function createWindow() {
  await startBackend();

  mainWindow = new BrowserWindow({
    width: 1460,
    height: 900,
    minWidth: 1120,
    minHeight: 720,
    title: 'PulseFlow — Live Option Chain & Writer Terminal',
    backgroundColor: '#090d12',
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
  });

  // Open external links (like TradingView full window) in default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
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
    if (serverRef) {
      try {
        serverRef.close();
      } catch {
        // ignore
      }
    }
    if (process.platform !== 'darwin') app.quit();
  });
}
