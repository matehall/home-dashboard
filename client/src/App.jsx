import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { evLimitReason } from "./evLimit.js";
import { fraction, litCount, arcTicks, gaugeMaxKw, TEMP_SCALES, stackPath } from "./gauge.js";
import { trendOf, TREND_CFG } from "./trend.js";
import { boilerStopped } from "./boilerStop.js";
import { sootView, SOOT_SEGS } from "./soot.js";
import { fitPanel, isTap, MAX_BAR_PX, MAX_IDLE_MS } from "./maximize.js";
import { io } from "socket.io-client";
import { LineChart, Line, BarChart, Bar, Cell, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend } from "recharts";
import { angleToIndex } from "./clockMath.js";
import { markExtremes, findExtremes } from "./extremes.js";
import { totalCost, selectedParts, toggleGroup, GROUPS, ALL_GROUPS } from "./costTotal.js";

const API_BASE = "";
const SOCKET_URL = typeof window !== "undefined" ? window.location.origin : "http://192.168.1.8:3000";

const SENSOR_GROUPS = [
  {
    title: "Väderstation",
    sensors: ["utetemperatur", "vind_avg", "vind_gust", "regn"],
  },
  {
    title: "Panna / Värme",
    sensors: ["framledning", "rok_temp", "panntemp", "returledning"],
  },
  {
    title: "Elbilsladdare",
    sensors: ["ev_effekt", "ev_energi_session", "ev_energi_total"],
    extra: "ev",
  },
  {
    title: "El",
    sensors: [],
    extra: "electricity",
    wide: true,
  },
  {
    title: "Robotdammsugare",
    sensors: ["vacuum_batteri", "vacuum_yta"],
    extra: "vacuum",
  },
  {
    title: "Inomhus & brytare",
    sensors: [],
    extra: "tuya",
    wide: true,
  },
];

const SENSOR_LABELS = {
  utetemperatur: "Utetemperatur",
  vind_avg: "AVG Vind",
  vind_gust: "GUST Vind",
  regn: "Regn",
  framledning: "Framledning",
  rok_temp: "Rök temp",
  panntemp: "Panntemperatur",
  returledning: "Returledning",
  ev_effekt: "Laddeffekt",
  ev_energi_session: "Energi (session)",
  ev_energi_total: "Energi (totalt)",
  hus_effekt: "Husets effekt",
  hus_energi_total: "Husets energi (totalt)",
  vacuum_batteri: "Batteri",
  vacuum_yta: "Städad yta",
};

const TIME_RANGES = {
  "1h": { label: "1h", ms: 3600000, resolution: "raw" },
  "6h": { label: "6h", ms: 21600000, resolution: "raw" },
  "24h": { label: "24h", ms: 86400000, resolution: "hour" },
  "7d": { label: "7d", ms: 604800000, resolution: "day" },
  "30d": { label: "30d", ms: 2592000000, resolution: "day" },
  "1y": { label: "1 år", ms: 31536000000, resolution: "month" },
  "all": { label: "Alla", ms: null, resolution: "month" },
};

function formatTime(ts) {
  return new Date(ts).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
}

function formatChartLabel(ts, range) {
  const date = new Date(ts);
  if (range === "1h" || range === "6h" || range === "24h") {
    return date.toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" });
  }
  if (range === "7d" || range === "30d") {
    return date.toLocaleDateString("sv-SE", { day: "2-digit", month: "2-digit" });
  }
  if (range === "1y") {
    return date.toLocaleDateString("sv-SE", { month: "short", year: "2-digit" });
  }
  return date.toLocaleDateString("sv-SE", { year: "numeric", month: "short", day: "2-digit" });
}

function CustomTooltip({ active, payload }) {
  if (!active || !payload || !payload.length) return null;
  const p = payload[0];
  return (
    <div className="custom-tooltip">
      <p style={{ color: "#fbbf24", fontWeight: "600", marginBottom: "4px" }}>
        {p.payload.label ?? p.payload.ts}
      </p>
      <p style={{ color: "#e5e7eb", margin: "4px 0" }}>
        <strong>{p.name}:</strong> {p.value.toFixed(1)}
      </p>
    </div>
  );
}

// Koderna hämtade från Home Assistants NexBlue-integration (sensor.py).
const CHARGING_STATES = {
  0: "Vilar",
  1: "Ansluten",
  2: "Laddar",
  3: "Klar",
  4: "Fel",
  5: "Väntar (lastbalansering)",
  6: "Väntar (fördröjd start)",
  7: "Väntar på bilen",
};
const PHASE_MODES = { 0: "Trefas", 1: "Enfas" };

function yesNo(v, yes, no) {
  return v === null || v === undefined ? "–" : v ? yes : no;
}

function EvPanel({ ev }) {
  if (!ev) return <div className="card ev-panel"><span className="meta">Ingen laddboxdata än</span></div>;
  const state = CHARGING_STATES[ev.charging_state] ?? `Kod ${ev.charging_state}`;
  const tone = ev.charging_state === 2 ? "charging" : ev.charging_state === 4 ? "error" : "idle";
  const amp = (v) => (v != null ? `${v}A` : "–");
  const chips = [
    ["Kabel", yesNo(ev.is_lock, "Låst", "Olåst")],
    ["Box", yesNo(ev.is_disable, "Av", "På")],
    ["Gräns", amp(ev.current_limit_a)],
    ["Säkring", amp(ev.circuit_fuse_a)],
    ["Kabel max", amp(ev.cable_current_limit_a)],
    ["Fas", PHASE_MODES[ev.phase_charging] ?? "–"],
  ];
  return (
    <div className={`card ev-panel ${tone}`}>
      <div className="ev-state">
        <span className="ev-dot" />
        <span className="ev-status">{state}</span>
        <span className="ev-serial">{ev.serial} · Uppdaterad {formatTime(ev.ts)}</span>
      </div>
      {ev.current_a.length > 0 && (
        <div className="ev-phases">
          {ev.current_a.map((a, i) => (
            <div key={i} className="ev-phase">
              <span className="ph">L{i + 1}</span>
              <span className="ph-a">{a.toFixed(1)}<small>A</small></span>
              <span className="ph-v">{ev.voltage_v[i]}V</span>
            </div>
          ))}
        </div>
      )}
      <div className="ev-chips">
        {chips.map(([k, v]) => (<span key={k} className="chip"><em>{k}</em>{v}</span>))}
      </div>
    </div>
  );
}

// Koderna från python-miio (roborockvacuum.py), gäller Roborock S5.
const VACUUM_STATES = {
  1: "Startar", 2: "Frånkopplad från laddare", 3: "Redo", 4: "Fjärrstyrd", 5: "Städar",
  6: "Åker till laddaren", 7: "Manuellt läge", 8: "Laddar", 9: "Laddningsproblem", 10: "Pausad",
  11: "Punktstädning", 12: "Fel", 13: "Stänger av", 14: "Uppdaterar", 15: "Dockar",
  16: "Åker till mål", 17: "Zonstädning", 18: "Rumsstädning", 100: "Laddad",
};
const VACUUM_ERRORS = {
  1: "Lasersensor", 2: "Kollisionssensor", 3: "Hjul svävar", 4: "Stupsensor", 5: "Huvudborste fastnat",
  6: "Sidoborste fastnat", 7: "Hjul fastnat", 8: "Fastnat", 9: "Dammbehållare saknas", 10: "Filter blockerat",
  11: "Magnetfält", 12: "Lågt batteri", 13: "Laddningsproblem", 14: "Batterifel", 15: "Väggsensor smutsig",
  16: "Ställ på plant underlag", 17: "Sidoborste fel", 18: "Sugfläkt fel", 19: "Laddstation utan ström",
  21: "Laser blockerad", 22: "Laddkontakter smutsiga",
};
const VACUUM_FANS = { 101: "Tyst", 102: "Balanserad", 103: "Turbo", 104: "Max", 105: "Moppning" };
const VACUUM_ACTIVE = [4, 5, 7, 11, 16, 17, 18];

function VacuumPanel({ vacuum }) {
  if (!vacuum) return <div className="card ev-panel"><span className="meta">Ingen dammsugardata än</span></div>;
  const hasError = vacuum.error_code > 0;
  const state = hasError ? (VACUUM_ERRORS[vacuum.error_code] ?? `Fel ${vacuum.error_code}`) : (VACUUM_STATES[vacuum.state] ?? `Kod ${vacuum.state}`);
  const tone = hasError || vacuum.state === 12 ? "error" : VACUUM_ACTIVE.includes(vacuum.state) ? "charging" : "idle";
  const chips = [
    ["Batteri", `${vacuum.battery}%`],
    ["Senaste städ", `${Math.round(vacuum.clean_time_s / 60)} min`],
    ["Yta", `${vacuum.clean_area_m2.toFixed(1)} m²`],
    ["Sugkraft", VACUUM_FANS[vacuum.fan_power] ?? "–"],
  ];
  return (
    <div className={`card ev-panel ${tone}`}>
      <div className="ev-state">
        <span className="ev-dot" />
        <span className="ev-status">{state}</span>
        <span className="ev-serial">Roborock S5 · Uppdaterad {formatTime(vacuum.ts)}</span>
      </div>
      <div className="ev-chips">
        {chips.map(([k, v]) => (<span key={k} className="chip"><em>{k}</em>{v}</span>))}
      </div>
    </div>
  );
}

const BATTERY_STATE = { low: "låg", middle: "medel", high: "hög" };

