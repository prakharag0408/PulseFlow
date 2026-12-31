import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import { getDeviceInfo } from './deviceInfo.js';
import { compareSemver, isValidSemver } from './quant.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const INSTALLER_DIR = process.env.PULSEFLOW_INSTALLER_DIR || 'D:\\PulseFlow\\installer';
const DEVICES_FILE = path.join(INSTALLER_DIR, 'devices.json');
const MAX_DEVICES = 200;

export { compareSemver };

export function sanitizeField(val, maxLen = 64) {
  return String(val ?? '')
    .replace(/[^a-zA-Z0-9._-]/g, '')
    .slice(0, maxLen);
}

export function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('error', reject);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
  });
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
  const safeVersion = isValidSemver(manifest?.version) ? manifest.version : null;
  const candidates = [
    manifest?.installerPath,
    safeVersion ? path.join(INSTALLER_DIR, `v${safeVersion}`, `PulseFlow-Setup-v${safeVersion}.exe`) : null,
    path.join(INSTALLER_DIR, 'PulseFlow-Setup.exe'),
  ].filter(Boolean);
  return candidates.find((p) => fs.existsSync(p)) || null;
}

export function recordDeviceCheckIn(entry) {
  const deviceId = sanitizeField(entry?.deviceId, 40);
  if (!deviceId) return;
  try {
    if (!fs.existsSync(INSTALLER_DIR)) return;
    let devices = {};
    if (fs.existsSync(DEVICES_FILE)) {
      devices = JSON.parse(fs.readFileSync(DEVICES_FILE, 'utf8')) || {};
    }
    devices[deviceId] = {
      deviceId,
      hostname: sanitizeField(entry.hostname, 64) || 'unknown',
      appVersion: isValidSemver(entry.appVersion) ? entry.appVersion : 'unknown',
      platform: sanitizeField(entry.platform, 20) || 'unknown',
      arch: sanitizeField(entry.arch, 20) || 'unknown',
      lastSeenAt: new Date().toISOString(),
    };
    const keys = Object.keys(devices);
    if (keys.length > MAX_DEVICES) {
      keys
        .sort((a, b) => String(devices[a].lastSeenAt).localeCompare(String(devices[b].lastSeenAt)))
        .slice(0, keys.length - MAX_DEVICES)
        .forEach((k) => delete devices[k]);
    }
    fs.writeFileSync(DEVICES_FILE, JSON.stringify(devices, null, 2), 'utf8');
  } catch {
    // ignore read-only / remote clients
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

export const downloadState = {
  status: 'idle',
  progress: 0,
  targetVersion: null,
  downloadedPath: null,
  error: null,
};

export const DEFAULT_GITHUB_FEED_URL =
  'https://github.com/prakharag0408/PulseFlow/releases/latest/download/version.json';

let requestQuitCallback = () => {
  setTimeout(() => process.exit(0), 600);
};

export function setQuitHandler(fn) {
  if (typeof fn === 'function') requestQuitCallback = fn;
}

export async function fetchManifestForDevice(currentVersion) {
  const device = getDeviceInfo(currentVersion);
  const feedUrl = device.updateFeedUrl || process.env.UPDATE_FEED_URL || DEFAULT_GITHUB_FEED_URL;
  recordDeviceCheckIn(device);

  let manifest = null;
  if (feedUrl && /^https:\/\//i.test(feedUrl)) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const sep = feedUrl.includes('?') ? '&' : '?';
      const url = `${feedUrl}${sep}deviceId=${encodeURIComponent(device.deviceId)}&hostname=${encodeURIComponent(
        device.hostname
      )}&version=${encodeURIComponent(currentVersion)}&platform=${device.platform}&arch=${device.arch}`;
      const r = await fetch(url, { redirect: 'follow', signal: controller.signal });
      if (r.ok) manifest = await r.json();
    } catch {
      // Fall back to local manifest if offline
    } finally {
      clearTimeout(timer);
    }
  }
  if (!manifest) {
    manifest = readLocalManifest();
  }

  if (!manifest?.version || !isValidSemver(manifest.version)) {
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
    notes: String(manifest.notes || '').slice(0, 500),
    downloadUrl: manifest.downloadUrl || '',
    sha256: typeof manifest.sha256 === 'string' ? manifest.sha256.trim().toLowerCase() : '',
    installerPath: manifest.installerPath || '',
    publishedAt: manifest.publishedAt || '',
    downloadState,
  };
}

function launchSilentInstallAndRelaunch(installerPath) {
  // Pass installer path strictly via environment variable (no shell string interpolation injection!)
  const logPath = path.join(os.tmpdir(), 'pulseflow-update.log');
  const scriptPath = path.join(os.tmpdir(), 'pulseflow-update-helper.cmd');
  const lines = [
    '@echo off',
    `echo [%DATE% %TIME%] Waiting for PulseFlow to close... > "${logPath}"`,
    'timeout /t 2 /nobreak > nul',
    'taskkill /F /IM PulseFlow.exe /T > nul 2>&1',
    'timeout /t 2 /nobreak > nul',
    `echo [%DATE% %TIME%] Installing silently... >> "${logPath}"`,
    'start /wait "" "%PULSEFLOW_SETUP_EXE%" /S',
    `echo [%DATE% %TIME%] Exit code: %ERRORLEVEL% >> "${logPath}"`,
    'timeout /t 2 /nobreak > nul',
    'if exist "%LOCALAPPDATA%\\Programs\\PulseFlow\\PulseFlow.exe" (',
    '  start "" "%LOCALAPPDATA%\\Programs\\PulseFlow\\PulseFlow.exe"',
    ')',
    `del /f /q "${scriptPath}" > nul 2>&1`,
  ];
  fs.writeFileSync(scriptPath, lines.join('\r\n'), 'utf8');

  spawn('cmd.exe', ['/c', scriptPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, PULSEFLOW_SETUP_EXE: installerPath },
  }).unref();
}

