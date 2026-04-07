const { app, BrowserWindow, shell, dialog } = require('electron');
const path = require('path');
const http = require('http');
const fs = require('fs');
const { spawn } = require('child_process');

const isPackagedApp = app.isPackaged;
if (isPackagedApp && !app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow;
let nextServerProcess = null;
const startupLogPath = path.join(__dirname, 'smartnote-startup.log');

const DEV_URL = process.env.SMARTNOTE_URL || 'http://localhost:3000';
const PROD_PORT = process.env.PORT || '3000';
const PROD_URL = `http://127.0.0.1:${PROD_PORT}`;

function logStartup(message) {
  const entry = `${new Date().toISOString()} ${message}\n`;
  try {
    fs.appendFileSync(startupLogPath, entry, 'utf8');
  } catch (_error) {
    // Ignore file logging failures and continue normal startup.
  }
  console.log(message);
}

function waitForServer(url, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;

    function check() {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });

      req.on('error', () => {
        if (Date.now() > deadline) {
          reject(new Error(`Timed out waiting for ${url}`));
          return;
        }
        setTimeout(check, 400);
      });
    }

    check();
  });
}

async function startProductionServer() {
  if (nextServerProcess) {
    return;
  }

  const serverScriptPath = path.join(__dirname, '.next', 'standalone', 'server.js');
  nextServerProcess = spawn(process.execPath, [serverScriptPath], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: PROD_PORT,
      HOSTNAME: '127.0.0.1',
      ELECTRON_RUN_AS_NODE: '1',
    },
    stdio: 'pipe',
    windowsHide: true,
  });

  nextServerProcess.stdout.on('data', (chunk) => {
    console.log(`[next] ${String(chunk).trim()}`);
  });

  nextServerProcess.stderr.on('data', (chunk) => {
    console.error(`[next] ${String(chunk).trim()}`);
  });

  nextServerProcess.on('exit', (code, signal) => {
    console.log(`Next server exited (code=${code}, signal=${signal})`);
    nextServerProcess = null;
  });

  await waitForServer(PROD_URL);
}

async function createWindow() {
  logStartup('Attempting to create Electron window...');
  const isDev = !app.isPackaged;
  let showFallbackTimer;

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    x: 100,
    y: 100,
    show: false,
    alwaysOnTop: false,
    icon: path.join(__dirname, 'public', 'icon.ico'),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  if (isDev) {
    logStartup(`Loading URL: ${DEV_URL}`);
    await mainWindow.loadURL(DEV_URL);
  } else {
    logStartup('Starting bundled Next.js production server...');
    await startProductionServer();
    logStartup(`Loading URL: ${PROD_URL}`);
    await mainWindow.loadURL(PROD_URL);
  }

  // Fallback: ensure the window is shown even if ready-to-show does not fire.
  showFallbackTimer = setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed() && !mainWindow.isVisible()) {
      console.log('Fallback show triggered.');
      logStartup('Fallback show triggered.');
      mainWindow.show();
      mainWindow.focus();
    }
  }, 5000);

  mainWindow.once('ready-to-show', () => {
    logStartup('Window ready-to-show, showing now.');
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer);
    }
    mainWindow.show();
    mainWindow.focus();
  });
  mainWindow.webContents.on('did-finish-load', () => {
    logStartup('Window did-finish-load.');
    if (isDev) {
      mainWindow.webContents.openDevTools();
    }
  });
  mainWindow.webContents.on('did-fail-load', (_event, code, description, validatedURL) => {
    console.error(`Window did-fail-load: code=${code}, description=${description}, url=${validatedURL}`);
    logStartup(`Window did-fail-load: code=${code}, description=${description}, url=${validatedURL}`);
    dialog.showErrorBox('SMARTNOTE failed to load', `URL: ${validatedURL}\nCode: ${code}\n${description}`);
  });
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });
  mainWindow.on('closed', () => {
    if (showFallbackTimer) {
      clearTimeout(showFallbackTimer);
    }
    logStartup('Main window closed.');
    mainWindow = null;
  });
}


app.whenReady().then(() => {
  logStartup('App is ready. Creating window...');
  createWindow().catch((error) => {
    console.error('Failed to create main window:', error);
    logStartup(`Failed to create main window: ${error.message}`);
    app.quit();
  });
});

app.on('second-instance', () => {
  if (!isPackagedApp) {
    return;
  }

  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) {
      mainWindow.restore();
    }
    mainWindow.show();
    mainWindow.focus();
    return;
  }

  createWindow().catch((error) => {
    console.error('Failed to create window on second-instance:', error);
  });
});

app.on('activate', () => {
  if (mainWindow === null) {
    logStartup('App activated. Creating window...');
    createWindow().catch((error) => {
      console.error('Failed to recreate main window:', error);
      logStartup(`Failed to recreate main window: ${error.message}`);
    });
  }
});

app.on('window-all-closed', () => {
  logStartup('window-all-closed received.');
  if (nextServerProcess) {
    nextServerProcess.kill();
    nextServerProcess = null;
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', () => {
  logStartup('before-quit received.');
});

process.on('uncaughtException', (error) => {
  logStartup(`uncaughtException: ${error.message}`);
});

process.on('unhandledRejection', (reason) => {
  logStartup(`unhandledRejection: ${String(reason)}`);
});