const path = require('path');
// Läs alltid server/.env, oavsett vilken katalog processen startas från (pm2 startar från repots rot).
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const db = require('./db');
const { startMqttClient } = require('./mqttClient');
const { startNexBlue, getLastEv } = require('./nexblue');
const { startZen } = require('./zen');
const { startRoborock, getLastVacuum } = require('./roborock');
const { startTuya, getLastTuya, getDeviceDetails } = require('./tuya');
const { startElectricity, getLastElectricity } = require('./electricity');
const { getConsumption } = require('./consumption');
const { getCost } = require('./cost');
const { getSoot, setSweptAt } = require('./sootIndicator');
const { parseDeviceEvent, summarizeEvents } = require('./deviceEvents');
const { startPriceControl, getControlStatus } = require('./priceControl');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });

const PORT = process.env.PORT || 3000;
const DIST_DIR = path.join(__dirname, '..', 'client', 'dist');
const HAS_DIST = fs.existsSync(DIST_DIR);

if (HAS_DIST) {
  app.use(express.static(DIST_DIR));
}

app.get('/api/sensors', async (_req, res, next) => {
  try { res.json(await db.getSensors()); } catch (err) { next(err); }
});

app.get('/api/latest', async (_req, res, next) => {
  try { res.json(await db.getLatest()); } catch (err) { next(err); }
});

const STARTED_AT = new Date().toISOString();
app.get('/api/version', (_req, res) => res.json({
  commit: (process.env.APP_COMMIT || 'dev').slice(0, 7),
  builtAt: process.env.APP_BUILD_TIME || null,
  startedAt: STARTED_AT,
}));

app.get('/api/ev', (_req, res) => res.json(getLastEv()));
app.get('/api/vacuum', (_req, res) => res.json(getLastVacuum()));
app.get('/api/tuya', (_req, res) => res.json(getLastTuya()));
app.get('/api/electricity', (_req, res) => res.json(getLastElectricity()));
app.get('/api/control', (_req, res) => res.json(getControlStatus()));
app.get('/api/consumption', async (_req, res, next) => {
  try { res.json(await getConsumption()); } catch (err) { next(err); }
});
app.get('/api/cost', async (_req, res, next) => {
  try { res.json(await getCost()); } catch (err) { next(err); }
});
app.get('/api/soot', async (_req, res, next) => {
  try { res.json(await getSoot()); } catch (err) { next(err); }
});
// Efter en sotning: curl -X POST -H 'Content-Type: application/json' -d '{"date":"2026-12-01"}' http://<host>:3000/api/soot/swept (utan date: idag)
app.post('/api/soot/swept', express.json(), async (req, res, next) => {
  try {
    const { stockholmDate } = require('./consumption');
    setSweptAt(req.body?.date ?? stockholmDate(Date.now()));
    res.json(await getSoot());
  } catch (err) {
    if (/datum/.test(err.message)) return res.status(400).json({ error: err.message });
    return next(err);
  }
});

// Kiosk-Pi:n rapporterar omstarter och nätavbrott hit, se scripts/kiosk/. Ingen inloggning, som övriga skrivande anrop: bara på hemmanätet.
app.post('/api/device-events', express.json({ limit: '4kb' }), async (req, res, next) => {
  try {
    const event = parseDeviceEvent(req.body, Date.now());
    if (event.error) return res.status(400).json({ error: event.error });
    res.json({ stored: await db.insertDeviceEvent(event) });
  } catch (err) { next(err); }
});
app.get('/api/device-events', async (_req, res, next) => {
  try {
    const now = Date.now();
    const events = await db.getDeviceEvents(now - 30 * 86400000, 200);
    res.json({ events: events.slice(0, 30), summary: summarizeEvents(events, now) });
  } catch (err) { next(err); }
});

app.get('/api/tuya/devices/:id', async (req, res, next) => {
  try {
    const details = await getDeviceDetails(req.params.id);
    if (!details) return res.status(404).json({ error: 'unknown device' });
    res.json(details);
  } catch (err) {
    next(err);
  }
});

app.get('/api/history', async (req, res, next) => {
  try {
    const { sensor, from, to, resolution = 'raw', aggregation = 'avg' } = req.query;
    if (!sensor) return res.status(400).json({ error: 'sensor is required' });

    const fromTs = from ? Number(from) : Date.now() - 24 * 60 * 60 * 1000;
    const toTs = to ? Number(to) : Date.now();
    res.json(await db.getHistory(sensor, fromTs, toTs, resolution, aggregation));
  } catch (err) { next(err); }
});

if (HAS_DIST) {
  app.get('*', (_req, res) => {
    res.sendFile(path.join(DIST_DIR, 'index.html'));
  });
}

io.on('connection', async (socket) => {
  console.log(`[ws] client connected: ${socket.id}`);
  try {
    socket.emit('init', await db.getLatest());
    if (getLastEv()) socket.emit('ev', getLastEv());
    if (getLastVacuum()) socket.emit('vacuum', getLastVacuum());
    if (getLastTuya()) socket.emit('tuya', getLastTuya());
    if (getLastElectricity()) socket.emit('electricity', getLastElectricity());
    if (getControlStatus()) socket.emit('control', getControlStatus());
  } catch (err) {
    console.error('[ws] failed to send initial data', err);
  }
  socket.on('disconnect', () => console.log(`[ws] client disconnected: ${socket.id}`));
});

startMqttClient(io);
startNexBlue(io);
startZen(io);
startRoborock(io);
startTuya(io);
startElectricity(io);
startPriceControl(io);

server.listen(PORT, () => {
  console.log(`[server] Home Dashboard running on http://localhost:${PORT}`);
});
