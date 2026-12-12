const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR);

// DASHBOARD_DB används av testerna.
const db = new sqlite3.Database(process.env.DASHBOARD_DB || path.join(DATA_DIR, 'dashboard.db'));

db.serialize(() => {
  db.run('PRAGMA journal_mode = WAL');
  db.run(`
    CREATE TABLE IF NOT EXISTS readings (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      sensor  TEXT    NOT NULL,
      topic   TEXT    NOT NULL,
      value   REAL    NOT NULL,
      unit    TEXT    NOT NULL DEFAULT '',
      ts      INTEGER NOT NULL
    )
  `);
  // value ingår så att historikfrågorna besvaras ur indexet. Annars hämtas varje träff ur tabellen, och då läses
  // nästan hela databasen från SD-kortet för en sensors historik.
  db.run('CREATE INDEX IF NOT EXISTS idx_sensor_ts_value ON readings (sensor, ts, value)');
  db.run('DROP INDEX IF EXISTS idx_sensor_ts');
  // Händelser från enheter utanför servern, t.ex. kiosk-Pi:ns omstarter. Samma (device, kind, ts) sparas bara en gång,
  // så att kiosken kan skicka om köade rapporter utan dubbletter.
  db.run(`
    CREATE TABLE IF NOT EXISTS device_events (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      device      TEXT    NOT NULL,
      kind        TEXT    NOT NULL,
      ts          INTEGER NOT NULL,
      prev_end_ts INTEGER,
      wifi_errors INTEGER,
      duration_s  INTEGER,
      note        TEXT,
      UNIQUE (device, kind, ts)
    )
  `);
  // Elpris per kvart (öre/kWh, rent spotpris). ts_start = kvartens början i epoch-ms.
  db.run(`
    CREATE TABLE IF NOT EXISTS prices (
      area        TEXT    NOT NULL,
      ts_start    INTEGER NOT NULL,
      ore_per_kwh REAL    NOT NULL,
      PRIMARY KEY (area, ts_start)
    )
  `);
});

