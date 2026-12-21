/**
 * Errors the helpers found in the logs, the same ones grouped. A server sends them only when its own settings allow
 * it, with personal details already hidden. Emails never contain the text of an error.
 */
import { no, ok } from './answers.js';
import { random } from './crypto.js';

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const MOST = 500, KEEP_MS = 30 * DAY, MAIL_EVERY_MS = 15 * MINUTE;
const OFTEN = 20, TIMES = 5, OFTEN_EVERY_MS = 6 * HOUR; // "much more often": 20 this hour, and 5 times the usual
const STATES = { open: 'opened an error again', solved: 'marked an error as solved', ignored: 'ignored an error' };

const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;
const str = (v, most) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, most) : '');
const hourOf = (ms) => Math.floor(ms / HOUR) * 3600;

export function createErrors({ store, now, tell, note }) {
  const mailed = new Map(); // server id → when the last email about its errors went out
  const find = (id) => store.get('SELECT e.*, s.name AS on_name FROM errors e JOIN servers s ON s.id = e.server WHERE e.id = ?', String(id));
  const sum = (id, from, to) => store.get('SELECT coalesce(sum(n), 0) n FROM error_hours WHERE error = ? AND at >= ? AND at < ?', id, from, to).n;

  /** What one report brought. Runs inside the transaction of that report. */
  function receive(server, list, allowed) {
    if (!allowed) return void store.run('DELETE FROM errors WHERE server = ?', server); // it took the permission back
    for (const e of (Array.isArray(list) ? list : []).slice(0, 100)) {
      const text = str(e?.text, 300).trim(), shape = str(e?.shape, 300), service = e?.service;
      if (!text || !shape || typeof service !== 'string' || !NAME.test(service)) continue;
      const n = Number.isInteger(e.n) && e.n > 0 ? Math.min(e.n, 1_000_000) : 1;
      const when = (v) => (Number.isFinite(v) && v > now() - DAY && v <= now() ? Math.floor(v) : now());
      const more = JSON.stringify((Array.isArray(e.more) ? e.more : []).slice(0, 6).map((x) => str(x, 200)));
      const old = store.get('SELECT * FROM errors WHERE server = ? AND service = ? AND shape = ?', server, service, shape);
      const id = old?.id ?? random(16), last = when(e.last);
      if (!old) store.run('INSERT INTO errors (id, server, service, shape, text, more, n, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, server, service, shape, text, more, n, Math.min(when(e.first), last), last);
      else {
        store.run('UPDATE errors SET text = ?, more = ?, n = n + ?, last_at = max(last_at, ?) WHERE id = ?', text, more, n, last, id);
        if (old.state === 'solved') store.run("UPDATE errors SET state = 'open', back = 1, told = 0 WHERE id = ?", id);
      }
      store.run('INSERT INTO error_hours (error, at, n) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET n = n + excluded.n', id, hourOf(last), n);
    }
    store.run('DELETE FROM errors WHERE server = ? AND id NOT IN (SELECT id FROM errors WHERE server = ? ORDER BY last_at DESC LIMIT ?)', server, server, MOST);
  }

  /** Every minute. One email for each server at a time, however many errors there are. */
  function look() {
    for (const s of store.all('SELECT id, name FROM servers')) {
      if (now() - (mailed.get(s.id) ?? 0) < MAIL_EVERY_MS) continue;
      const open = store.all("SELECT * FROM errors WHERE server = ? AND state = 'open'", s.id), hour = hourOf(now());
      const fresh = open.filter((e) => !e.told);
      const often = open.filter((e) => {
        if (!e.told || now() - e.first_at < 10 * MINUTE || now() - (e.often_at ?? 0) < OFTEN_EVERY_MS) return false;
        const n = sum(e.id, hour, hour + 3600);
        return n >= OFTEN && n >= TIMES * (sum(e.id, hour - 24 * 3600, hour) / 24);
      });
      if (!fresh.length && !often.length) continue;
      store.together(() => {
        for (const e of fresh) store.run('UPDATE errors SET told = 1 WHERE id = ?', e.id);
        for (const e of often) store.run('UPDATE errors SET often_at = ? WHERE id = ?', now(), e.id);
      });
      mailed.set(s.id, now());
      const rows = [];
      const say = (list, words) => {
        const by = new Map();
        for (const e of list) by.set(e.service, (by.get(e.service) ?? 0) + 1);
        for (const [service, n] of by) rows.push(`- ${service}: ${words(n)}`);
      };
      say(fresh.filter((e) => !e.back), (n) => (n === 1 ? 'a new kind of error' : `${n} new kinds of errors`));
      say(fresh.filter((e) => e.back), (n) => (n === 1 ? 'a solved error came back' : `${n} solved errors came back`));
      say(often, (n) => (n === 1 ? 'an error happens much more often than usual' : `${n} errors happen much more often than usual`));
      void tell(`Errors on ${s.name}`, `${rows.join('\n')}\n\nRead them on the Errors page.`, { area: 'logs', about: s.id });
    }
  }

  const card = (e) => ({ id: e.id, server: e.server, on: e.on_name, service: e.service, text: e.text, n: e.n, day: sum(e.id, hourOf(now()) - 23 * 3600, hourOf(now()) + 3600), firstAt: e.first_at, lastAt: e.last_at, state: e.state, back: !!e.back });
  /** Only of the servers whose logs `s` may read. */
  const theirs = (s) => (server) => s.may('logs', 'read', { server });
  function list({ state }, s) {
    if (!Object.hasOwn(STATES, state)) return no(404, 'gone');
    const counts = { open: 0, solved: 0, ignored: 0 }, mine = theirs(s);
    for (const r of store.all('SELECT server, state, count(*) n FROM errors GROUP BY server, state')) if (mine(r.server)) counts[r.state] += r.n;
    const allowed = store.all('SELECT id, report FROM servers WHERE report IS NOT NULL').filter((r) => mine(r.id) && JSON.parse(r.report).allow.includes('errors')).length;
    return ok({ counts, allowed, errors: store.all('SELECT e.*, s.name AS on_name FROM errors e JOIN servers s ON s.id = e.server WHERE e.state = ? ORDER BY e.last_at DESC', state).filter((e) => mine(e.server)).slice(0, 200).map(card) });
  }
  function one({ id }) {
    const e = find(id);
    if (!e) return no(404, 'gone');
    const to = hourOf(now()), from = to - (7 * 24 - 1) * 3600;
    const found = new Map(store.all('SELECT at, n FROM error_hours WHERE error = ? AND at >= ?', e.id, from).map((r) => [r.at, r.n]));
    const logs = JSON.parse(store.get('SELECT report FROM servers WHERE id = ?', e.server).report).allow.includes('logs');
    return ok({ ...card(e), logs, more: JSON.parse(e.more), step: 3600, from, to, rows: Array.from({ length: 7 * 24 }, (_, i) => ({ at: from + i * 3600, n: found.get(from + i * 3600) ?? 0 })) });
  }
  function set({ id, state }, s) {
    const e = find(id);
    if (!e || !Object.hasOwn(STATES, state)) return no(404, 'gone');
    store.run('UPDATE errors SET state = ?, told = 1, back = 0 WHERE id = ?', state, e.id);
    note(s.staff, STATES[state], e.server);
    return ok();
  }
  return {
    receive, look,
    open: (s) => store.all("SELECT server, count(*) n FROM errors WHERE state = 'open' GROUP BY server").filter((r) => theirs(s)(r.server)).reduce((a, r) => a + r.n, 0),
    tidy() {
      store.run('DELETE FROM errors WHERE last_at < ?', now() - KEEP_MS);
      store.run('DELETE FROM error_hours WHERE at < ?', hourOf(now()) - 8 * 24 * 3600);
    },
    // These come from the logs: only for who may read them (roles.js).
    routes: { errors: { who: 'all', run: list }, error: { who: 'all', run: one }, 'error/set': { who: 'all', run: set } },
  };
}
