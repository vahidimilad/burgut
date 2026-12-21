/**
 * Apps put online on the servers. Burgut keeps what each release is made of, sealed, and asks the server to do it.
 * The server says how it went and keeps the old release until the new one works; what it says counts.
 */
import { resolve4, resolve6 } from 'node:dns/promises';

import { no, ok } from './answers.js';
import { random } from './crypto.js';
import { rangeOf, slots, tidyHistory } from './history.js';
import { cleanSpec, isAlias, isName, readCompose, showSpec, taskOf, Wrong } from './spec.js';

const MINUTE = 60_000, MOST = 200, KEEP = 10, LOST_MS = 30 * MINUTE, LONG_MS = 6 * 60 * MINUTE; // a restore can take long
const WORKING = ['waiting', 'pulling', 'starting', 'checking'];
const WORKS = `('${WORKING.join("','")}')`;
/** The upper end of each group of answer times, in seconds. The last one has none. */
const TIMES = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, Infinity];
const FAILING = { from: 20, share: 0.05, minutes: 5 }; // an alarm at 5% failed of at least 20 answers in 5 minutes

/** Of one report. The sums below stop far under what the database can hold. */
const count = (v) => (Number.isInteger(v) && v > 0 ? Math.min(v, 1e7) : 0), FULL = 1e12;

/** The time in ms that this share of the answers was faster than. */
export function quantile(times, share) {
  const all = times.reduce((a, b) => a + b, 0);
  if (!all) return null;
  let left = all * share;
  for (let i = 0; i < times.length; i++) {
    const low = i ? TIMES[i - 1] : 0;
    if (times[i] >= left && times[i]) return Math.round((TIMES[i] === Infinity ? low : low + (TIMES[i] - low) * (left / times[i])) * 1000);
    left -= times[i];
  }
  return 10_000;
}

