/**
 * Dedicated LAN / Multi-Device Update Server for PulseFlow (port 18790)
 * Antigravity updates D:\PulseFlow\installer\version.json & PulseFlow-Setup.exe,
 * and EVERY device running PulseFlow downloads updates straight from here.
 *
 * Run with: npm run update-server
 */

import express from 'express';
import cors from 'cors';
import fs from 'fs';
import {
  readLocalManifest,
  findLocalInstaller,
  recordDeviceCheckIn,
  listRegisteredDevices,
} from './updateService.js';

const PORT = Number(process.env.UPDATE_PORT || 18790);
const app = express();
app.use(cors());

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
  if (!manifest) {
    return res.status(404).json({ ok: false, error: 'No manifest published.' });
  }
  const host = req.get('host');
  res.json({
    ...manifest,
    downloadUrl: manifest.downloadUrl || `http://${host}/api/updates/download`,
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

app.get('/api/updates/devices', (_req, res) => {
  res.json({ ok: true, devices: listRegisteredDevices() });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[PulseFlow Update Server] listening on http://0.0.0.0:${PORT}`);
  console.log(`[PulseFlow Update Server] Manifest: /api/updates/manifest | Devices: /api/updates/devices`);
});
