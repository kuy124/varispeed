const KEY = 'videoSpeed';
const MIN = 0.0625, MAX = 100, MAX_RATE = 16;
const LADDER = [
  MIN, 0.125, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
  2.5, 3, 4, 5, 6, 8, 10, 12, MAX_RATE, 20, 32, 50, MAX,
];

function savedRate(value) {
  const n = Number(value);
  return n >= MIN && n <= MAX ? Math.round(n * 10000) / 10000 : 1;
}

function fmt(seconds) {
  if (!Number.isFinite(seconds)) return '--:--';
  const t = Math.max(0, Math.floor(seconds));
  const h = Math.floor(t / 3600), m = Math.floor(t / 60) % 60;
  const mm = h ? String(m).padStart(2, '0') : m;
  return `${h ? h + ':' : ''}${mm}:${String(t % 60).padStart(2, '0')}`;
}