function DeviceDetails({ id, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    let alive = true;
    fetch(`${API_BASE}/api/tuya/devices/${encodeURIComponent(id)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((j) => alive && setData(j))
      .catch((e) => alive && setError(e.message));
    const onKey = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => { alive = false; window.removeEventListener("keydown", onKey); };
  }, [id, onClose]);
  const status = data?.raw?.status;
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal card" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <div className="card-top">
          <span className="label">{data?.device?.name?.trim() ?? "Enhet"}</span>
          <button className="modal-close" onClick={onClose} aria-label="Stäng">×</button>
        </div>
        {error && <div className="meta">Kunde inte hämta: {error}</div>}
        {!data && !error && <div className="meta">Hämtar…</div>}
        {data && (
          <>
            <h4 className="modal-h">Värden</h4>
            <table className="kv">
              <tbody>
                {Object.entries(data.device).map(([k, v]) => (
                  <tr key={k}><th>{k}</th><td>{v === null ? "–" : String(v)}</td></tr>
                ))}
              </tbody>
            </table>
            {Array.isArray(status) && status.length > 0 && (
              <>
                <h4 className="modal-h">Status (rå)</h4>
                <table className="kv">
                  <tbody>{status.map((s) => <tr key={s.code}><th>{s.code}</th><td>{JSON.stringify(s.value)}</td></tr>)}</tbody>
                </table>
              </>
            )}
            <h4 className="modal-h">Tuya-data</h4>
            <pre className="raw">{JSON.stringify(data.raw, null, 2)}</pre>
            <h4 className="modal-h">Specifikation</h4>
            <pre className="raw">{JSON.stringify(data.specifications, null, 2)}</pre>
            {Object.entries(data.probes ?? {}).map(([k, v]) => (
              <div key={k}>
                <h4 className="modal-h">{k}</h4>
                <pre className="raw">{JSON.stringify(v, null, 2)}</pre>
              </div>
            ))}
          </>
        )}
      </div>
    </div>
  );
}

const PRICE_TZ = "Europe/Stockholm";
const QUARTER_MS = 15 * 60 * 1000;
// Intl.DateTimeFormat är dyrt att skapa (flera ms på en Pi 3) och anropas per pris och kvartssegment: skapa en gång.
const DAY_FMT = new Intl.DateTimeFormat("sv-SE", { timeZone: PRICE_TZ });
const QUARTER_FMT = new Intl.DateTimeFormat("sv-SE", { timeZone: PRICE_TZ, hour: "2-digit", minute: "2-digit" });
const dayKey = (ts) => DAY_FMT.format(new Date(ts));
const quarterLabel = (ts) => QUARTER_FMT.format(new Date(ts));
const formatOre = (v) => (v === null || v === undefined ? "–" : `${v.toFixed(1).replace(".", ",")} öre/kWh`);

// Prisklockan: ett dygn som en ring, midnatt överst och medsols. Varje kvart är ett segment vars längd är priset.
const CLK = { size: 340, c: 170, r0: 80, len: 60 };
const MIN_COLOR = "#a78bfa";
const MAX_COLOR = "var(--warn)";
function polar(r, deg) {
  const a = ((deg - 90) * Math.PI) / 180;
  return [CLK.c + r * Math.cos(a), CLK.c + r * Math.sin(a)];
}
function segmentPath(r1, a0, a1) {
  const [x0, y0] = polar(CLK.r0, a0);
  const [x1, y1] = polar(r1, a0);
  const [x2, y2] = polar(r1, a1);
  const [x3, y3] = polar(CLK.r0, a1);
  const f = (n) => n.toFixed(2);
  return `M${f(x0)} ${f(y0)}L${f(x1)} ${f(y1)}A${r1} ${r1} 0 0 1 ${f(x2)} ${f(y2)}L${f(x3)} ${f(y3)}A${CLK.r0} ${CLK.r0} 0 0 0 ${f(x0)} ${f(y0)}Z`;
}

// Generell kvartsklocka: data = [{ ts, v (eller null), past }], colorOf(p) ger segmentfärg. Används för spotpris och förbrukning.
// Visaren går att flytta genom att peka eller dra var som helst på klockan. Efter SELECT_RESET_MS utan rörelse går den tillbaka till nu.
// I en liten panel i köksvyn (TapOpensContext) flyttar bara en dragning visaren, för ett tryck förstorar panelen.
const SELECT_RESET_MS = 30000;
const TapOpensContext = createContext(false);
function QuarterClock({ data, now, colorOf, unit, digits = 1, label, extremes = false }) {
  const [selectedTs, setSelectedTs] = useState(null);
  const svgRef = useRef(null);
  const resetRef = useRef(null);
  const draggingRef = useRef(false);
  const downRef = useRef(null);
  const tapOpens = useContext(TapOpensContext);
  useEffect(() => () => clearTimeout(resetRef.current), []);

  const n = data.length;
  const step = n ? 360 / n : 0;
  const maxV = Math.max(...data.map((p) => p.v ?? 0), 0.001);
  const currentIdx = data.findIndex((p) => p.ts <= now && now < p.ts + QUARTER_MS);
  const fmt = (v) => (v === null || v === undefined ? "–" : v.toFixed(digits).replace(".", ","));
  const r1Of = (p) => CLK.r0 + (p.v === null || p.v === undefined ? 2 : Math.max(3, (CLK.len * Math.max(p.v, 0)) / maxV));

  // Segmenten ritas om bara när data ändras, inte när visaren flyttas (viktigt på en Pi 3).
  const segments = useMemo(
    () =>
      data.map((p, i) => {
        const empty = p.v === null || p.v === undefined;
        return (
          <path
            key={p.ts}
            d={segmentPath(r1Of(p), i * step + 0.25, (i + 1) * step - 0.25)}
            fill={empty ? "var(--clk-past)" : colorOf(p)}
            className={`clk-seg${i === currentIdx ? " now" : ""}${empty ? " empty" : ""}`}
          >
            <title>{`${quarterLabel(p.ts)}  ${empty ? "ingen data" : `${fmt(p.v)} ${unit}`}`}</title>
          </path>
        );
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, colorOf, currentIdx, unit, digits],
  );

  if (!n) return null;

  const select = (clientX, clientY) => {
    const el = svgRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const idx = angleToIndex(clientX - (r.left + r.width / 2), clientY - (r.top + r.height / 2), n);
    setSelectedTs(data[idx].ts);
    clearTimeout(resetRef.current);
    resetRef.current = setTimeout(() => setSelectedTs(null), SELECT_RESET_MS);
  };
  const onDown = (e) => {
    e.currentTarget.setPointerCapture?.(e.pointerId);
    draggingRef.current = true;
    downRef.current = tapOpens ? { x: e.clientX, y: e.clientY } : null;
    if (!tapOpens) select(e.clientX, e.clientY);
  };
  const onMove = (e) => {
    if (!draggingRef.current) return;
    if (downRef.current && isTap(downRef.current, { x: e.clientX, y: e.clientY })) return;
    downRef.current = null;
    select(e.clientX, e.clientY);
  };
  const onUp = () => { draggingRef.current = false; };

  const ex = extremes ? findExtremes(data.map((p) => p.v)) : null;
  const selectedIdx = selectedTs === null ? -1 : data.findIndex((p) => p.ts === selectedTs);
  const activeIdx = selectedIdx >= 0 ? selectedIdx : currentIdx;
  const active = activeIdx >= 0 ? data[activeIdx] : null;
  const isSelected = selectedIdx >= 0 && selectedIdx !== currentIdx;

  const pointerAngle = activeIdx >= 0 ? activeIdx * step + step / 2 : null;
  const [px0, py0] = pointerAngle === null ? [0, 0] : polar(CLK.r0 - 10, pointerAngle);
  const [px1, py1] = pointerAngle === null ? [0, 0] : polar(CLK.r0 + CLK.len + 8, pointerAngle);
  const [kx, ky] = pointerAngle === null ? [0, 0] : polar(CLK.r0 + CLK.len + 8, pointerAngle);

  return (
    <svg
      ref={svgRef}
      className="price-clock"
      viewBox={`0 0 ${CLK.size} ${CLK.size}`}
      role="img"
      aria-label={label}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
    >
      {[0.25, 0.5, 0.75, 1].map((f) => (
        <circle key={f} cx={CLK.c} cy={CLK.c} r={CLK.r0 + CLK.len * f} className="clk-grid" />
      ))}
      <circle cx={CLK.c} cy={CLK.c} r={CLK.r0 - 4} className="clk-core" />
      {Array.from({ length: 24 }, (_, h) => {
        const [x0, y0] = polar(CLK.r0 + CLK.len + 3, h * 15);
        const [x1, y1] = polar(CLK.r0 + CLK.len + (h % 3 === 0 ? 10 : 6), h * 15);
        return <line key={h} x1={x0} y1={y0} x2={x1} y2={y1} className="clk-tick" />;
      })}
      {[0, 3, 6, 9, 12, 15, 18, 21].map((h) => {
        const [x, y] = polar(CLK.r0 + CLK.len + 22, h * 15);
        return <text key={h} x={x} y={y} className="clk-hour" textAnchor="middle" dominantBaseline="central">{String(h).padStart(2, "0")}</text>;
      })}
      {segments}
      {ex && [[ex.minIdx, MIN_COLOR], [ex.maxIdx, MAX_COLOR]].map(([i, c]) => {
        const [dx, dy] = polar(r1Of(data[i]) + 7, i * step + step / 2);
        return (
          <g key={i} className="clk-extreme" style={{ color: c }}>
            <path d={segmentPath(r1Of(data[i]), i * step + 0.25, (i + 1) * step - 0.25)} fill="none" stroke="currentColor" strokeWidth="2" />
            <circle cx={dx} cy={dy} r="4" fill="currentColor" stroke="var(--bg)" strokeWidth="1.5" />
          </g>
        );
      })}
      {isSelected && (
        <path d={segmentPath(r1Of(data[selectedIdx]), selectedIdx * step + 0.25, (selectedIdx + 1) * step - 0.25)} className="clk-sel" />
      )}
      {pointerAngle !== null && <line x1={px0} y1={py0} x2={px1} y2={py1} className={`clk-pointer${isSelected ? " sel" : ""}`} />}
      {pointerAngle !== null && <circle cx={kx} cy={ky} r={isSelected ? 8 : 5} className={`clk-knob${isSelected ? " sel" : ""}`} />}
      {isSelected && <text x={CLK.c} y={CLK.c - 42} className="clk-chosen" textAnchor="middle">Vald</text>}
      <text x={CLK.c} y={CLK.c - 22} className="clk-time" textAnchor="middle">{active ? quarterLabel(active.ts) : ""}</text>
      <text x={CLK.c} y={CLK.c + 8} className="clk-price" textAnchor="middle">{active ? fmt(active.v) : "–"}</text>
      <text x={CLK.c} y={CLK.c + 28} className="clk-unit" textAnchor="middle">{unit}</text>
    </svg>
  );
}

// Spotpris: de 20 % billigaste kommande kvartarna gröna, de 20 % dyraste amber.
function PriceClock({ data, now }) {
  const items = data.map((p) => ({ ts: p.ts, v: p.ore, past: p.past }));
  const upcoming = items.filter((p) => !p.past).map((p) => p.v).sort((x, y) => x - y);
  const lowLimit = upcoming.length >= 5 ? upcoming[Math.floor(upcoming.length * 0.2)] : -Infinity;
  const highLimit = upcoming.length >= 5 ? upcoming[Math.ceil(upcoming.length * 0.8) - 1] : Infinity;
  const colorOf = (p) => {
    if (p.past) return "var(--clk-past)";
    if (p.v <= lowLimit) return "var(--ok)";
    if (p.v >= highLimit) return "var(--warn)";
    return "var(--accent)";
  };
  return <QuarterClock data={items} now={now} colorOf={colorOf} unit="öre/kWh" label="Elpris per kvart över dygnet" extremes />;
}

// Förbrukning: de 20 % högsta kvartarna amber, resten cyan; kvartar utan värde (framtid) är tomma.
function ConsumptionClock({ quarters, now }) {
  const items = quarters.map((q) => ({ ts: q.ts, v: q.kw, past: q.ts + QUARTER_MS <= now }));
  const vals = items.map((p) => p.v).filter((v) => v !== null).sort((x, y) => x - y);
  const highLimit = vals.length >= 5 ? vals[Math.ceil(vals.length * 0.8) - 1] : Infinity;
  const colorOf = (p) => (p.v >= highLimit ? "var(--warn)" : "var(--accent)");
  return <QuarterClock data={items} now={now} colorOf={colorOf} unit="kW" digits={2} label="Husets förbrukning per kvart över dygnet" />;
}

// " kl 23:45" för första kvarten med ett visst pris (samma kvart som markeras på klockan), annars tomt.
function priceTimeOf(data, ore) {
  const p = data.find((x) => x.ore === ore);
  return p ? ` kl ${quarterLabel(p.ts)}` : "";
}

function ElectricityPanel({ electricity }) {
  const [day, setDay] = useState("today");
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000); // så passerade kvartar och visaren följer klockan
    return () => clearInterval(id);
  }, []);
  if (!electricity) return <div className="card ev-panel"><span className="meta">Inga elpriser än</span></div>;

  const todayKey = dayKey(now);
  const tomorrowKey = dayKey(now + 24 * 3600 * 1000);
  const hasTomorrow = electricity.prices.some((p) => dayKey(p.ts) === tomorrowKey);
  const shownKey = day === "tomorrow" && hasTomorrow ? tomorrowKey : todayKey;
  const data = electricity.prices
    .filter((p) => dayKey(p.ts) === shownKey)
    .map((p) => ({ ...p, past: p.ts + QUARTER_MS <= now }));
  const upcoming = electricity.prices.filter((p) => p.ts + QUARTER_MS > now);
  const cheapest = [...upcoming].sort((a, b) => a.ore - b.ore).slice(0, 4).sort((a, b) => a.ts - b.ts);
  const ores = data.map((p) => p.ore);
  const current = electricity.prices.find((p) => p.ts <= now && now < p.ts + QUARTER_MS)?.ore ?? null;

  return (
    <div className="card elpris-panel">
      <div className="card-top">
        <div>
          <span className="meta">Nu ({electricity.area}, rent spotpris)</span>
          <div className="elpris-now">{formatOre(current)}</div>
        </div>
        <div className="elpris-days">
          <button type="button" className={shownKey === todayKey ? "active" : ""} onClick={() => setDay("today")}>Idag</button>
          <button type="button" className={shownKey === tomorrowKey ? "active" : ""} disabled={!hasTomorrow} onClick={() => setDay("tomorrow")}>Imorgon</button>
        </div>
      </div>
      <div className="elpris-body">
        <PriceClock data={data} now={now} />
        <div className="elpris-side">
          {ores.length > 0 && (
            <div className="elpris-stats">
              <span>Lägst <b className="ex-min">{formatOre(Math.min(...ores))}</b>{priceTimeOf(data, Math.min(...ores))}</span>
              <span>Medel <b>{formatOre(ores.reduce((a, b) => a + b, 0) / ores.length)}</b></span>
              <span>Högst <b className="ex-max">{formatOre(Math.max(...ores))}</b>{priceTimeOf(data, Math.max(...ores))}</span>
            </div>
          )}
          {cheapest.length > 0 && (
            <div>
              <h4 className="modal-h">Billigaste kvartarna framåt</h4>
              <ul className="elpris-list">
                {cheapest.map((p) => (
                  <li key={p.ts}><span>{dayKey(p.ts) === todayKey ? "" : "imorgon "}{quarterLabel(p.ts)}</span><b>{formatOre(p.ore)}</b></li>
                ))}
              </ul>
            </div>
          )}
          <div className="clk-legend">
            <span><i style={{ background: "var(--clk-past)" }} />Passerat</span>
            <span><i style={{ background: "var(--ok)" }} />Billigt</span>
            <span><i style={{ background: "var(--accent)" }} />Normalt</span>
            <span><i style={{ background: "var(--warn)" }} />Dyrt</span>
          </div>
        </div>
      </div>
    </div>
  );
}

const kr = (v) => (v === null || v === undefined ? "–" : `${v.toFixed(2).replace(".", ",")} kr`);

// Liten stapel med exakt värde vid hover. series: [{ key, label, kr, kwh }]
// Minsta och största stapeln (utom den pågående perioden) markeras med färg och belopp; övriga dämpas.
function CostBars({ title, series, color }) {
  const ex = markExtremes(series.map((d) => d.kr));
  const colorFor = (i) => (ex && i === ex.minIdx ? MIN_COLOR : ex && i === ex.maxIdx ? MAX_COLOR : color);
  const renderLabel = ({ x, y, width, index }) => {
    if (!ex || (index !== ex.minIdx && index !== ex.maxIdx)) return null;
    const isMin = index === ex.minIdx;
    const edge = index < series.length * 0.2 ? "start" : index > series.length * 0.8 ? "end" : "middle";
    const tx = edge === "start" ? x : edge === "end" ? x + width : x + width / 2;
    return (
      <text x={tx} y={y - 3} textAnchor={edge} className="cost-extreme" fill={isMin ? MIN_COLOR : MAX_COLOR}>
        {`${isMin ? "min" : "max"} ${series[index].kr.toFixed(2).replace(".", ",")}`}
      </text>
    );
  };
  return (
    <div className="cost-bars">
      <h4 className="modal-h">{title}</h4>
      <ResponsiveContainer width="100%" height={80}>
        <BarChart data={series} margin={{ top: 14, right: 0, left: 0, bottom: 0 }}>
          <XAxis dataKey="label" hide />
          <YAxis hide domain={[0, "auto"]} />
          <Tooltip
            cursor={{ fill: "rgba(34, 211, 238, .08)" }}
            content={({ active, payload }) => {
              const d = active && payload?.[0]?.payload;
              if (!d) return null;
              return (
                <div className="custom-tooltip">
                  <p>{d.label}</p>
                  <p>{d.kr === null ? "Ingen data" : `${kr(d.kr)} · ${d.kwh.toFixed(2).replace(".", ",")} kWh`}</p>
                </div>
              );
            }}
          />
          <Bar dataKey="kr" radius={[2, 2, 0, 0]} isAnimationActive={false} label={renderLabel}>
            {series.map((d, i) => (
              <Cell key={d.key} fill={colorFor(i)} fillOpacity={!ex || i === ex.minIdx || i === ex.maxIdx ? 1 : 0.55} />
            ))}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

// Dagskostnad som HUD-staplar: varje dag är en stapel av små segment. Lägsta/högsta dag får färg och belopp.
// Sista stapeln är pågående dag och pulserar svagt. Ingen hover (kiosken saknar mus).
const DB_W = 360, DB_H = 96, DB_TOP = 16;
// Tar bort dagar utan data i början, så att grafen fyller bredden och hamnar mitt i panelen.
function trimLeadingEmpty(series) {
  const first = series.findIndex((d) => d.kr !== null);
  return first < 0 ? [] : series.slice(first);
}

function DayBars({ series, color }) {
  const ex = markExtremes(series.map((d) => d.kr));
  const n = series.length;
  if (!n) return null;
  const max = Math.max(...series.map((d) => d.kr ?? 0), 0.01);
  const step = DB_W / n;
  const w = step * 0.68;
  const label = (i, c, txt) => {
    const x = (i + 0.5) * step;
    const anchor = i < n * 0.2 ? "start" : i > n * 0.8 ? "end" : "middle";
    const tx = anchor === "start" ? i * step : anchor === "end" ? (i + 1) * step : x;
    return <text key={txt} x={tx} y={10} textAnchor={anchor} className="cost-extreme" fill={c}>{txt}</text>;
  };
  return (
    <svg className="day-bars" viewBox={`0 0 ${DB_W} ${DB_H + DB_TOP}`} role="img" aria-label="Kostnad per dag, 30 dagar">
      <g transform={`translate(0 ${DB_TOP})`}>
        {series.map((d, i) => {
          const isLast = i === n - 1;
          const c = ex && i === ex.minIdx ? MIN_COLOR : ex && i === ex.maxIdx ? MAX_COLOR : color;
          const dim = !ex || i === ex.minIdx || i === ex.maxIdx || isLast ? 1 : 0.55;
          return (
            <path key={d.key} d={stackPath(i * step + (step - w) / 2, w, DB_H, 12, d.kr === null ? null : d.kr / max)}
              fill={c} fillOpacity={dim} className={isLast ? "fx day-now" : undefined} />
          );
        })}
        <line x1="0" x2={DB_W} y1={DB_H + 0.5} y2={DB_H + 0.5} className="day-base" />
      </g>
      {ex && label(ex.minIdx, MIN_COLOR, `min ${series[ex.minIdx].kr.toFixed(2).replace(".", ",")}`)}
      {ex && label(ex.maxIdx, MAX_COLOR, `max ${series[ex.maxIdx].kr.toFixed(2).replace(".", ",")}`)}
    </svg>
  );
}

// Kostnad för bil eller hus (hus = totalt minus bil). kind: "bil" | "hus".
function CostPanel({ kind, cost, compact = false }) {
  const color = kind === "bil" ? "var(--accent)" : "var(--ok)";
  const pick = (pt) => pt?.[kind] ?? null;
  const toSeries = (arr, label) => (arr ?? []).map((pt) => ({
    key: pt.key, label: label(pt.key), kr: pick(pt)?.kr ?? null, kwh: pick(pt)?.kwh ?? 0,
  }));
  const dayLabel = (k) => `${Number(k.slice(8))}/${Number(k.slice(5, 7))}`;
  const monthLabel = (k) => new Date(`${k}-01T12:00:00`).toLocaleDateString("sv-SE", { month: "long", year: "numeric" });
  const title = kind === "bil" ? "Elbil" : "Hus (utan bil)";
  if (!cost) return <div className="card cost-panel"><span className="meta">Laddar kostnad…</span></div>;
  const incomplete = cost.today.incomplete || (!compact && cost.month.incomplete);
  if (compact) {
    return (
      <div className="card cost-panel cost-compact" style={{ "--accent": color }}>
        <span className="meta">Kostnad {title}{incomplete && " (spotpris saknas för vissa kvartar)"}</span>
        <div className="cost-today"><span className="meta">Idag</span><div className="elpris-now">{kr(pick(cost.today)?.kr ?? null)}</div></div>
        <DayBars series={trimLeadingEmpty(toSeries(cost.days, dayLabel))} color={color} />
        <span className="meta cost-foot">Per dag, senaste 30 dagarna</span>
      </div>
    );
  }
  return (
    <div className="card cost-panel" style={{ "--accent": color }}>
      <span className="meta">Kostnad {title}{incomplete && " (spotpris saknas för vissa kvartar)"}</span>
      <div className="cost-nums">
        <div><span className="meta">Idag</span><div className="elpris-now">{kr(pick(cost.today)?.kr ?? null)}</div></div>
        {!compact && <div><span className="meta">Månaden</span><div className="elpris-now">{kr(pick(cost.month)?.kr ?? null)}</div></div>}
      </div>
      <div className="cost-charts">
        <CostBars title="Per dag (30 d)" series={toSeries(cost.days, dayLabel)} color={color} />
        {!compact && <CostBars title="Per månad" series={toSeries(cost.months, monthLabel)} color={color} />}
        {!compact && <CostBars title="Per år" series={toSeries(cost.years, (k) => k)} color={color} />}
      </div>
    </div>
  );
}

// Total kostnad (bil + hus): idag, månaden, snitt per dag och prognos. Staplarna är snitt kr/dag per månad,
// den pågående månaden är markerad och dess snitt går som streckad linje över de tidigare.
const AV_W = 300, AV_H = 84, AV_TOP = 14;
function AvgBars({ months, color }) {
  const vals = months.map((m) => m.avg);
  if (!vals.some((v) => v !== null)) return null;
  const max = Math.max(...vals.map((v) => v ?? 0), 0.01);
  const step = AV_W / months.length;
  const w = step * 0.56;
  const cur = months.find((m) => m.current);
  const y = (v) => AV_TOP + AV_H - (v / max) * AV_H;
  return (
    <svg className="avg-bars" viewBox={`0 0 ${AV_W} ${AV_H + AV_TOP + 14}`} role="img" aria-label="Snitt kostnad per dag, per månad">
      {months.map((m, i) => {
        const x = i * step + (step - w) / 2;
        const label = new Date(`${m.key}-01T12:00:00`).toLocaleDateString("sv-SE", { month: "short" }).replace(".", "");
        return (
          <g key={m.key}>
            {m.avg !== null && <rect x={x} y={y(m.avg)} width={w} height={(m.avg / max) * AV_H} rx="2" fill={color} fillOpacity={m.current ? 1 : 0.5} className={m.current ? "fx day-now" : undefined} />}
            {m.avg !== null && <text x={x + w / 2} y={y(m.avg) - 3} textAnchor="middle" className="cost-extreme" fill={m.current ? color : "var(--muted)"}>{m.avg.toFixed(1).replace(".", ",")}</text>}
            <text x={x + w / 2} y={AV_TOP + AV_H + 11} textAnchor="middle" className="avg-month">{label}</text>
          </g>
        );
      })}
      {cur?.avg !== null && cur?.avg !== undefined && <line x1="0" x2={AV_W} y1={y(cur.avg)} y2={y(cur.avg)} className="avg-line" stroke={color} />}
      <line x1="0" x2={AV_W} y1={AV_TOP + AV_H + 0.5} y2={AV_TOP + AV_H + 0.5} className="day-base" />
    </svg>
  );
}

// Kostnaden per dag som staplar med ett segment per kostnadsdel (energi, påslag, nät, skatt, fasta avgifter).
function DayPartsBars({ dayParts, metas, height = 130 }) {
  const first = dayParts.findIndex((d) => d.parts);
  const data = (first < 0 ? [] : dayParts.slice(first)).map((d) => ({
    key: d.key, label: `${Number(d.key.slice(8))}/${Number(d.key.slice(5, 7))}`, total: d.total, ...(d.parts ?? {}),
  }));
  if (!data.length) return <span className="meta">Ingen data</span>;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
        <XAxis dataKey="label" hide />
        <YAxis hide domain={[0, "auto"]} />
        <Tooltip
          cursor={{ fill: "rgba(34, 211, 238, .08)" }}
          content={({ active, payload }) => {
            const d = active && payload?.[0]?.payload;
            if (!d) return null;
            return (
              <div className="custom-tooltip">
                <p>{d.label} · totalt {kr(d.total)}</p>
                {metas.map((m) => <p key={m.key} style={{ color: m.color }}>{m.label}: {kr(d[m.key])}</p>)}
              </div>
            );
          }}
        />
        {metas.map((m) => <Bar key={m.key} dataKey={m.key} stackId="kostnad" fill={m.color} isAnimationActive={false} />)}
      </BarChart>
    </ResponsiveContainer>
  );
}

// Månadens kostnad som en stapel med segment per kostnadsdel, och en teckenförklaring med belopp och andel.
function PartsBar({ parts, metas }) {
  const total = metas.reduce((sum, m) => sum + (parts?.[m.key] ?? 0), 0);
  if (!parts || total <= 0) return <span className="meta">Ingen data</span>;
  return (
    <>
      <div className="split-bar" role="img" aria-label="Månadens kostnad per del">
        {metas.map((m) => parts[m.key] > 0 && <i key={m.key} style={{ width: `${(parts[m.key] / total) * 100}%`, background: m.color }} />)}
      </div>
      <ul className="parts-legend">
        {metas.map((m) => (
          <li key={m.key}><i style={{ background: m.color }} />{m.label}<b>{kr(parts[m.key])}</b><span>{Math.round((parts[m.key] / total) * 100)} %</span></li>
        ))}
      </ul>
    </>
  );
}

// Valda grupper (elhandel/elnät) sparas i webbläsaren, så att kiosken behåller valet efter en omladdning.
const COST_GROUPS_KEY = "costGroups";
function useCostGroups() {
  const [groups, setGroups] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(COST_GROUPS_KEY));
      const valid = Array.isArray(saved) ? ALL_GROUPS.filter((g) => saved.includes(g)) : [];
      return valid.length ? valid : ALL_GROUPS;
    } catch { return ALL_GROUPS; }
  });
  const toggle = useCallback((key) => setGroups((prev) => {
    const next = toggleGroup(prev, key);
    try { localStorage.setItem(COST_GROUPS_KEY, JSON.stringify(next)); } catch { /* privat läge: valet gäller bara tills sidan laddas om */ }
    return next;
  }), []);
  return [groups, toggle];
}

// Två knappar som slår av/på elhandel respektive elnät. Minst en är alltid på.
function CostGroupToggle({ groups, onToggle }) {
  return (
    <div className="cost-toggle" role="group" aria-label="Visa kostnad för">
      {GROUPS.map((g) => (
        <button key={g.key} type="button" aria-pressed={groups.includes(g.key)} onClick={() => onToggle(g.key)}>{g.label}</button>
      ))}
    </div>
  );
}

function TotalCostPanel({ cost, compact = false }) {
  const [groups, toggle] = useCostGroups();
  if (!cost) return <div className="card cost-panel"><span className="meta">Laddar kostnad…</span></div>;
  const t = totalCost(cost, 6, groups);
  const metas = selectedParts(groups);
  const color = "#e879f9";
  const pct = t.bilShare === null ? null : Math.round(t.bilShare * 100);
  const what = groups.length === ALL_GROUPS.length ? "inkl. moms, nät och skatt" : `bara ${GROUPS.filter((g) => groups.includes(g.key)).map((g) => g.label.toLowerCase()).join("")}, inkl. moms`;
  const title = <span className="meta">Kostnad totalt, bil + hus, {what}{t.incomplete && " (spotpris saknas för vissa kvartar)"}</span>;
  if (compact) {
    const short = groups.length === ALL_GROUPS.length ? "" : ` · bara ${GROUPS.filter((g) => groups.includes(g.key)).map((g) => g.label.toLowerCase()).join("")}`;
    return (
      <div className="card cost-panel cost-total cost-total-compact" style={{ "--accent": color }}>
        <span className="meta">Kostnad bil + hus{short}{t.incomplete && " (spotpris saknas)"}</span>
        <CostGroupToggle groups={groups} onToggle={toggle} />
        <div className="cost-nums">
          <div><span className="meta">Idag</span><div className="elpris-now">{kr(t.today)}</div></div>
          <div><span className="meta">Månaden</span><div className="elpris-now">{kr(t.month)}</div></div>
          <div><span className="meta">Snitt/dag</span><div className="elpris-now">{kr(t.avgPerDay)}</div></div>
        </div>
        <div className="cost-total-chart"><DayPartsBars dayParts={t.dayParts} metas={metas} height="100%" /></div>
        <div className="parts-dots">{metas.map((m) => <span key={m.key}><i style={{ background: m.color }} />{m.label}</span>)}</div>
      </div>
    );
  }
  return (
    <div className="card cost-panel cost-total" style={{ "--accent": color }}>
      {title}
      <CostGroupToggle groups={groups} onToggle={toggle} />
      <div className="cost-nums">
        <div><span className="meta">Idag</span><div className="elpris-now">{kr(t.today)}</div></div>
        <div><span className="meta">Månaden</span><div className="elpris-now">{kr(t.month)}</div></div>
        <div><span className="meta">Snitt per dag</span><div className="elpris-now">{kr(t.avgPerDay)}</div></div>
        <div><span className="meta">Prognos månaden</span><div className="elpris-now">{kr(t.forecast)}</div></div>
      </div>
      <div className="cost-charts">
        <div className="cost-bars">
          <h4 className="modal-h">Snitt kr/dag per månad</h4>
          <AvgBars months={t.months} color={color} />
        </div>
        <div className="cost-bars">
          <h4 className="modal-h">Per dag (30 d), per kostnadsdel</h4>
          <DayPartsBars dayParts={t.dayParts} metas={metas} />
        </div>
        <div className="cost-bars">
          <h4 className="modal-h">Månaden per kostnadsdel</h4>
          <PartsBar parts={t.monthParts} metas={metas} />
          {pct !== null && <span className="meta">Bil {pct} % · Hus {100 - pct} % av valda kostnader i månaden</span>}
        </div>
      </div>
    </div>
  );
}

function CostRow({ only, compact = false }) {
  const [cost, setCost] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => fetch(`${API_BASE}/api/cost`).then((r) => r.json()).then((d) => alive && setCost(d)).catch(() => {});
    load();
    const id = setInterval(load, 60000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  if (only === "total") return <TotalCostPanel cost={cost} compact={compact} />;
  if (only) return <CostPanel kind={only} cost={cost} compact={compact} />;
  return (
    <div className="elpris-row">
      <TotalCostPanel cost={cost} />
      <CostPanel kind="bil" cost={cost} />
      <CostPanel kind="hus" cost={cost} />
    </div>
  );
}

function ConsumptionPanel({ electricity }) {
  const [data, setData] = useState(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    let alive = true;
    const load = () => fetch(`${API_BASE}/api/consumption`).then((r) => r.json()).then((d) => alive && setData(d)).catch(() => {});
    load();
    const id = setInterval(() => { setNow(Date.now()); load(); }, 60000);
    return () => { alive = false; clearInterval(id); };
  }, []);
  if (!data) return <div className="card ev-panel"><span className="meta">Ingen förbrukningsdata än</span></div>;
  if (!data.available) return <div className="card ev-panel"><span className="meta">Ingen elmätare ansluten än</span></div>;

  const withData = data.quarters.filter((q) => q.kw !== null);
  const currentQ = data.quarters.find((q) => q.ts <= now && now < q.ts + QUARTER_MS);
  const kwh = withData.reduce((sum, q) => sum + q.kw * 0.25, 0);
  const peak = withData.reduce((best, q) => (!best || q.kw > best.kw ? q : best), null);
  // Kostnad hittills: kWh per kvart gånger spotpriset för samma kvart (öre/kWh -> kr).
  const priceOf = new Map((electricity?.prices ?? []).map((p) => [p.ts, p.ore]));
  const costKr = withData.reduce((sum, q) => (priceOf.has(q.ts) ? sum + (q.kw * 0.25 * priceOf.get(q.ts)) / 100 : sum), 0);
  const hasCost = withData.some((q) => priceOf.has(q.ts));
  const top = [...withData].sort((a, b) => b.kw - a.kw).slice(0, 4).sort((a, b) => a.ts - b.ts);
  const kw = (v) => `${v.toFixed(2).replace(".", ",")} kW`;

  return (
    <div className="card elpris-panel">
      <div className="card-top">
        <div>
          <span className="meta">Husets förbrukning nu{data.demo && <em className="demo-tag">Testdata</em>}</span>
          <div className="elpris-now">{currentQ?.kw != null ? kw(currentQ.kw) : "–"}</div>
        </div>
      </div>
      <div className="elpris-body">
        <ConsumptionClock quarters={data.quarters} now={now} />
        <div className="elpris-side">
          <div className="elpris-stats">
            <span>Idag <b>{kwh.toFixed(1).replace(".", ",")} kWh</b></span>
            {hasCost && <span>Kostnad <b>{costKr.toFixed(2).replace(".", ",")} kr</b></span>}
            {peak && <span>Topp <b>{kw(peak.kw)} kl. {quarterLabel(peak.ts)}</b></span>}
          </div>
          {top.length > 0 && (
            <div>
              <h4 className="modal-h">Högsta kvartarna idag</h4>
              <ul className="elpris-list hot">
                {top.map((q) => (
                  <li key={q.ts}><span>{quarterLabel(q.ts)}</span><b>{kw(q.kw)}</b></li>
                ))}
              </ul>
            </div>
          )}
          <div className="clk-legend">
            <span><i style={{ background: "var(--accent)" }} />Normalt</span>
            <span><i style={{ background: "var(--warn)" }} />Högt</span>
            <span><i style={{ background: "var(--clk-past)" }} />Ingen data</span>
          </div>
          {data.demo && <span className="meta">Testdata tills en elmätare (sensor {data.sensor}) rapporterar. Kostnaden är beräknad på rent spotpris.</span>}
        </div>
      </div>
    </div>
  );
}

function TuyaPanel({ tuya, control }) {
  const [selected, setSelected] = useState(null);
  const closeDetails = useCallback(() => setSelected(null), []);
  const open = (id) => ({
    onClick: () => setSelected(id),
    onKeyDown: (e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setSelected(id)),
    role: "button",
    tabIndex: 0,
  });
  if (!tuya) return <div className="card ev-panel"><span className="meta">Ingen brytardata än</span></div>;
  const climate = tuya.devices.filter((d) => d.kind === "climate");
  const others = tuya.devices.filter((d) => !climate.includes(d));
  return (
    <>
      {selected && <DeviceDetails id={selected} onClose={closeDetails} />}
      {climate.length > 0 && (
        <div className="grid">
          {climate.map((d) => (
            <div key={d.id} className="card clickable" {...open(d.id)}>
              <div className="card-top">
                <span className="label" title={d.name}>{d.name}</span>
              </div>
              <div className="value-row">
                <span className="value">{d.online && d.temperature_c !== null ? d.temperature_c.toFixed(1) : "–"}</span>
                <span className="unit">°C</span>
              </div>
              <div className="meta">
                {d.online ? `Fukt ${d.humidity ?? "–"} % · Batteri ${d.battery !== null ? `${d.battery} %` : BATTERY_STATE[d.battery_state] ?? "–"}` : "Ingen kontakt"}
              </div>
              <div className="meta">{d.online ? `Uppdaterad ${formatTime(tuya.ts)}` : "offline"}</div>
            </div>
          ))}
        </div>
      )}
      {others.length > 0 && (
        <div className="grid mini-grid">
          {others.map((d) => {
            const tone = !d.online ? "error" : d.on ? "charging" : "idle";
            const state = !d.online ? "Offline" : d.on === null ? "Online" : d.on ? "På" : "Av";
            const power = d.power_w !== null ? `${d.power_w.toFixed(d.power_w < 100 ? 1 : 0)} W` : null;
            const chips = [];
            if (d.voltage_v !== null) chips.push(`${d.voltage_v.toFixed(0)} V`);
            if (d.current_a !== null) chips.push(`${d.current_a.toFixed(2)} A`);
            if (d.energy_kwh !== null) chips.push(`${d.energy_kwh.toFixed(2)} kWh`);
            if (control?.enabled && control.deviceId === d.id) {
              const price = control.price === null ? "okänt pris" : `${control.price.toFixed(1).replace(".", ",")} öre`;
              chips.push(control.limitOre == null ? `Prisstyrd: på under dygnsmedel (nu ${price})` : `Prisstyrd: på under dygnsmedel ${control.limitOre.toFixed(1).replace(".", ",")} öre (nu ${price})`);
            }
            return (
              <div key={d.id} className={`card mini ev-panel clickable ${tone}`} {...open(d.id)}>
                <span className="mini-name" title={d.name.trim()}>{d.name.trim()}</span>
                <div className="mini-status">
                  <span className="ev-dot" />
                  <span className="ev-status">{state}</span>
                  {power && <span className="mini-power">{power}</span>}
                </div>
                {chips.length > 0 && <span className="meta mini-chips">{chips.join(" · ")}</span>}
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}

function SensorCard({ item }) {
  if (!item) return null;
  return (
    <div className="card">
      <div className="card-top">
        <span className="label" title={SENSOR_LABELS[item.sensor] ?? item.sensor}>{SENSOR_LABELS[item.sensor] ?? item.sensor}</span>
      </div>
      <div className="value-row">
        <span className="value">{Number(item.value).toFixed(1)}</span>
        <span className="unit">{item.unit}</span>
      </div>
      <div className="meta">Uppdaterad {formatTime(item.ts)}</div>
    </div>
  );
}

const CLOCK_FMT = new Intl.DateTimeFormat("sv-SE", { timeZone: PRICE_TZ, hour: "2-digit", minute: "2-digit" });
const CLOCK_SEC_FMT = new Intl.DateTimeFormat("sv-SE", { timeZone: PRICE_TZ, hour: "2-digit", minute: "2-digit", second: "2-digit" });
const CLOCK_DATE_FMT = new Intl.DateTimeFormat("sv-SE", { timeZone: PRICE_TZ, weekday: "long", day: "numeric", month: "long" });

function HeaderClock({ seconds = true }) {
  const [t, setT] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setT(new Date()), seconds ? 1000 : 15000);
    return () => clearInterval(id);
  }, []);
  const time = (seconds ? CLOCK_SEC_FMT : CLOCK_FMT).format(t);
  const date = CLOCK_DATE_FMT.format(t);
  return <div className="header-clock"><b>{time}</b><span>{date}</span></div>;
}

// Mätare: 40 streck i en 240-gradersbåge, tända upp till frac. Ringen runt snurrar när bilen laddar.
const GAUGE_N = 40;
const GAUGE_TICKS = arcTicks(GAUGE_N, -120, 120, 72, 90, 100, 100);
function ArcGauge({ frac, active, tone, children }) {
  const lit = litCount(frac, GAUGE_N);
  return (
    <svg className={`arc-gauge ${tone}`} viewBox="0 0 200 200" aria-hidden="true">
      <circle cx="100" cy="100" r="97" className={`gauge-ring${active ? " fx gauge-spin" : ""}`} />
      {GAUGE_TICKS.map((t, i) => (
        <line key={i} x1={t.x1} y1={t.y1} x2={t.x2} y2={t.y2} className={i < lit ? "g-on" : "g-off"} />
      ))}
      {children}
    </svg>
  );
}

// Köksvyns laddpanel: mätare för effekten, status, session, kabel och (härledd) orsak till att effekten är som den är.
function KitchenEvPanel({ ev }) {
  if (!ev) return <div className="card kitchen-ev"><span className="meta">Ingen laddboxdata än</span></div>;
  const state = CHARGING_STATES[ev.charging_state] ?? `Kod ${ev.charging_state}`;
  const tone = ev.charging_state === 2 ? "charging" : ev.charging_state === 4 ? "error" : "idle";
  const reason = evLimitReason(ev);
  const maxKw = gaugeMaxKw(ev);
  const kw = Number(ev.power_kw);
  return (
    <div className={`card kitchen-ev ev-panel ${tone}`}>
      <span className="meta">Elbil laddning</span>
      <div className="kev-body">
        <div className="kev-gauge">
          <ArcGauge frac={fraction(kw, 0, maxKw)} active={tone === "charging"} tone={tone}>
            <text x="100" y="106" textAnchor="middle" className="g-val">{kw.toFixed(1).replace(".", ",")}</text>
            <text x="100" y="128" textAnchor="middle" className="g-unit">kW av {maxKw.toFixed(1).replace(".", ",")}</text>
          </ArcGauge>
        </div>
        <div className="kev-side">
          <div className="ev-state kev-state">
            <span className="ev-dot" />
            <span className="ev-status">{state}</span>
          </div>
          <div className="kev-field"><span className="meta">Session</span><b>{Number(ev.energy_kwh).toFixed(1).replace(".", ",")}<small> kWh</small></b></div>
          <div className="kev-field"><span className="meta">Kabel</span><b>{yesNo(ev.is_lock, "Låst", "Olåst")}</b></div>
        </div>
      </div>
      <div className={`kev-reason${reason ? "" : " none"}`} title="Härledd ur laddboxens gränser och uppmätt ström">
        {reason ? <><i aria-hidden="true">!</i>{reason.text}</> : "\u00a0"}
      </div>
    </div>
  );
}

const KITCHEN_TEMPS = [
  ["panntemp", "Panna"],
  ["rok_temp", "Rök"],
  ["utetemperatur", "Ute"],
];
const TEMP_SEGS = 24;
const TREND_REFRESH_MS = 30000;
const TREND_ARROWS = { up: "▲", down: "▼", flat: "–" };

// Trend per givare (upp/ner/stilla/null) ur de senaste minuternas historik. Se trend.js för metoden.
// Hysterestillståndet (föregående trend) hålls i en ref så att färgen inte flackar mellan beräkningarna.
// Samma historik för röken avgör också om pannan har stannat (stopped), se boilerStop.js.
function useTrends(sensors) {
  const [trends, setTrends] = useState({});
  const [stopped, setStopped] = useState(false);
  const prev = useRef({});
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const now = Date.now();
      const next = {};
      await Promise.all(sensors.map(async (sensor) => {
        const cfg = TREND_CFG[sensor];
        try {
          const res = await fetch(`${API_BASE}/api/history?sensor=${encodeURIComponent(sensor)}&from=${now - cfg.baseFromMs - 60000}&to=${now}&resolution=raw`);
          const rows = ((await res.json()).raw ?? []).map((r) => ({ ts: r.ts, value: Number(r.value) }));
          next[sensor] = trendOf(rows, now, cfg, prev.current[sensor] ?? null);
          if (sensor === "rok_temp" && alive) setStopped(boilerStopped(rows, now, next[sensor]));
        } catch {
          next[sensor] = prev.current[sensor] ?? null; // nätfel: behåll senast kända trend (och pannstopp)
        }
      }));
      if (!alive) return;
      prev.current = next;
      setTrends(next);
    };
    load();
    const id = setInterval(load, TREND_REFRESH_MS);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return { trends, stopped };
}

// Sotindikatorn räknas på servern en eller två gånger per dygn; klienten hämtar den vid start och sedan varje timme.
const SOOT_REFRESH_MS = 60 * 60 * 1000;
function useSoot() {
  const [soot, setSoot] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`${API_BASE}/api/soot`);
        if (res.ok && alive) setSoot(await res.json());
      } catch { /* behåll senast kända */ }
    };
    load();
    const id = setInterval(load, SOOT_REFRESH_MS);
    return () => { alive = false; clearInterval(id); };
  }, []);
  return soot;
}

const TEMP_SENSORS = KITCHEN_TEMPS.map(([sensor]) => sensor);

function TempPanel({ latest }) {
  const { trends, stopped } = useTrends(TEMP_SENSORS);
  const sv = sootView(useSoot());
  return (
    <div className="card kitchen-temps">
      <span className="meta">Temperaturer</span>
      {KITCHEN_TEMPS.map(([sensor, name]) => {
        const item = latest?.[sensor];
        const raw = item ? Number(item.value) : NaN;
        const has = Number.isFinite(raw);
        const sc = TEMP_SCALES[sensor];
        const lit = has ? litCount(fraction(raw, sc.min, sc.max), TEMP_SEGS) : 0;
        const trend = has ? trends[sensor] ?? null : null;
        const alarm = has && sensor === "rok_temp" && stopped;
        return (
          <div key={sensor} className={`temp-row trend-${has ? trend ?? "flat" : "off"}${alarm ? " temp-stopped" : ""}`}>
            {alarm && <span className="fx temp-alarm" aria-hidden="true" />}
            <div className="temp-top">
              <span className="temp-name">{name}{alarm && <b role="alert"> · Pannan står?</b>}</span>
              <span className="temp-val">
                {trend && <i className="temp-arrow" aria-label={trend === "up" ? "stiger" : trend === "down" ? "sjunker" : "stilla"}>{TREND_ARROWS[trend]}</i>}
                {has ? raw.toFixed(1).replace(".", ",") : "–"}<small> °C</small>
              </span>
            </div>
            <div className="temp-bar" aria-hidden="true">
              {Array.from({ length: TEMP_SEGS }, (_, i) => <i key={i} className={i < lit ? "on" : undefined} />)}
              {has && !alarm && <span className="fx temp-sweep" />}
            </div>
          </div>
        );
      })}
      <div className={`temp-row soot-row soot-${sv.tone}`} title="Hur många °C varmare röken är än när pannan var ren. Sota vid ungefär +10.">
        <div className="temp-top">
          <span className="temp-name">Sot</span>
          <span className="soot-label">{sv.label}</span>
          <span className="soot-val">{sv.value ?? "–"}{sv.value !== null && <small> °C</small>}</span>
        </div>
        <div className="soot-bar" aria-hidden="true">
          {Array.from({ length: SOOT_SEGS }, (_, i) => <i key={i} className={i < sv.lit ? `on z-${sv.zones[i]}` : undefined} />)}
        </div>
      </div>
    </div>
  );
}

const EVENT_LABELS = {
  boot: "Omstart",
  "net-outage": "Nätavbrott",
  "browser-restart": "Webbläsaren omstartad",
  "wifi-reset": "Wi-Fi återställt",
  "net-reboot": "Omstart efter nätavbrott",
};
const DEVICE_LABELS = { kiosk: "Kiosk-Pi" };

function formatDuration(seconds) {
  if (seconds < 90) return `${seconds} s`;
  const min = Math.round(seconds / 60);
  return min < 90 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

function eventDetail(e) {
  const parts = [];
  if (e.kind === "boot" && e.prevEndTs) {
    parts.push(`förra loggraden ${new Date(e.prevEndTs).toLocaleTimeString("sv-SE", { hour: "2-digit", minute: "2-digit" })}, ${formatDuration(Math.max(0, Math.round((e.ts - e.prevEndTs) / 1000)))} före`);
  }
  if (e.durationS != null) parts.push(`varade ${formatDuration(e.durationS)}`);
  if (e.wifiErrors) parts.push(`${e.wifiErrors} Wi-Fi-fel i slutet av loggen`);
  if (e.note) parts.push(e.note);
  return parts.join(" · ");
}

// Omstarter och nätavbrott som kiosk-Pi:n rapporterar (scripts/kiosk/). Grönt när inget hänt det senaste dygnet.
function RestartLog() {
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => fetch(`${API_BASE}/api/device-events`).then((r) => r.json()).then((d) => alive && setData(d)).catch(() => {});
    load();
    const timer = setInterval(load, 5 * 60 * 1000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  if (!data) return null;
  const { events, summary } = data;
  const tone = summary.boots24h > 0 ? "warn" : "ok";
  const when = (ts) => new Date(ts).toLocaleString("sv-SE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <section className="section">
      <h2>Kiosk-Pi: omstarter</h2>
      <div className={`card restart-log ${tone}`}>
        <div className="restart-summary">
          <b>{summary.boots24h}</b> <span>senaste dygnet</span>
          <b>{summary.boots7d}</b> <span>senaste 7 dygnen</span>
          <span className="meta">{summary.lastBootTs ? `senaste omstart ${when(summary.lastBootTs)}` : "ingen omstart registrerad"}</span>
        </div>
        {events.length > 0 && (
          <ul className="restart-list">
            {events.slice(0, 10).map((e) => (
              <li key={`${e.device}-${e.kind}-${e.ts}`} className={e.kind === "boot" ? "boot" : ""}>
                <time>{when(e.ts)}</time>
                <span>{DEVICE_LABELS[e.device] ?? e.device}: {EVENT_LABELS[e.kind] ?? e.kind}</span>
                <small>{eventDetail(e)}</small>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

// Köksskärmen (?view=kitchen, 1280x800 utan scroll): spotpris, husets förbrukning, och en rad med husets dagskostnad, laddning och temperaturer.
const POINTER_IDLE_MS = 7000;

// true tills musen rörs, och igen efter POINTER_IDLE_MS utan rörelse.
function usePointerIdle() {
  const [idle, setIdle] = useState(true);
  useEffect(() => {
    let id;
    const wake = () => {
      setIdle(false);
      clearTimeout(id);
      id = setTimeout(() => setIdle(true), POINTER_IDLE_MS);
    };
    window.addEventListener("pointermove", wake);
    window.addEventListener("pointerdown", wake);
    return () => {
      clearTimeout(id);
      window.removeEventListener("pointermove", wake);
      window.removeEventListener("pointerdown", wake);
    };
  }, []);
  return idle;
}

// Ram runt en panel i köksvyn: ett tryck förstorar den till hela skärmen. Samma panel skalas upp (inget monteras om),
// så val och hämtad data följer med. Stängs med raden överst, Escape eller efter MAX_IDLE_MS utan tryck.
// Knappar i panelen gör sitt vanliga jobb och förstorar inte; en dragning på klockan gör det inte heller.
function MaxPanel({ id, name, openId, setOpenId, children }) {
  const slotRef = useRef(null);
  const downRef = useRef(null);
  const [fit, setFit] = useState(null);
  const open = openId === id;

  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpenId(null);
    let timer = setTimeout(close, MAX_IDLE_MS);
    const touched = (e) => {
      if (e.type === "pointermove" && e.buttons === 0) return; // en mus som bara ligger där räknas inte
      clearTimeout(timer);
      timer = setTimeout(close, MAX_IDLE_MS);
    };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    window.addEventListener("pointerdown", touched);
    window.addEventListener("pointermove", touched);
    window.addEventListener("pointerup", touched);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close); // måtten gäller inte längre
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", touched);
      window.removeEventListener("pointermove", touched);
      window.removeEventListener("pointerup", touched);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
    };
  }, [open, setOpenId]);

  const onDown = (e) => { downRef.current = { x: e.clientX, y: e.clientY }; };
  const onClick = (e) => {
    if (open || e.target.closest("button")) return;
    if (downRef.current && !isTap(downRef.current, { x: e.clientX, y: e.clientY })) return;
    const { width, height } = slotRef.current.getBoundingClientRect();
    setFit(fitPanel(width, height, window.innerWidth, window.innerHeight - MAX_BAR_PX));
    setOpenId(id);
  };
  const style = open && fit
    ? { top: MAX_BAR_PX, width: fit.width, height: fit.height, transform: `scale(${fit.scale})` }
    : undefined;
  return (
    <div ref={slotRef} className={`max-slot${open ? " open" : ""}`} onPointerDownCapture={onDown} onClick={onClick}>
      {open && (
        <button type="button" className="max-close" style={{ height: MAX_BAR_PX }} aria-label={`Stäng ${name}`} onClick={() => setOpenId(null)}>
          <span>{name}</span><b>Stäng ✕</b>
        </button>
      )}
      <div className="max-body" style={style}>
        <TapOpensContext.Provider value={!open}>{children}</TapOpensContext.Provider>
      </div>
    </div>
  );
}

function KitchenView({ electricity, connected, ev, latest }) {
  const pointerIdle = usePointerIdle();
  const [openId, setOpenId] = useState(null);
  const max = { openId, setOpenId };
  // Ingen tangentbord eller mus i köket: ladda om sidan själv när anslutningen varit nere en stund eller nätet kommer tillbaka.
  useEffect(() => {
    if (connected) return undefined;
    const id = setTimeout(() => window.location.reload(), 60000);
    return () => clearTimeout(id);
  }, [connected]);
  useEffect(() => {
    const reload = () => window.location.reload();
    window.addEventListener("online", reload);
    return () => window.removeEventListener("online", reload);
  }, []);
  return (
    <div className={`kitchen${pointerIdle ? " pointer-idle" : ""}${openId ? " has-open" : ""}`}>
      <header className="kitchen-head">
        <h1 className="kitchen-title" onClick={() => window.location.reload()}>Hem</h1>
        <HeaderClock seconds={false} />
        <span className={`kitchen-dot ${connected ? "up" : "down"}`} title={connected ? "Ansluten" : "Frånkopplad"} />
      </header>
      <div className="kitchen-main">
        <MaxPanel id="elpris" name="Elpris" {...max}><ElectricityPanel electricity={electricity} /></MaxPanel>
        <MaxPanel id="forbrukning" name="Förbrukning" {...max}><ConsumptionPanel electricity={electricity} /></MaxPanel>
      </div>
      <div className="kitchen-bottom">
        <MaxPanel id="kostnad" name="Kostnad" {...max}><CostRow only="total" compact /></MaxPanel>
        <MaxPanel id="laddning" name="Laddning" {...max}><KitchenEvPanel ev={ev} /></MaxPanel>
        <MaxPanel id="temperaturer" name="Temperaturer" {...max}><TempPanel latest={latest} /></MaxPanel>
      </div>
    </div>
  );
}

export default function App() {
  const [latest, setLatest] = useState({});
  const [ev, setEv] = useState(null);
  const [vacuum, setVacuum] = useState(null);
  const [tuya, setTuya] = useState(null);
  const [electricity, setElectricity] = useState(null);
  const [control, setControl] = useState(null);
  const [connected, setConnected] = useState(false);
  const [historySensor, setHistorySensor] = useState("utetemperatur");
  const [range, setRange] = useState("24h");
  const [timeOffsetMs, setTimeOffsetMs] = useState(0);
  const [historyData, setHistoryData] = useState({ raw: [], aggregated: [] });
  const [chartType, setChartType] = useState("line");
  const [zoomDomain, setZoomDomain] = useState(null);
  const rawChartRef = useRef(null);
  const aggChartRef = useRef(null);
  const panRef = useRef({ active: false, startX: 0, startOffset: 0, startDomain: null });

  useEffect(() => {
    const socket = io(SOCKET_URL, { transports: ["websocket"] });
    socket.on("connect", () => setConnected(true));
    socket.on("disconnect", () => setConnected(false));
    socket.on("init", (rows) => {
      const map = {};
      for (const row of rows) map[row.sensor] = row;
      setLatest(map);
    });
    socket.on("ev", setEv);
    socket.on("vacuum", setVacuum);
    socket.on("tuya", setTuya);
    socket.on("electricity", setElectricity);
    socket.on("control", setControl);
    socket.on("update", (row) => {
      setLatest((prev) => ({ ...prev, [row.sensor]: row }));
    });
    return () => socket.close();
  }, []);

  useEffect(() => {
    const now = Date.now() - timeOffsetMs;
    const timeRange = TIME_RANGES[range];
    const from = timeRange.ms ? now - timeRange.ms : 0;
    const useSum = historySensor === "regn" ? "sum" : "avg";
    
    fetch(`${API_BASE}/api/history?sensor=${encodeURIComponent(historySensor)}&from=${from}&to=${now}&resolution=${timeRange.resolution}&aggregation=${useSum}`)
      .then((r) => r.json())
      .then(setHistoryData)
      .catch(() => setHistoryData({ raw: [], aggregated: [] }));
    
    setZoomDomain(null);
  }, [historySensor, range, timeOffsetMs]);

  useEffect(() => {
    setTimeOffsetMs(0);
  }, [historySensor, range]);

  // Handle mouse wheel zoom
  const handleWheel = (e, dataArray) => {
    if (!dataArray || dataArray.length < 2) return;
    e.preventDefault();

    const currentDomain = zoomDomain || [0, dataArray.length - 1];
    const zoomFactor = e.deltaY > 0 ? 0.8 : 1.2;
    const rangeSize = currentDomain[1] - currentDomain[0];
    const newSize = Math.max(5, Math.min(dataArray.length - 1, rangeSize * zoomFactor));
    const center = (currentDomain[0] + currentDomain[1]) / 2;
    const newStart = Math.max(0, Math.floor(center - newSize / 2));
    const newEnd = Math.min(dataArray.length - 1, newStart + newSize);

    setZoomDomain([newStart, newEnd]);
  };

  const handleResetZoom = () => {
    setZoomDomain(null);
    setTimeOffsetMs(0);
  };

  const handlePanStart = (e) => {
    e.preventDefault();
    panRef.current.active = true;
    panRef.current.startX = e.clientX;
    panRef.current.startOffset = timeOffsetMs;
    panRef.current.startDomain = zoomDomain ? [...zoomDomain] : null;
  };

  const handlePanMove = (e, dataArray, element) => {
    if (!panRef.current.active || !dataArray || dataArray.length < 2) return;

    const width = Math.max(1, element?.getBoundingClientRect().width ?? 1);
    const totalDeltaX = e.clientX - panRef.current.startX;

    if (panRef.current.startDomain) {
      const [start, end] = panRef.current.startDomain;
      const span = end - start;
      if (span >= dataArray.length - 1) return;

      const shiftBy = Math.round((-totalDeltaX / width) * (span + 1));
      const maxStart = dataArray.length - (span + 1);
      const nextStart = Math.max(0, Math.min(maxStart, start + shiftBy));
      setZoomDomain([nextStart, nextStart + span]);
      return;
    }

    const timeRange = TIME_RANGES[range];
    if (!timeRange.ms) return;
    const shiftMs = Math.round((-totalDeltaX / width) * timeRange.ms);
    setTimeOffsetMs(Math.max(0, panRef.current.startOffset + shiftMs));
  };

  const handlePanEnd = () => {
    if (!panRef.current.active) return;
    panRef.current.active = false;
  };

  // Setup pan and wheel event listeners
  useEffect(() => {
    const rawEl = rawChartRef.current;
    const aggEl = aggChartRef.current;

    const handleRawWheel = (e) => handleWheel(e, historyData.raw || []);
    const handleAggWheel = (e) => handleWheel(e, historyData.aggregated || []);
    const handleRawMouseDown = (e) => handlePanStart(e);
    const handleRawMouseUp = () => handlePanEnd();
    const handleRawMouseMove = (e) => handlePanMove(e, historyData.raw || [], rawEl);

    const handleAggMouseDown = (e) => handlePanStart(e);
    const handleAggMouseUp = () => handlePanEnd();
    const handleAggMouseMove = (e) => handlePanMove(e, historyData.aggregated || [], aggEl);

    if (rawEl) {
      rawEl.addEventListener("wheel", handleRawWheel, { passive: false });
      rawEl.addEventListener("mousedown", handleRawMouseDown);
      rawEl.addEventListener("mousemove", handleRawMouseMove);
      rawEl.addEventListener("mouseup", handleRawMouseUp);
      rawEl.addEventListener("mouseleave", handleRawMouseUp);
    }
    if (aggEl) {
      aggEl.addEventListener("wheel", handleAggWheel, { passive: false });
      aggEl.addEventListener("mousedown", handleAggMouseDown);
      aggEl.addEventListener("mousemove", handleAggMouseMove);
      aggEl.addEventListener("mouseup", handleAggMouseUp);
      aggEl.addEventListener("mouseleave", handleAggMouseUp);
    }

    return () => {
      if (rawEl) {
        rawEl.removeEventListener("wheel", handleRawWheel);
        rawEl.removeEventListener("mousedown", handleRawMouseDown);
        rawEl.removeEventListener("mousemove", handleRawMouseMove);
        rawEl.removeEventListener("mouseup", handleRawMouseUp);
        rawEl.removeEventListener("mouseleave", handleRawMouseUp);
      }
      if (aggEl) {
        aggEl.removeEventListener("wheel", handleAggWheel);
        aggEl.removeEventListener("mousedown", handleAggMouseDown);
        aggEl.removeEventListener("mousemove", handleAggMouseMove);
        aggEl.removeEventListener("mouseup", handleAggMouseUp);
        aggEl.removeEventListener("mouseleave", handleAggMouseUp);
      }
    };
  }, [zoomDomain, timeOffsetMs, historyData.raw, historyData.aggregated, range]);

  // Format raw data for chart
  const rawChartData = useMemo(() => 
    historyData.raw?.map(row => ({
      ts: row.ts,
      label: formatChartLabel(row.ts, range),
      value: Number(row.value),
    })) || []
  , [historyData.raw, range]);

  // Format aggregated data for chart
  const aggChartData = useMemo(() => 
    historyData.aggregated?.map(row => ({
      ts: row.ts,
      label: formatChartLabel(row.ts, range),
      value: Number(row.value),
    })) || []
  , [historyData.aggregated, range]);

  // Apply zoom filter to raw data
  const displayedRawData = useMemo(() => {
    if (!zoomDomain) return rawChartData;
    const [minIdx, maxIdx] = zoomDomain;
    return rawChartData.slice(Math.floor(minIdx), Math.ceil(maxIdx) + 1);
  }, [rawChartData, zoomDomain]);

  // Apply zoom filter to aggregated data
  const displayedAggData = useMemo(() => {
    if (!zoomDomain) return aggChartData;
    const [minIdx, maxIdx] = zoomDomain;
    return aggChartData.slice(Math.floor(minIdx), Math.ceil(maxIdx) + 1);
  }, [aggChartData, zoomDomain]);

  const [version, setVersion] = useState(null);
  useEffect(() => {
    fetch(`${API_BASE}/api/version`).then((r) => r.json()).then(setVersion).catch(() => {});
  }, []);

  if (new URLSearchParams(window.location.search).get("view") === "kitchen") {
    return <KitchenView electricity={electricity} connected={connected} ev={ev} latest={latest} />;
  }

  return (
    <div className="app">
      <header className="header">
        <div>
          <h1>Home Dashboard</h1>
          <p>MQTT → SQLite → historik + live</p>
        </div>
        <HeaderClock />
        <div className={`status ${connected ? "up" : "down"}`}>{connected ? "Ansluten" : "Frånkopplad"}</div>
      </header>

      <div className="sections">
      {SENSOR_GROUPS.map((group) => (
        <section key={group.title} className={`section${group.wide ? " wide" : ""}`}>
          <h2>{group.title}</h2>
          <div className="grid">
            {group.sensors.map((sensor) => (
              <SensorCard key={sensor} item={latest[sensor]} />
            ))}
          </div>
          {group.extra === "ev" && <EvPanel ev={ev} />}
          {group.extra === "vacuum" && <VacuumPanel vacuum={vacuum} />}
          {group.extra === "electricity" && (
            <div className="elpris-row">
              <ElectricityPanel electricity={electricity} />
              <ConsumptionPanel electricity={electricity} />
            </div>
          )}
          {group.extra === "electricity" && <CostRow />}
          {group.extra === "tuya" && <TuyaPanel tuya={tuya} control={control} />}
        </section>
      ))}
      </div>

      <RestartLog />

      <section className="section">
        <div className="chart-head">
          <h2>Historik</h2>
          <select value={historySensor} onChange={(e) => setHistorySensor(e.target.value)}>
            {Object.keys(SENSOR_LABELS).map((sensor) => (
              <option key={sensor} value={sensor}>{SENSOR_LABELS[sensor]}</option>
            ))}
            {(tuya?.devices ?? []).flatMap((d) => [
              d.power_w !== null && [`tuya_${d.id}_effekt`, `${d.name} effekt`],
              d.energy_kwh !== null && [`tuya_${d.id}_energi`, `${d.name} energi`],
              d.temperature_c !== null && [`tuya_${d.id}_temp`, `${d.name} temperatur`],
              d.humidity !== null && [`tuya_${d.id}_fukt`, `${d.name} fukt`],
            ]).filter(Boolean).map(([sensor, label]) => (
              <option key={sensor} value={sensor}>{label}</option>
            ))}
          </select>
          <div className="range-buttons">
            {Object.entries(TIME_RANGES).map(([key, val]) => (
              <button key={key} className={range === key ? "active" : ""} onClick={() => setRange(key)}>
                {val.label}
              </button>
            ))}
          </div>
        </div>

        {/* Zoom controls */}
        {(rawChartData.length > 0 || aggChartData.length > 0) && (
          <div style={{ marginBottom: "16px", textAlign: "right", minHeight: "40px" }}>
            <button
              onClick={handleResetZoom}
              disabled={!zoomDomain && timeOffsetMs <= 0}
              style={{
                border: "1px solid rgba(148,163,184,.3)",
                background: "#0e7490",
                color: "#e5e7eb",
                borderRadius: "10px",
                padding: "8px 16px",
                cursor: zoomDomain || timeOffsetMs > 0 ? "pointer" : "default",
                fontSize: "0.9rem",
                visibility: zoomDomain || timeOffsetMs > 0 ? "visible" : "hidden",
              }}
            >
              🔄 Återställ zoom
            </button>
          </div>
        )}

        {/* Raw/Momentan data chart */}
        {rawChartData.length > 0 && (
          <div 
            className="chart"
            ref={rawChartRef}
            style={{ cursor: "grab" }}
          >
            <h3 style={{ margin: "0 0 12px 0", fontSize: "1rem", color: "#cbd5e1" }}>Momentana värden</h3>
            <ResponsiveContainer width="100%" height={280}>
              <LineChart data={displayedRawData}>
                <CartesianGrid strokeDasharray="3 3" />
                <XAxis
                  dataKey="ts"
                  type="number"
                  domain={["dataMin", "dataMax"]}
                  tickFormatter={(value) => formatChartLabel(value, range)}
                  hide={displayedRawData.length > 40}
                />
                <YAxis />
                <Tooltip content={<CustomTooltip />} labelFormatter={(value) => formatChartLabel(value, range)} />
                <Legend />
                <Line type="monotone" dataKey="value" stroke="#6b8aa8" dot={false} strokeWidth={1} name="Värde" />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}

        {/* Aggregated data chart */}
        {aggChartData.length > 0 && (
          <div 
            className="chart"
            ref={aggChartRef}
            style={{ cursor: "grab" }}
          >
            <h3 style={{ margin: "0 0 12px 0", fontSize: "1rem", color: "#cbd5e1" }}>Aggregerat per timme</h3>
            <div style={{ display: "flex", gap: "8px", marginBottom: "12px" }}>
              <button 
                className={chartType === "line" ? "active" : ""} 
                onClick={() => setChartType("line")}
                style={{
                  border: "1px solid rgba(148,163,184,.3)",
                  background: chartType === "line" ? "#0e7490" : "#111827",
                  color: "#e5e7eb",
                  borderRadius: "10px",
                  padding: "8px 12px",
                  cursor: "pointer",
                  fontSize: "0.9rem"
                }}
              >
                📈 Linje
              </button>
              <button 
                className={chartType === "bar" ? "active" : ""} 
                onClick={() => setChartType("bar")}
                style={{
                  border: "1px solid rgba(148,163,184,.3)",
                  background: chartType === "bar" ? "#0e7490" : "#111827",
                  color: "#e5e7eb",
                  borderRadius: "10px",
                  padding: "8px 12px",
                  cursor: "pointer",
                  fontSize: "0.9rem"
                }}
              >
                📊 Stapel
              </button>
            </div>
            <ResponsiveContainer width="100%" height={280}>
              {chartType === "bar" ? (
                <BarChart data={displayedAggData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis
                    dataKey="ts"
                    type="number"
                    domain={["dataMin", "dataMax"]}
                    tickFormatter={(value) => formatChartLabel(value, range)}
                    hide={displayedAggData.length > 40}
                  />
                  <YAxis />
                  <Tooltip content={<CustomTooltip />} labelFormatter={(value) => formatChartLabel(value, range)} />
                  <Legend />
                  <Bar dataKey="value" fill="#22d3ee" name={historySensor === "regn" ? "Summa" : "Medel"} />
                </BarChart>
              ) : (
                <LineChart data={displayedAggData}>
                  <CartesianGrid strokeDasharray="3 3" />
                  <XAxis
                    dataKey="ts"
                    type="number"
                    domain={["dataMin", "dataMax"]}
                    tickFormatter={(value) => formatChartLabel(value, range)}
                    hide={displayedAggData.length > 40}
                  />
                  <YAxis />
                  <Tooltip content={<CustomTooltip />} labelFormatter={(value) => formatChartLabel(value, range)} />
                  <Legend />
                  <Line type="monotone" dataKey="value" stroke="#22d3ee" dot={false} strokeWidth={2} name={historySensor === "regn" ? "Summa" : "Medel"} />
                </LineChart>
              )}
            </ResponsiveContainer>
          </div>
        )}
      </section>
      {version && (
        <footer className="footer">
          Version {version.commit}
          {version.builtAt && ` · byggd ${new Date(version.builtAt).toLocaleString("sv-SE")}`}
          {` · startad ${new Date(version.startedAt).toLocaleString("sv-SE")}`}
        </footer>
      )}
    </div>
  );
}
