/**
 * When Burgut sends email. Each kind goes out right away, waits for a summary, or is off; one server can differ from
 * the rest. A summary is one email with the list attached as a text file, at set hours or every few hours. Burgut also
 * counts what it sends each month and can stop at a limit, so email never costs more than the owner allows.
 * Sign-in emails (codes and links) are not held back by the limit: stopping them would lock people out.
 */
import { no, ok } from './answers.js';

const HOUR = 3_600_000, DAY = 24 * HOUR;
const MOST_QUEUE = 2000, KEEP_MS = 35 * DAY, MOST_LINES = 500;
export const KINDS = {
  problems: { name: 'Problems and when they are over', modes: ['now', 'summary', 'off'], start: 'now' },
  errors: { name: 'Errors found in the logs', modes: ['now', 'summary', 'off'], start: 'summary' },
  security: { name: 'Security notices', modes: ['now', 'summary', 'off'], start: 'now' },
  signin: { name: 'Sign-in codes and links', modes: ['now', 'off'], start: 'now' },
};
const PER_SERVER = ['problems', 'errors'];
const START = {
  kinds: Object.fromEntries(Object.entries(KINDS).map(([k, v]) => [k, v.start])),
  servers: {},                                     // server id → { problems?, errors? }
  summary: { how: 'daily', hours: 6, at: [8], day: 1, zone: 0 }, // zone: minutes to add to UTC for the owner's clock
  limit: null,                                     // emails a month, or null for no limit
};

const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);

/** The newest moment at or before `t` when a summary was due. */
export function lastSlot(summary, t) {
  if (summary.how === 'hours') return Math.floor(t / (summary.hours * HOUR)) * summary.hours * HOUR;
  const local = t + summary.zone * 60_000, day = Math.floor(local / DAY) * DAY;
  let best = -Infinity;
  for (let back = 0; back <= 7; back++) {
    const d = day - back * DAY;
    if (summary.how === 'weekly' && new Date(d).getUTCDay() !== summary.day) continue;
    for (const hour of summary.at) if (d + hour * HOUR <= local) best = Math.max(best, d + hour * HOUR);
    if (best > -Infinity) break;
  }
  return best - summary.zone * 60_000;
}

