// Händelser från kiosk-Pi:n: omstarter (boot), nätavbrott (net-outage) och när webbläsaren startats om (browser-restart).
const KINDS = ['boot', 'net-outage', 'browser-restart', 'wifi-reset', 'net-reboot'];
const MAX_AGE_MS = 30 * 86400000;
const MAX_FUTURE_MS = 5 * 60000;

const optInt = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' && v !== undefined ? Math.round(Number(v)) : null);

// Validerar en rapport. ts = när det hände (epoch-ms; kiosken skickar den själv eftersom rapporten kan ha legat i kö medan nätet var nere).
function parseDeviceEvent(body, now) {
  if (!body || typeof body !== 'object') return { error: 'body must be a JSON object' };
  const device = typeof body.device === 'string' ? body.device.trim().slice(0, 40) : '';
  if (!device) return { error: 'device is required' };
  if (!KINDS.includes(body.kind)) return { error: `kind must be one of ${KINDS.join(', ')}` };
  const ts = optInt(body.ts);
  if (ts === null) return { error: 'ts (epoch ms) is required' };
  if (ts > now + MAX_FUTURE_MS || ts < now - MAX_AGE_MS) return { error: 'ts is outside the accepted range' };
  const prevEndTs = optInt(body.prevEndTs);
  return {
    device,
    kind: body.kind,
    ts,
    prevEndTs: prevEndTs !== null && prevEndTs <= ts ? prevEndTs : null,
    wifiErrors: optInt(body.wifiErrors),
    durationS: optInt(body.durationS),
    note: typeof body.note === 'string' ? body.note.trim().slice(0, 200) || null : null,
  };
}

// Sammanfattning för dashboarden: senaste omstart och antal omstarter de senaste 24 timmarna och 7 dygnen.
function summarizeEvents(events, now) {
  const boots = events.filter((e) => e.kind === 'boot');
  const since = (ms) => boots.filter((e) => e.ts >= now - ms).length;
  return {
    lastBootTs: boots.length ? Math.max(...boots.map((e) => e.ts)) : null,
    boots24h: since(86400000),
    boots7d: since(7 * 86400000),
  };
}

module.exports = { parseDeviceEvent, summarizeEvents, KINDS };
