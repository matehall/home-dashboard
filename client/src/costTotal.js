// Total elkostnad (bil + hus) och snitt per dag, ren logik för TotalCostPanel.
// Kostnadsdelarna hör till elhandel eller elnät. Energiskatten debiteras av nätbolaget och räknas därför till elnät.

// Delarna i den ordning de staplas (nedifrån). Färgerna är valda så att de skiljs åt även i gråskala.
export const PART_META = [
  { key: "energi", label: "Energi (spot)", color: "#22d3ee", group: "handel" },
  { key: "paslag", label: "Elhandelns påslag", color: "#818cf8", group: "handel" },
  { key: "manadsavgift", label: "Elhandelns månadsavgift", color: "#c084fc", group: "handel" },
  { key: "overforing", label: "Nätets överföring", color: "#34d399", group: "nat" },
  { key: "skatt", label: "Energiskatt", color: "#fbbf24", group: "nat" },
  { key: "sakring", label: "Säkringsavgift", color: "#f472b6", group: "nat" },
];
export const GROUPS = [
  { key: "handel", label: "Elhandel" },
  { key: "nat", label: "Elnät" },
];
export const ALL_GROUPS = GROUPS.map((g) => g.key);

// Delarna som ingår i valda grupper.
export const selectedParts = (groups = ALL_GROUPS) => PART_META.filter((m) => groups.includes(m.group));

// Växlar en grupp av/på. Minst en grupp är alltid vald, så diagrammet aldrig blir tomt.
export function toggleGroup(groups, key) {
  const next = groups.includes(key) ? groups.filter((g) => g !== key) : [...groups, key];
  return next.length ? ALL_GROUPS.filter((g) => next.includes(g)) : groups;
}

// Kr för bil och hus i en punkt (dag/månad) från /api/cost, för valda grupper. null om punkten saknar data.
export function sumOf(pt, groups = ALL_GROUPS, kind) {
  const kinds = kind ? [pt?.[kind]] : [pt?.bil, pt?.hus];
  if (!kinds.some(Boolean)) return null;
  return kinds.reduce((acc, k) => acc + selectedParts(groups).reduce((s, m) => s + (k?.parts?.[m.key] ?? 0), 0), 0);
}

// Valda delars belopp (bil + hus) i en punkt. null om det saknas data.
export function partsOf(pt, groups = ALL_GROUPS) {
  if (!pt?.bil && !pt?.hus) return null;
  return Object.fromEntries(selectedParts(groups).map(({ key }) => [key, (pt.bil?.parts?.[key] ?? 0) + (pt.hus?.parts?.[key] ?? 0)]));
}

const kwhSum = (pt) => (pt?.bil || pt?.hus ? (pt.bil?.kwh ?? 0) + (pt.hus?.kwh ?? 0) : null);
const daysInMonth = (key) => new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0)).getUTCDate();

// cost = svaret från /api/cost. groups = valda grupper (standard båda). Ger null om cost saknas.
// avgPerDay räknas på avslutade dagar i månaden (pågående dag drar annars ner snittet); första dagen i månaden
// har inga avslutade dagar och använder då dagens belopp. months är de senaste `n` månaderna med snitt kr/dag.
export function totalCost(cost, n = 6, groups = ALL_GROUPS) {
  if (!cost) return null;
  const sum = (pt) => sumOf(pt, groups);
  const monthKey = cost.month.key;
  const today = sum(cost.today);
  const month = sum(cost.month);
  const dayNo = Number(cost.today.key.slice(8));
  const doneDays = cost.days.filter((d) => d.key.startsWith(monthKey) && d.key < cost.today.key);
  const doneKr = doneDays.map(sum).filter((v) => v !== null);
  const avgPerDay = doneKr.length ? doneKr.reduce((a, b) => a + b, 0) / doneKr.length : today;
  const dim = daysInMonth(monthKey);
  const months = cost.months.slice(-n).map((m) => {
    const total = sum(m);
    const current = m.key === monthKey;
    const days = current ? Math.max(doneKr.length, 1) : daysInMonth(m.key);
    return {
      key: m.key, current, total, kwh: kwhSum(m),
      avg: current ? avgPerDay : total === null ? null : total / days,
    };
  });
  const bil = sumOf(cost.month, groups, "bil") ?? 0;
  const hus = sumOf(cost.month, groups, "hus") ?? 0;
  return {
    today, month, avgPerDay, dayNo, daysInMonth: dim,
    forecast: avgPerDay === null || month === null ? null : month + avgPerDay * (dim - dayNo),
    months,
    monthParts: partsOf(cost.month, groups),
    dayParts: cost.days.map((d) => ({ key: d.key, parts: partsOf(d, groups), total: sum(d) })),
    bilShare: bil + hus > 0 ? bil / (bil + hus) : null,
    incomplete: cost.today.incomplete || cost.month.incomplete,
  };
}