export function createEmails({ settings, store, now, mail, origin, recipients, owners, note = () => {}, passkeysOf = () => 0 }) {
  const read = () => {
    const s = settings.read('emails') ?? {};
    return { kinds: { ...START.kinds, ...s.kinds }, servers: s.servers ?? {}, summary: { ...START.summary, ...s.summary }, limit: s.limit ?? null };
  };
  const monthOf = (t) => new Date(t).toISOString().slice(0, 7);
  const count = () => { const c = settings.read('mail_count'); return c?.month === monthOf(now()) ? c.n : 0; };
  const full = (cfg = read()) => cfg.limit !== null && count() >= cfg.limit;
  const mode = (kind, about, cfg = read()) => (PER_SERVER.includes(kind) && cfg.servers[about]?.[kind]) || cfg.kinds[kind];

  /** Every email goes through here, so every one is counted. `how` is a sender to try (Settings) or undefined. */
  async function deliver(to, subject, text, how, attachments) {
    const sent = await mail.send(to, subject, text, how, attachments);
    if (sent) settings.write('mail_count', { month: monthOf(now()), n: count() + 1 });
    return sent;
  }
  const quietly = (to, subject, text, attachments) => deliver(to, subject, text, undefined, attachments).then(() => true, (err) => { console.error(`email not sent: ${err?.code ?? err?.name ?? 'error'}`); return false; });
  const wait = (kind, subject, text, to) => {
    store.run('INSERT INTO mail_queue (kind, area, about, subject, text, at) VALUES (?, ?, ?, ?, ?, ?)', kind, to?.area ?? null, to?.about ?? null, subject, text, now());
    store.run('DELETE FROM mail_queue WHERE id NOT IN (SELECT id FROM mail_queue ORDER BY id DESC LIMIT ?)', MOST_QUEUE);
  };

  /** An alarm or notice of `kind`. With `to` ({ area, about }) for everyone whose role covers it, else for the owners. */
  async function tell(kind, subject, text, to) {
    const cfg = read(), m = mode(kind, to?.about, cfg);
    if (m === 'off' || !settings.read('mail')) return;
    if (m === 'summary' || full(cfg)) return wait(kind, subject, text, to); // over the limit: kept for the next summary
    for (const email of to ? recipients(to) : owners()) await quietly(email, `Burgut: ${subject}`, `${text}\n\nOpen Burgut: ${origin}\n`);
  }

  /** Every minute: sends the summary when its time has come. */
  async function look() {
    const cfg = read();
    if (!settings.read('mail') || full(cfg)) return;
    const rows = store.all('SELECT * FROM mail_queue ORDER BY id');
    if (!rows.length) return;
    if (lastSlot(cfg.summary, now()) < rows[0].at) return; // no summary time has passed since the oldest one began to wait
    store.run('DELETE FROM mail_queue WHERE id <= ?', rows.at(-1).id);
    const by = new Map(); // address → what that person may read
    for (const r of rows) for (const email of r.area ? recipients({ area: r.area, about: r.about }) : owners()) by.set(email, [...(by.get(email) ?? []), r]);
    const stamp = (t) => new Date(t + cfg.summary.zone * 60_000).toISOString().slice(0, 16).replace('T', ' ');
    for (const [email, list] of by) {
      const kinds = Object.keys(KINDS).map((k) => [k, list.filter((r) => r.kind === k).length]).filter(([, n]) => n);
      const shown = list.slice(-MOST_LINES);
      const file = [`Burgut summary, ${stamp(shown[0].at)} to ${stamp(now())}`, list.length > shown.length ? `Only the newest ${MOST_LINES} of ${list.length} are listed.` : null, '',
        ...shown.flatMap((r) => [`${stamp(r.at)}  ${r.subject}`, ...r.text.split('\n').map((l) => `    ${l}`), ''])].filter((l) => l !== null).join('\r\n');
      const text = `Since the last summary:\n${kinds.map(([k, n]) => `- ${KINDS[k].name}: ${n}`).join('\n')}\n\nThe list is in the attached text file.\n\nOpen Burgut: ${origin}\n`;
      await quietly(email, `Burgut: summary, ${list.length === 1 ? '1 notice' : `${list.length} notices`}`, text, [{ filename: `burgut-summary-${stamp(now()).slice(0, 10)}.txt`, content: file, contentType: 'text/plain; charset=utf-8' }]);
    }
  }

  function show() {
    const cfg = read();
    return ok({ ...cfg, month: count(), waiting: store.get('SELECT count(*) n FROM mail_queue').n, full: full(cfg), kindsOf: Object.entries(KINDS).map(([key, k]) => ({ key, name: k.name, modes: k.modes })),
      servers: store.all('SELECT id, name FROM servers ORDER BY name').map((s) => ({ id: s.id, name: s.name, ...Object.fromEntries(PER_SERVER.map((k) => [k, cfg.servers[s.id]?.[k] ?? null])) })) });
  }
  function save({ kinds, servers, summary, limit }, who) {
    const old = read(), next = { kinds: {}, servers: {}, summary: {}, limit: null };
    for (const [key, k] of Object.entries(KINDS)) {
      if (!k.modes.includes(kinds?.[key])) return no(400, 'emails_kind');
      next.kinds[key] = kinds[key];
    }
    // Without sign-in emails only passkeys work: whoever turns them off must have one, or they lock themselves out.
    if (next.kinds.signin === 'off' && old.kinds.signin !== 'off' && !passkeysOf(who.staff)) return no(409, 'emails_passkey');
    const known = new Set(store.all('SELECT id FROM servers').map((s) => s.id));
    for (const s of Array.isArray(servers) ? servers : []) {
      if (!known.has(s?.id)) continue;
      const own = Object.fromEntries(PER_SERVER.filter((k) => KINDS[k].modes.includes(s[k])).map((k) => [k, s[k]]));
      if (Object.keys(own).length) next.servers[s.id] = own;
    }
    const how = ['hours', 'daily', 'weekly'].includes(summary?.how) ? summary.how : null, hours = int(summary?.hours, 1, 24), day = int(summary?.day, 0, 6), zone = int(summary?.zone, -840, 840);
    const at = [...new Set(Array.isArray(summary?.at) ? summary.at : [])].sort((a, b) => a - b);
    if (!how || hours === null || day === null || zone === null || !at.length || at.length > 6 || at.some((x) => int(x, 0, 23) === null)) return no(400, 'emails_summary');
    next.summary = { how, hours, at, day, zone };
    if (limit !== null && limit !== undefined && int(limit, 1, 1_000_000) === null) return no(400, 'emails_limit');
    next.limit = limit ?? null;
    settings.write('emails', next);
    note(who.staff, 'changed when Burgut sends email');
    return ok();
  }

  return {
    tell, look, deliver, mode,
    /** Whether sign-in by email (password and code, links) can work. */
    signin: () => !!settings.read('mail') && read().kinds.signin !== 'off',
    state: () => (!settings.read('mail') ? 'none' : mail.failed() ? 'failed' : full() ? 'limit' : 'ok'),
    tidy: () => store.run('DELETE FROM mail_queue WHERE at < ?', now() - KEEP_MS),
    routes: { emails: { who: 'owner', run: show }, 'emails/save': { who: 'owner', fresh: true, run: save } },
  };
}
