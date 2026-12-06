// Total elkostnad (bil + hus) och snitt per dag, ren logik för TotalCostPanel.
const sum = (pt) => (pt?.bil || pt?.hus ? (pt.bil?.kr ?? 0) + (pt.hus?.kr ?? 0) : null);
const kwhSum = (pt) => (pt?.bil || pt?.hus ? (pt.bil?.kwh ?? 0) + (pt.hus?.kwh ?? 0) : null);
// Kostnadsdelarna i den ordning de staplas (nedifrån). Färgerna är valda så att de skiljs åt även i gråskala.
export const PART_META = [
  { key: "energi", label: "Energi (spot)", color: "#22d3ee" },
  { key: "paslag", label: "Elhandelns påslag", color: "#818cf8" },
  { key: "overforing", label: "Nätets överföring", color: "#34d399" },
  { key: "skatt", label: "Energiskatt", color: "#fbbf24" },
  { key: "fast", label: "Fasta avgifter", color: "#f472b6" },
];

// Summerar kostnadsdelarna för bil och hus i en punkt (dag/månad) från /api/cost. null om det saknas data.
export function partsOf(pt) {
  if (!pt?.bil && !pt?.hus) return null;
  return Object.fromEntries(PART_META.map(({ key }) => [key, (pt.bil?.parts?.[key] ?? 0) + (pt.hus?.parts?.[key] ?? 0)]));
}

const daysInMonth = (key) => new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)), 0)).getUTCDate();

// cost = svaret från /api/cost. Ger null om det saknas.
// avgPerDay räknas på avslutade dagar i månaden (pågående dag drar annars ner snittet); första dagen i månaden
// har inga avslutade dagar och använder då dagens belopp. months är de senaste `n` månaderna med snitt kr/dag.
export function totalCost(cost, n = 6) {
  if (!cost) return null;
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
  const bil = cost.month.bil?.kr ?? 0;
  const hus = cost.month.hus?.kr ?? 0;
  return {
    today, month, avgPerDay, dayNo, daysInMonth: dim,
    forecast: avgPerDay === null || month === null ? null : month + avgPerDay * (dim - dayNo),
    months,
    monthParts: partsOf(cost.month),
    dayParts: cost.days.map((d) => ({ key: d.key, parts: partsOf(d), total: sum(d) })),
    bilShare: bil + hus > 0 ? bil / (bil + hus) : null,
    incomplete: cost.today.incomplete || cost.month.incomplete,
  };
}
