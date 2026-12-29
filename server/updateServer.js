/**
 * Dedicated LAN / Multi-Device Update Server for PulseFlow (port 18790)
 * Run with: npm run update-server
 */

import express from 'express';
import fs from 'fs';
import {
  readLocalManifest,
  findLocalInstaller,
  recordDeviceCheckIn,
  listRegisteredDevices,
} from './updateService.js';

const PORT = Number(process.env.UPDATE_PORT || 18790);
const ADMIN_TOKEN = process.env.PULSEFLOW_ADMIN_TOKEN || '';
const PUBLIC_BASE_URL = process.env.PULSEFLOW_PUBLIC_BASE_URL || '';
const app = express();

app.get('/api/updates/manifest', (req, res) => {
  if (req.query.deviceId) {
    recordDeviceCheckIn({
      deviceId: String(req.query.deviceId),
      hostname: String(req.query.hostname || 'remote'),
      appVersion: String(req.query.version || 'unknown'),
      platform: String(req.query.platform || 'unknown'),
      arch: String(req.query.arch || 'unknown'),
    });
  }
  const manifest = readLocalManifest();
  if (!manifest) return res.status(404).json({ ok: false, error: 'No manifest published.' });
  const baseUrl = PUBLIC_BASE_URL || `http://127.0.0.1:${PORT}`;
  res.json({
    ...manifest,
    downloadUrl: manifest.downloadUrl || `${baseUrl}/api/updates/download`,
  });
});

app.get('/api/updates/download', (_req, res) => {
  const manifest = readLocalManifest();
  const file = findLocalInstaller(manifest);
  if (!file) return res.status(404).send('Installer not found.');
  const stat = fs.statSync(file);
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Length', stat.size);
  res.setHeader('Content-Disposition', `attachment; filename="PulseFlow-Setup-v${manifest?.version || 'latest'}.exe"`);
  fs.createReadStream(file).pipe(res);
});

app.get('/api/updates/devices', (req, res) => {
  if (ADMIN_TOKEN && req.get('x-pulseflow-token') !== ADMIN_TOKEN) {
    return res.status(401).json({ ok: false, error: 'Unauthorized' });
  }
  res.json({ ok: true, devices: listRegisteredDevices() });
});

app.listen(PORT, '127.0.0.1', () => {
  console.log(`[PulseFlow Update Server] listening on http://127.0.0.1:${PORT}`);
});