/** `ask` gives a server a task. `serverOf` is { id, name, silent, report } of a server, or null. */
export function createApps({ store, keys, now, origin, note, ask, serverOf, resolve = { v4: resolve4, v6: resolve6 } }) {
  const find = (id) => store.get('SELECT * FROM apps WHERE id = ?', String(id));
  const releaseOf = (app, n) => store.get('SELECT * FROM releases WHERE app = ? AND n = ?', app, n);
  const lastOf = (app) => store.get('SELECT * FROM releases WHERE app = ? ORDER BY n DESC LIMIT 1', app);
  const specOf = (r) => JSON.parse(keys.open(r.spec, `app:${r.app}:${r.n}`));
  /** Why a release failed can hold lines of the app's log, so it is sealed like the spec. */
  const sealText = (app, n, text) => keys.seal(text, `why:${app}:${n}`);
  const fail = (app, n, text) => store.run(`UPDATE releases SET state = 'failed', text = ?, done_at = ? WHERE app = ? AND n = ? AND state IN ${WORKS}`, sealText(app, n, text), now(), app, n);
  const busy = (id) => store.get(`SELECT * FROM releases WHERE app = ? AND state IN ${WORKS}`, id);
  const own = new URL(origin).hostname;

  // ---- From the server ----

  /** Part of a report, inside its transaction. */
  function receive(server, list) {
    for (const a of (Array.isArray(list) ? list : []).slice(0, MOST)) {
      const app = typeof a?.app === 'string' && store.get('SELECT * FROM apps WHERE server = ? AND name = ?', server, a.app);
      if (!app) continue;
      const said = a.news, r = Number.isInteger(said?.release) ? releaseOf(app.id, said.release) : null;
      if (r && [...WORKING, 'failed'].includes(said.state) && said.state !== r.state && !['live', 'old'].includes(r.state)) {
        const text = typeof said.text === 'string' ? said.text.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').slice(0, 3000) : '';
        store.run('UPDATE releases SET state = ?, text = ?, done_at = ? WHERE app = ? AND n = ?', said.state, sealText(app.id, r.n, text), said.state === 'failed' ? now() : null, app.id, r.n);
      }
      if (Number.isInteger(a.release) && a.release !== app.live && releaseOf(app.id, a.release)) {
        store.run("UPDATE releases SET state = 'old' WHERE app = ? AND state = 'live'", app.id);
        store.run("UPDATE releases SET state = 'live', text = ?, digest = ?, done_at = ? WHERE app = ? AND n = ?", sealText(app.id, a.release, ''), /^sha256:[0-9a-f]{64}$/.test(a.digest) ? a.digest : '', now(), app.id, a.release);
        store.run('UPDATE apps SET live = ? WHERE id = ?', a.release, app.id);
        store.run('DELETE FROM releases WHERE app = ? AND n NOT IN (SELECT n FROM releases WHERE app = ? ORDER BY n DESC LIMIT ?) AND n <> ?', app.id, app.id, KEEP, a.release);
      }
      const v = a.visits;
      if (!v || !Array.isArray(v.times)) continue;
      const times = TIMES.map((_, i) => count(v.times[i]));
      for (const { step, at } of slots(now())) {
        const old = store.get('SELECT times FROM visits WHERE app = ? AND step = ? AND at = ?', app.id, step, at);
        const all = old ? JSON.parse(old.times).map((n, i) => Math.min(n + times[i], FULL)) : times;
        store.run('INSERT INTO visits (app, step, at, n, wrong, bad, times) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET n = min(n + excluded.n, 1000000000000), wrong = min(wrong + excluded.wrong, 1000000000000), bad = min(bad + excluded.bad, 1000000000000), times = excluded.times',
          app.id, step, at, count(v.n), count(v.wrong), count(v.bad), JSON.stringify(all));
      }
    }
  }

  const copiesOf = (app, r) => (r?.services ?? []).filter((s) => s.app === app.name && s.release === app.live);
  /** What is wrong with the apps of one server, for its list of problems. */
  function problems(server, r) {
    const out = [];
    if (r.docker !== 'yes') return out;
    for (const app of store.all('SELECT * FROM apps WHERE server = ? AND live IS NOT NULL', server)) {
      if (busy(app.id)) continue;
      const want = specOf(releaseOf(app.id, app.live)).copies, run = copiesOf(app, r).filter((s) => s.state === 'running' && s.health !== 'unhealthy').length;
      if (run < want) out.push({ id: `${server} app ${app.name}`, text: run ? `${app.name}: only ${run} of its ${want} copies work.` : `${app.name} is offline: ${want === 1 ? 'it does not run' : 'none of its copies work'}.`, after: 2 * MINUTE });
      const v = store.get('SELECT coalesce(sum(n), 0) n, coalesce(sum(bad), 0) bad FROM visits WHERE app = ? AND step = 60 AND at > ?', app.id, Math.floor(now() / 1000) - FAILING.minutes * 60);
      if (v.n >= FAILING.from && v.bad / v.n > FAILING.share) out.push({ id: `${server} failing ${app.name}`, text: `${app.name}: ${Math.round((v.bad / v.n) * 100)}% of its answers in the last ${FAILING.minutes} minutes were errors.`, after: 2 * MINUTE });
    }
    return out;
  }
  /** Every minute: releases no server spoke about any more. */
  const look = () => { for (const r of store.all(`SELECT app, n FROM releases WHERE state IN ${WORKS} AND at < iif(files IS NULL, ?, ?)`, now() - LOST_MS, now() - LONG_MS)) fail(r.app, r.n, 'The server said nothing more about it.'); };

  // ---- For the page ----

  function card(app) {
    const server = serverOf(app.server), last = lastOf(app.id), live = app.live === null ? null : releaseOf(app.id, app.live), spec = live && specOf(live);
    const day = store.get('SELECT coalesce(sum(n), 0) n, coalesce(sum(bad), 0) bad FROM visits WHERE app = ? AND step = 600 AND at > ?', app.id, Math.floor(now() / 1000) - 86_400);
    return {
      id: app.id, name: app.name, server: app.server, on: server.name, silent: server.silent, live: app.live, domains: spec?.domains ?? [], copies: spec?.copies ?? 0, image: spec?.image ?? specOf(last).image,
      works: copiesOf(app, server.report).filter((s) => s.state === 'running' && s.health !== 'unhealthy').length, last: { n: last.n, state: last.state }, day,
    };
  }
  /** With `s`, only the apps their role covers. */
  const all = (s) => store.all('SELECT * FROM apps ORDER BY name').filter((a) => !s || s.may('apps', 'read', { app: a.id })).map(card);
  const steps = (id) => store.all('SELECT r.n, r.state, r.text, r.at, r.done_at AS doneAt, r.back, r.files, r.spec, r.app FROM releases r WHERE r.app = ? ORDER BY r.n DESC', id).map(({ spec, app, ...r }) => ({ ...r, text: keys.open(r.text, `why:${app}:${r.n}`), image: specOf({ app, n: r.n, spec }).image }));
  function one({ id }, s) {
    const app = find(id);
    if (!app) return no(404, 'gone');
    // What it is made of, and why a release failed, can hold secrets and lines of its log: for who may change it.
    const owner = s.may('apps', 'edit', { app: app.id }), spec = showSpec(specOf(lastOf(app.id))), report = serverOf(app.server).report;
    return ok({
      ...card(app), group: app.grp, alias: app.alias, near: store.all('SELECT name, alias FROM apps WHERE server = ? AND grp = ? AND id <> ?', app.server, app.grp, app.id),
      releases: steps(app.id).map((r) => (owner ? r : { ...r, text: '' })), spec: owner ? spec : null, may: report?.allow ?? [],
      running: copiesOf(app, report).map((c) => ({ name: c.name, state: c.state, health: c.health, since: c.since, keep: c.keep, busy: c.busy, memory: c.memory, limit: c.limit, restarts: c.restarts })),
    });
  }
  function history({ id, range }) {
    const r = rangeOf(range, now()), app = find(id);
    if (!r || !app) return no(404, 'gone');
    const seconds = (at) => Math.max(60, Math.min(r.step, now() / 1000 - at)); // the last step is not over yet
    return ok({
      ...r,
      visits: store.all('SELECT * FROM visits WHERE app = ? AND step = ? AND at >= ? ORDER BY at', app.id, r.step, r.from).map((v) => {
        const times = JSON.parse(v.times);
        return { at: v.at, n: v.n, wrong: v.wrong, bad: v.bad, perMinute: v.n / (seconds(v.at) / 60), half: quantile(times, 0.5), most: quantile(times, 0.95) };
      }),
      rows: store.all('SELECT at, busy, memory, came, went, restarts FROM service_readings WHERE server = ? AND service = ? AND step = ? AND at >= ? ORDER BY at', app.server, `app:${app.name}`, r.step, r.from),
    });
  }

  const inWords = (run) => async (body, s) => {
    try {
      return await run(body, s);
    } catch (err) {
      if (err instanceof Wrong) return { status: 400, body: { error: 'spec', text: err.message } };
      throw err;
    }
  };
  const WHY = {
    silent: 'The server is silent.', not_allowed: 'The server does not allow publishing. Run on it: sudo burgut-helper allow errors logs restart publish', wait: 'The server has too much to do.', slow: 'The server did not answer in time.',
  };
  /** `restore` is the backup to put back, `files` when it was made, `undo` for when the server does not take it. */
  async function start(app, spec, s, digest = '', back = null, { restore = null, files = null, undo } = {}) {
    const n = store.together(() => {
      const next = (lastOf(app.id)?.n ?? 0) + 1;
      store.run("INSERT INTO releases (app, n, spec, digest, state, text, back, files, at) VALUES (?, ?, ?, ?, 'waiting', ?, ?, ?, ?)", app.id, next, keys.seal(JSON.stringify(spec), `app:${app.id}:${next}`), digest, sealText(app.id, next, ''), back, files, now());
      return next;
    });
    note(s.staff, restore ? `put back the files of ${app.name} from a backup` : back ? `went back to release ${back} of ${app.name}` : `put release ${n} of ${app.name} online`, app.id);
    const r = await ask(app.server, 'deploy', taskOf(app, n, spec, digest, restore));
    if (r.error) {
      fail(app.id, n, WHY[r.error] ?? r.text ?? 'The server could not do it.');
      undo?.();
    }
    return ok({ id: app.id, n });
  }
  /** A new app or a change of one. Both make a release. */
  async function save({ id, server, name, group, alias, spec: typed }, s) {
    let app = id ? find(id) : null;
    if (id && !app) return no(404, 'gone');
    if (app && busy(app.id)) return no(409, 'busy');
    const spec = cleanSpec(typed, app && specOf(lastOf(app.id)));
    if (!app) {
      if (typeof server !== 'string' || !serverOf(server)) return no(404, 'gone');
      if (!isName(name)) throw new Wrong('Give it a short name with small letters, numbers and -, such as shop.');
      if (store.get('SELECT 1 x FROM apps WHERE server = ? AND name = ?', server, name)) throw new Wrong(`There is already an app named ${name} on this server.`);
      if (store.get('SELECT count(*) n FROM apps').n >= MOST) return no(409, 'most');
      const grp = isName(group) ? group : name, as = alias === undefined || alias === null || alias === '' ? name : alias;
      if (!isAlias(as)) throw new Wrong(`“${String(as).slice(0, 80)}” cannot be the name other apps use for it. Use letters, numbers, - and _, and do not start with vd- or burgut.`);
      if (store.get('SELECT 1 x FROM apps WHERE server = ? AND grp = ? AND alias = ?', server, grp, as)) throw new Wrong(`Another app in the group ${grp} is already reached as ${as}.`);
      app = { id: random(16), server, name, grp, alias: as };
    }
    for (const d of spec.domains) {
      if (d === own) throw new Wrong(`${d} is the address of Burgut itself.`);
      const other = store.all('SELECT * FROM apps WHERE server = ? AND id <> ?', app.server, app.id).find((x) => [x.live, lastOf(x.id).n].some((n) => n !== null && specOf(releaseOf(x.id, n)).domains.includes(d)));
      if (other) throw new Wrong(`${d} already belongs to ${other.name}.`);
    }
    if (!id) store.run('INSERT INTO apps (id, server, name, grp, alias, added_at) VALUES (?, ?, ?, ?, ?, ?)', app.id, app.server, app.name, app.grp, app.alias, now());
    return start(app, spec, s);
  }
  /** The same again with the newest image under the same name. */
  function update({ id }, s) {
    const app = find(id);
    if (!app) return no(404, 'gone');
    return busy(app.id) ? no(409, 'busy') : start(app, specOf(app.live === null ? lastOf(app.id) : releaseOf(app.id, app.live)), s);
  }
  /** Exactly what an earlier release was: its image, addresses and settings. */
  function back({ id, n }, s) {
    const app = find(id), r = app && Number.isInteger(n) ? releaseOf(app.id, n) : null;
    if (!r || r.state !== 'old' || !r.digest) return no(404, 'gone');
    return busy(app.id) ? no(409, 'busy') : start(app, specOf(r), s, r.digest, n);
  }
  async function remove({ id, data, here }, s) {
    const app = find(id);
    if (!app) return no(404, 'gone');
    if (here !== true) {
      if (busy(app.id)) return no(409, 'busy');
      const r = await ask(app.server, 'undeploy', { app: app.name, data: data === true });
      if (r.error) return { status: 502, body: { error: r.error, text: r.text } };
    }
    store.together(() => {
      // With its files gone, its backups leave the storage too. When the files are kept, so are the backups: an app
      // added again under the same name on this server has the same folder and key there, and can be put back from them.
      if (data === true && here !== true) for (const b of store.all("SELECT name FROM backups WHERE app = ? AND name IS NOT NULL AND (away = 1 OR state <> 'good')", app.id)) store.run('INSERT OR IGNORE INTO storage_drops (folder, name) VALUES (?, ?)', `${app.server}/${app.name}`, b.name);
      store.run('DELETE FROM apps WHERE id = ?', app.id);
    });
    note(s.staff, `${here === true ? 'took off the list' : 'removed'} the app ${app.name}${data === true && here !== true ? ' and its files' : ''}`, app.server);
    return ok();
  }

  /** Whether each address leads to the server, and the record to add when it does not. */
  async function dns({ id }) {
    const app = find(id);
    if (!app) return no(404, 'gone');
    const { report } = serverOf(app.server), ip = report?.ip || null;
    const look = (kind, d) => Promise.race([resolve[kind](d), new Promise((_, bad) => setTimeout(bad, 5000, new Error('slow')).unref())]).catch(() => []);
    return ok({ ip, domains: await Promise.all(specOf(lastOf(app.id)).domains.map(async (d) => {
      const [four, six] = await Promise.all([look('v4', d), look('v6', d)]);
      const good = !!ip && four.includes(ip) && six.every((x) => x === report.ip6);
      return { name: d, state: good ? 'ok' : !four.length && !six.length ? 'missing' : 'other', found: [...four.filter((x) => x !== ip), ...six.filter((x) => x !== report?.ip6)].slice(0, 6) };
    })) });
  }

  return {
    receive, problems, look, all,
    /** For backups and jobs. */
    care: {
      find, busy, live: (app) => (app.live === null ? null : specOf(releaseOf(app.id, app.live))),
      start: (app, spec, s, restore, files, undo) => start(app, spec, s, releaseOf(app.id, app.live).digest, null, { restore, files, undo }),
    },
    tidy: () => tidyHistory(store, 'visits', now()),
    routes: {
      apps: { who: 'all', run: (_, s) => ok({ apps: all(s) }) },
      app: { who: 'all', run: one },
      'app/history': { who: 'all', run: history },
      'app/dns': { who: 'all', run: dns },
      'apps/compose': { who: 'all', run: inWords(({ text, name }) => ok(readCompose(text, name))) },
      'apps/save': { who: 'all', fresh: true, run: inWords(save) },
      'apps/update': { who: 'all', fresh: true, run: update },
      'apps/back': { who: 'all', fresh: true, run: back },
      'apps/remove': { who: 'all', fresh: true, run: remove },
    },
  };
}
