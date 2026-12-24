// Pannstopp: röken (rok_temp) pendlar mellan eldningarna och vänder normalt vid 60-63 °C. Har pannan stannat fortsätter den ner.
// Gränsen kommer ur 60 dygns rådata (2026-10-24 till 2026-12-23): 59,5 °C i 3 minuter hittade alla kända stopp
// och gav i övrigt ett enda kort larm. Ren funktion, ingen React.
export const BOILER_STOP_CFG = { below: 59.5, holdMs: 3 * 60 * 1000, minReadings: 3 };

// true när alla värden de senaste holdMs ligger under gränsen och temperaturen inte stiger. trend: resultatet från trendOf.
// En panna som svalnat klart och ligger stilla på låg nivå räknas fortfarande som stoppad.
export function boilerStopped(readings, now, trend, cfg = BOILER_STOP_CFG) {
  if (trend === "up") return false;
  const recent = readings.filter((r) => r.ts >= now - cfg.holdMs && r.ts <= now && Number.isFinite(r.value));
  return recent.length >= cfg.minReadings && recent.every((r) => r.value < cfg.below);
}
