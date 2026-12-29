import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { getDeviceInfo } from './deviceInfo.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const INSTALLER_DIR = 'D:\\PulseFlow\\installer';
const DEVICES_FILE = path.join(INSTALLER_DIR, 'devices.json');

export function compareSemver(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

export function readLocalManifest() {
  const candidates = [
    path.join(INSTALLER_DIR, 'version.json'),
    path.resolve(__dirname, '../installer/version.json'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) {
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    }
  }
  return null;
}

export function findLocalInstaller(manifest) {
  const candidates = [
    manifest?.installerPath,
    path.join(INSTALLER_DIR, 'PulseFlow-Setup.exe'),
    path.resolve(__dirname, '../installer/PulseFlow-Setup.exe'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

export function recordDeviceCheckIn(entry) {
  if (!entry?.deviceId) return;
  try {
    if (!fs.existsSync(INSTALLER_DIR)) return;
    let devices = {};
    if (fs.existsSync(DEVICES_FILE)) {
      devices = JSON.parse(fs.readFileSync(DEVICES_FILE, 'utf8')) || {};
    }
    devices[entry.deviceId] = {
      deviceId: entry.deviceId,
      hostname: entry.hostname || 'unknown',
      appVersion: entry.appVersion || 'unknown',
      platform: entry.platform || 'unknown',
      arch: entry.arch || 'unknown',
      lastSeenAt: new Date().toISOString(),
    };
    fs.writeFileSync(DEVICES_FILE, JSON.stringify(devices, null, 2), 'utf8');
  } catch {
    // ignore read-only / remote client without D: drive
  }
}

export function listRegisteredDevices() {
  try {
    if (fs.existsSync(DEVICES_FILE)) {
      return Object.values(JSON.parse(fs.readFileSync(DEVICES_FILE, 'utf8')) || {});
    }
  } catch {
    // ignore
  }
  return [];
}

// Track live download state so UI can poll progress smoothly
export const downloadState = {
  status: 'idle', // 'idle' | 'downloading' | 'ready' | 'installing' | 'error'
  progress: 0,
  targetVersion: null,
  downloadedPath: null,
  error: null,
};

export const DEFAULT_GITHUB_FEED_URL =
  'https://github.com/prakharag0408/PulseFlow/releases/latest/download/version.json';

export async function fetchManifestForDevice(currentVersion) {
  const device = getDeviceInfo(currentVersion);
  const feedUrl =
    device.updateFeedUrl || process.env.UPDATE_FEED_URL || DEFAULT_GITHUB_FEED_URL;

  // Register this device locally if hosted on this PC
  recordDeviceCheckIn(device);

  let manifest = null;
  if (feedUrl) {
    try {
      const sep = feedUrl.includes('?') ? '&' : '?';
      const url = `${feedUrl}${sep}deviceId=${encodeURIComponent(device.deviceId)}&hostname=${encodeURIComponent(
        device.hostname
      )}&version=${encodeURIComponent(currentVersion)}&platform=${device.platform}&arch=${device.arch}`;
      const r = await fetch(url, { redirect: 'follow' });
      if (r.ok) manifest = await r.json();
    } catch {
      // Fallback gracefully to local manifest if offline or GitHub release not yet uploaded
    }
  }
  if (!manifest) {
    manifest = readLocalManifest();
  }

  if (!manifest?.version) {
    return {
      ok: true,
      device,
      currentVersion,
      latestVersion: currentVersion,
      updateAvailable: false,
      notes: 'You are on the latest version.',
    };
  }

  const updateAvailable = compareSemver(manifest.version, currentVersion) > 0;
  return {
    ok: true,
    device,
    currentVersion,
    latestVersion: manifest.version,
    updateAvailable,
    notes: manifest.notes || '',
    downloadUrl: manifest.downloadUrl || '',
    installerPath: manifest.installerPath || '',
    publishedAt: manifest.publishedAt || '',
    downloadState,
  };
}

function launchSilentInstallAndRelaunch(installerPath) {
  // Use a detached .cmd script (much more reliable than inline PowerShell on Windows):
  // 1) wait for current app response to flush
  // 2) force-stop all PulseFlow Chromium helper processes so app.asar is never locked
  // 3) run the NSIS installer silently (/S) synchronously until complete
  // 4) relaunch the freshly updated PulseFlow.exe automatically
  const logPath = path.join(os.tmpdir(), 'pulseflow-update.log');
  const scriptPath = path.join(os.tmpdir(), 'pulseflow-update-helper.cmd');
  const safeInstaller = installerPath.replace(/"/g, '');
  const lines = [
    '@echo off',
    `echo [%DATE% %TIME%] Waiting for PulseFlow to close... > "${logPath}"`,
    'timeout /t 2 /nobreak > nul',
    'taskkill /F /IM PulseFlow.exe /T > nul 2>&1',
    'timeout /t 2 /nobreak > nul',
    `echo [%DATE% %TIME%] Installing "${safeInstaller}" silently... >> "${logPath}"`,
    `start /wait "" "${safeInstaller}" /S`,
    `echo [%DATE% %TIME%] Installer exit code: %ERRORLEVEL% >> "${logPath}"`,
    'timeout /t 2 /nobreak > nul',
    'if exist "%LOCALAPPDATA%\\Programs\\PulseFlow\\PulseFlow.exe" (',
    `  echo [%DATE% %TIME%] Relaunching PulseFlow... >> "${logPath}"`,
    '  start "" "%LOCALAPPDATA%\\Programs\\PulseFlow\\PulseFlow.exe"',
    ')',
    `del /f /q "${scriptPath}" > nul 2>&1`,
  ];
  fs.writeFileSync(scriptPath, lines.join('\r\n'), 'utf8');

  spawn('cmd.exe', ['/c', scriptPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  }).unref();
}

export async function downloadAndInstallUpdate(currentVersion) {
  const check = await fetchManifestForDevice(currentVersion);
  if (!check.ok) throw new Error('Update check failed');

  // Option A: remote HTTP/HTTPS download URL (downloads inside app, NO browser!)
  if (check.downloadUrl && /^https?:\/\//i.test(check.downloadUrl)) {
    downloadState.status = 'downloading';
    downloadState.progress = 2;
    downloadState.targetVersion = check.latestVersion;
    downloadState.error = null;

    const targetPath = path.join(os.tmpdir(), `PulseFlow-Setup-v${check.latestVersion}.exe`);
    const res = await fetch(check.downloadUrl, { redirect: 'follow' });
    if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);

    const total = Number(res.headers.get('content-length') || 0);
    const reader = res.body?.getReader();
    const out = fs.createWriteStream(targetPath);
    let received = 0;

    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        out.write(Buffer.from(value));
        received += value.length;
        if (total > 0) {
          downloadState.progress = Math.min(99, Math.round((received / total) * 100));
        }
      }
    }
    await new Promise((resolve) => out.end(resolve));

    downloadState.status = 'installing';
    downloadState.progress = 100;
    downloadState.downloadedPath = targetPath;

    launchSilentInstallAndRelaunch(targetPath);
    setTimeout(() => process.exit(0), 600);
    return { ok: true, mode: 'downloaded-silent', path: targetPath };
  }

  // Option B: local installer on this PC
  const localInstaller = findLocalInstaller(check);
  if (!localInstaller) {
    throw new Error('No downloadUrl or local installer found for this update.');
  }

  downloadState.status = 'installing';
  downloadState.progress = 100;
  downloadState.targetVersion = check.latestVersion;
  downloadState.downloadedPath = localInstaller;

  launchSilentInstallAndRelaunch(localInstaller);
  setTimeout(() => process.exit(0), 600);
  return { ok: true, mode: 'local-silent', path: localInstaller };
}