const OFFICIAL_RELEASE_PREFIX = 'https://github.com/prakharag0408/PulseFlow/';

export function isAllowedUpdateUrl(url) {
  const s = String(url || '').trim();
  if (!/^https:\/\//i.test(s)) return false;
  if (process.env.UPDATE_FEED_URL && s === process.env.UPDATE_FEED_URL) return true;
  return s.startsWith(OFFICIAL_RELEASE_PREFIX);
}

export async function downloadAndInstallUpdate(currentVersion) {
  if (downloadState.status === 'downloading') {
    throw new Error('An update download is already in progress.');
  }
  const check = await fetchManifestForDevice(currentVersion);
  if (!check.ok) throw new Error('Update check failed');
  if (!isValidSemver(check.latestVersion)) {
    throw new Error('Invalid version string in update manifest.');
  }

  // Option A: remote HTTPS download URL (official GitHub Releases + mandatory SHA-256!)
  if (check.downloadUrl) {
    if (!isAllowedUpdateUrl(check.downloadUrl)) {
      throw new Error('Refusing untrusted update download URL.');
    }
    if (!check.sha256 || !/^[a-f0-9]{64}$/.test(check.sha256)) {
      throw new Error('Refusing update installer without a valid SHA-256 checksum.');
    }
    downloadState.status = 'downloading';
    downloadState.progress = 2;
    downloadState.targetVersion = check.latestVersion;
    downloadState.error = null;

    const targetPath = path.join(os.tmpdir(), `PulseFlow-Setup-v${check.latestVersion}.exe`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 180_000);
    let out = null;

    try {
      const res = await fetch(check.downloadUrl, { redirect: 'follow', signal: controller.signal });
      if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
      if (!res.body) throw new Error('Empty response body from update server.');

      const total = Number(res.headers.get('content-length') || 0);
      const reader = res.body.getReader();
      out = fs.createWriteStream(targetPath);
      let writeErr = null;
      out.on('error', (err) => {
        writeErr = err;
      });
      let received = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (writeErr) throw writeErr;
        out.write(Buffer.from(value));
        received += value.length;
        if (total > 0) {
          downloadState.progress = Math.min(99, Math.round((received / total) * 100));
        }
      }
      await new Promise((resolve, reject) => {
        out.end(() => (writeErr ? reject(writeErr) : resolve()));
      });
      out = null;

      if (received === 0 || (total > 0 && received !== total)) {
        try { fs.unlinkSync(targetPath); } catch { /* ignore */ }
        throw new Error('Incomplete installer download.');
      }

      const actualHash = await computeFileSha256(targetPath);
      if (actualHash !== check.sha256) {
        try { fs.unlinkSync(targetPath); } catch { /* ignore */ }
        throw new Error(`SHA-256 mismatch! Expected ${check.sha256.slice(0, 12)}..., got ${actualHash.slice(0, 12)}...`);
      }

      downloadState.status = 'installing';
      downloadState.progress = 100;
      downloadState.downloadedPath = targetPath;
      launchSilentInstallAndRelaunch(targetPath);
      requestQuitCallback();
      return { ok: true, mode: 'downloaded-silent', path: targetPath };
    } catch (err) {
      if (out) {
        try { out.destroy(); } catch { /* ignore */ }
      }
      try { if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath); } catch { /* ignore */ }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  // Option B: local installer on this PC
  const localInstaller = findLocalInstaller(check);
  if (!localInstaller) {
    throw new Error('No HTTPS downloadUrl or local installer found for this update.');
  }
  if (check.sha256) {
    const actualHash = await computeFileSha256(localInstaller);
    if (actualHash !== check.sha256) {
      throw new Error('Local installer SHA-256 checksum mismatch.');
    }
  }

  downloadState.status = 'installing';
  downloadState.progress = 100;
  downloadState.targetVersion = check.latestVersion;
  downloadState.downloadedPath = localInstaller;

  launchSilentInstallAndRelaunch(localInstaller);
  requestQuitCallback();
  return { ok: true, mode: 'local-silent', path: localInstaller };
}
