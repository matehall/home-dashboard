// Maximerad panel i köksvyn: ren logik, se MaxPanel i App.jsx.
export const MAX_IDLE_MS = 30000; // stängs efter så här lång tid utan tryck på skärmen
export const MAX_BAR_PX = 64;     // stängraden överst
const TAP_SLOP_PX = 10;           // ett finger ligger aldrig helt stilla

// Ett tryck, inte en dragning. a och b: { x, y } i skärmkoordinater.
export function isTap(a, b) {
  return Math.hypot(b.x - a.x, b.y - a.y) <= TAP_SLOP_PX;
}

// Hur mycket panelen kan förstoras i ytan (availW x availH), och måtten den ska ha före skalningen för att fylla hela ytan.
export function fitPanel(w, h, availW, availH) {
  if (!(w > 0 && h > 0 && availW > 0 && availH > 0)) return { scale: 1, width: availW, height: availH };
  const scale = Math.max(1, Math.min(availW / w, availH / h));
  return { scale, width: availW / scale, height: availH / scale };
}
