/** When something repeats: every few minutes, hour, day, week or month, on the clock of the person who set it. */
const MINUTE = 60_000, DAY = 86_400_000;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** How far a zone is ahead of UTC at a moment, in ms. */
function ahead(zone, at) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000;
}
function isZone(zone) {
  try {
    return typeof zone === 'string' && zone.length < 60 && !!new Intl.DateTimeFormat('en-US', { timeZone: zone });
  } catch {
    return false;
  }
}

/** Only what we know, or null. */
export function cleanWhen(w) {
  const whole = (v, low, high) => Number.isInteger(v) && v >= low && v <= high;
  if (!w || !isZone(w.zone)) return null;
  const { every, zone, time } = w;
  if (every === 'minutes') return [5, 10, 15, 30].includes(w.n) ? { every, n: w.n, zone } : null;
  if (every === 'hour') return whole(w.minute, 0, 59) ? { every, minute: w.minute, zone } : null;
  if (typeof time !== 'string' || !TIME.test(time)) return null;
  if (every === 'day') return { every, time, zone };
  if (every === 'week') return whole(w.day, 0, 6) ? { every, day: w.day, time, zone } : null;
  return every === 'month' && whole(w.date, 1, 28) ? { every, date: w.date, time, zone } : null;
}

/** The first moment after `from`. A time that a clock change skips comes an hour later that day; one it repeats comes once. */
export function nextAt(w, from) {
  if (w.every === 'minutes') return (Math.floor(from / (w.n * MINUTE)) + 1) * w.n * MINUTE;
  if (w.every === 'hour') {
    const shift = ahead(w.zone, from) - w.minute * MINUTE;
    return (Math.floor((from + shift) / (60 * MINUTE)) + 1) * 60 * MINUTE - shift;
  }
  const [, h, m] = TIME.exec(w.time).map(Number), today = Math.floor((from + ahead(w.zone, from)) / DAY) * DAY;
  for (let i = 0; i < 40; i++) {
    const day = today + i * DAY, d = new Date(day);
    if ((w.every === 'week' && d.getUTCDay() !== w.day) || (w.every === 'month' && d.getUTCDate() !== w.date)) continue;
    const local = day + (h * 60 + m) * MINUTE, at = local - ahead(w.zone, local - ahead(w.zone, local));
    if (at > from) return at;
  }
  return from + DAY; // cannot happen
}
