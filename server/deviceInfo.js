import os from 'os';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

function getDeviceStorePath() {
  const appData = process.env.APPDATA || process.env.HOME || os.tmpdir();
  const dir = path.join(appData, 'PulseFlow');
  try {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  } catch {
    return path.join(os.tmpdir(), 'pulseflow-device.json');
  }
  return path.join(dir, 'device.json');
}

export function getDeviceInfo(currentVersion = '1.3.0') {
  const storePath = getDeviceStorePath();
  let stored = null;
  try {
    if (fs.existsSync(storePath)) {
      stored = JSON.parse(fs.readFileSync(storePath, 'utf8'));
    }
  } catch {
    stored = null;
  }

  if (!stored?.deviceId) {
    stored = {
      deviceId: `pf-${crypto.randomBytes(4).toString('hex')}`,
      createdAt: new Date().toISOString(),
      updateFeedUrl:
        process.env.UPDATE_FEED_URL ||
        'https://github.com/prakharag0408/PulseFlow/releases/latest/download/version.json',
    };
    try {
      fs.writeFileSync(storePath, JSON.stringify(stored, null, 2), 'utf8');
    } catch {
      // ignore write errors
    }
  }

  return {
    deviceId: stored.deviceId,
    hostname: os.hostname(),
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    appVersion: currentVersion,
    updateFeedUrl: stored.updateFeedUrl || '',
    createdAt: stored.createdAt,
  };
}

export function saveDeviceFeedUrl(feedUrl) {
  const storePath = getDeviceStorePath();
  const info = getDeviceInfo();
  const updated = {
    deviceId: info.deviceId,
    createdAt: info.createdAt,
    updateFeedUrl: String(feedUrl || '').trim(),
  };
  try {
    fs.writeFileSync(storePath, JSON.stringify(updated, null, 2), 'utf8');
  } catch {
    // ignore
  }
  return updated.updateFeedUrl;
}