function run(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

const SENSORS_CTE = `
  WITH RECURSIVE s(sensor) AS (
    SELECT MIN(sensor) FROM readings
    UNION ALL
    SELECT (SELECT MIN(sensor) FROM readings WHERE sensor > s.sensor) FROM s WHERE s.sensor IS NOT NULL
  )`;

module.exports = {
  // Sparar en händelse; returnerar true om den var ny, false om den redan fanns.
  async insertDeviceEvent(e) {
    const r = await run(
      `INSERT OR IGNORE INTO device_events (device, kind, ts, prev_end_ts, wifi_errors, duration_s, note)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [e.device, e.kind, e.ts, e.prevEndTs, e.wifiErrors, e.durationS, e.note],
    );
    return r.changes > 0;
  },

  getDeviceEvents(sinceTs, limit) {
    return all(
      `SELECT device, kind, ts, prev_end_ts AS prevEndTs, wifi_errors AS wifiErrors, duration_s AS durationS, note
       FROM device_events WHERE ts >= ? ORDER BY ts DESC LIMIT ?`,
      [sinceTs, limit],
    );
  },

  // Skriver bara rader som är nya eller har ändrat pris, för att skona SD-kortet.
  // Flerradiga INSERT i stället för en egen transaktion, av samma skäl som i insertReadings.
  async upsertPrices(area, rows) {
    const CHUNK = 300; // 3 parametrar per rad, under SQLites gräns på 999 variabler
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK);
      await run(
        `INSERT INTO prices (area, ts_start, ore_per_kwh) VALUES ${part.map(() => '(?, ?, ?)').join(', ')}
         ON CONFLICT (area, ts_start) DO UPDATE SET ore_per_kwh = excluded.ore_per_kwh
         WHERE ore_per_kwh != excluded.ore_per_kwh`,
        part.flatMap(({ ts, ore }) => [area, ts, ore]),
      );
    }
  },

  // Medelvärde per kvart för en sensor (t.ex. effekt i kW). Kvartar utan mätvärden saknas i resultatet.
  getQuarterAverages(sensor, fromTs, toTs) {
    return all(
      `SELECT (ts / 900000) * 900000 AS ts, AVG(value) AS value, COUNT(*) AS n
       FROM readings WHERE sensor = ? AND ts >= ? AND ts < ?
       GROUP BY ts / 900000 ORDER BY ts`,
      [sensor, fromTs, toTs],
    );
  },

  // Rådata för en sensor i tidsordning: [{ ts, value }]. Till exempel röktemperaturen för sotindikatorn.
  getRawSeries(sensor, fromTs, toTs) {
    return all('SELECT ts, value FROM readings WHERE sensor = ? AND ts >= ? AND ts < ? ORDER BY ts', [sensor, fromTs, toTs]);
  },

  getPrices(area, fromTs, toTs) {
    return all(
      'SELECT ts_start AS ts, ore_per_kwh AS ore FROM prices WHERE area = ? AND ts_start >= ? AND ts_start < ? ORDER BY ts_start',
      [area, fromTs, toTs],
    );
  },

  prunePrices(olderThanTs) {
    return run('DELETE FROM prices WHERE ts_start < ?', [olderThanTs]);
  },

  insertReading(sensor, topic, value, unit, ts = Date.now()) {
    return run('INSERT INTO readings (sensor, topic, value, unit, ts) VALUES (?, ?, ?, ?, ?)', [sensor, topic, value, unit, ts]);
  },

  // Flera rader (backfill av historik). rows: { sensor, topic, value, unit, ts }.
  // Flerradiga INSERT i bitar i stället för en egen transaktion: alla moduler delar en enda SQLite-anslutning, så ett
  // BEGIN här kan krocka med upsertPrices och ge "cannot start a transaction within a transaction". Varje sats är atomär.
  // 5 parametrar per rad och SQLites gräns på 999 variabler ger högst 199 rader per sats.
  async insertReadings(rows) {
    const CHUNK = 199;
    for (let i = 0; i < rows.length; i += CHUNK) {
      const part = rows.slice(i, i + CHUNK);
      await run(
        `INSERT INTO readings (sensor, topic, value, unit, ts) VALUES ${part.map(() => '(?, ?, ?, ?, ?)').join(', ')}`,
        part.flatMap((r) => [r.sensor, r.topic, r.value, r.unit, r.ts]),
      );
    }
  },

  // Senaste lagrade tidpunkt (epoch-ms) för en sensor, eller null om den saknas.
  async getLastReadingTs(sensor) {
    const rows = await all('SELECT MAX(ts) AS ts FROM readings WHERE sensor = ?', [sensor]);
    return rows[0] && rows[0].ts !== null ? rows[0].ts : null;
  },

  // Senaste värdet per sensor. SENSORS_CTE hoppar mellan sensorerna i indexet i stället för att gå igenom alla rader.
  getLatest() {
    return all(`${SENSORS_CTE}
      SELECT r.sensor, r.topic, r.value, r.unit, r.ts
      FROM s
      INNER JOIN readings r ON r.id = (SELECT id FROM readings WHERE sensor = s.sensor ORDER BY ts DESC LIMIT 1)
      ORDER BY r.sensor
    `);
  },

  // Enheten tas från senaste raden.
  getSensors() {
    return all(`${SENSORS_CTE}
      SELECT s.sensor, (SELECT unit FROM readings WHERE sensor = s.sensor ORDER BY ts DESC LIMIT 1) AS unit
      FROM s WHERE s.sensor IS NOT NULL ORDER BY s.sensor
    `);
  },

  getHistory(sensor, from, to, resolution, aggregation = 'avg') {
    const agg = aggregation === 'sum' ? 'SUM(value)' : 'AVG(value)';

    // Get raw data (all individual readings)
    const rawPromise = all(`
      SELECT ts, value FROM readings
      WHERE sensor = ? AND ts BETWEEN ? AND ?
      ORDER BY ts
    `, [sensor, from, to]);

    // Get aggregated data
    let aggSql = `
      SELECT
        (ts / 3600000) * 3600000 AS ts,
        ${agg} AS value
      FROM readings
      WHERE sensor = ? AND ts BETWEEN ? AND ?
      GROUP BY ts / 3600000
      ORDER BY ts
    `;

    if (resolution === 'day') {
      aggSql = `
        SELECT
          (ts / 86400000) * 86400000 AS ts,
          ${agg} AS value
        FROM readings
        WHERE sensor = ? AND ts BETWEEN ? AND ?
        GROUP BY ts / 86400000
        ORDER BY ts
      `;
    } else if (resolution === 'week') {
      aggSql = `
        SELECT
          (ts / 604800000) * 604800000 AS ts,
          ${agg} AS value
        FROM readings
        WHERE sensor = ? AND ts BETWEEN ? AND ?
        GROUP BY ts / 604800000
        ORDER BY ts
      `;
    } else if (resolution === 'month') {
      aggSql = `
        SELECT
          (ts / 2592000000) * 2592000000 AS ts,
          ${agg} AS value
        FROM readings
        WHERE sensor = ? AND ts BETWEEN ? AND ?
        GROUP BY ts / 2592000000
        ORDER BY ts
      `;
    } else if (resolution === 'year') {
      aggSql = `
        SELECT
          (ts / 31536000000) * 31536000000 AS ts,
          ${agg} AS value
        FROM readings
        WHERE sensor = ? AND ts BETWEEN ? AND ?
        GROUP BY ts / 31536000000
        ORDER BY ts
      `;
    }

    // If raw resolution, skip aggregation
    if (resolution === 'raw') {
      return rawPromise.then(raw => ({ raw, aggregated: [] }));
    }

    const aggPromise = all(aggSql, [sensor, from, to]);

    return Promise.all([rawPromise, aggPromise]).then(([raw, aggregated]) => ({
      raw,
      aggregated
    }));
  },

  pruneOlderThan(days) {
    const cutoff = Date.now() - days * 86400000;
    return run('DELETE FROM readings WHERE ts < ?', [cutoff]);
  }
};
