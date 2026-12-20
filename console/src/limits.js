/** Checks on what comes in, and how often. */
/** Lower case and trimmed, or null when it cannot be an email address. */
export function cleanEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>"(),:;[\]\\]{1,64}@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(email) ? email : null;
}

/** One home or phone usually owns a whole IPv6 /64, so those count together. An IPv4 address counts by itself. */
export function networkOf(ip) {
  const v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (v4) return v4[1];
  const [start, end] = ip.toLowerCase().split('%')[0].split('::');
  const a = start ? start.split(':') : [], b = end ? end.split(':') : [];
  const all = end === undefined ? a : [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return all.slice(0, 4).map((part) => part.replace(/^0+(?=.)/, '')).join(':');
}

const MOST_COUNTERS = 100_000;
/** Counts in memory: `allow(name, most, ms)` is false once `name` was used `most` times in that window. */
export function createLimiter(now) {
  const seen = new Map();
  let sweptAt = 0;
  return (name, most, ms) => {
    const t = now();
    if (t - sweptAt > 60_000) {
      sweptAt = t;
      for (const [k, v] of seen) if (t > v.until) seen.delete(k);
    }
    let c = seen.get(name);
    if (!c && seen.size >= MOST_COUNTERS) seen.delete(seen.keys().next().value); // the oldest
    if (!c || t > c.until) seen.set(name, (c = { n: 0, until: t + ms }));
    return ++c.n <= most;
  };
}
