/**
 * The servers being watched. Each runs our helper, which calls here: a report every minute, and, only if that
 * server allows more than watching, a waiting request for the next task. Burgut never connects to a server.
 */
import { isIP } from 'node:net';

import { no, ok } from './answers.js';
import { hash, random } from './crypto.js';
import { rangeOf, slots, tidyHistory } from './history.js';

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const CODE_MS = HOUR, SILENT_MS = 3 * MINUTE, WAIT_MS = 25_000, TASK_MS = 45_000, MOST = 100;
/** What a server may allow besides watching. The server decides, in its own settings. */
export const ALLOW = ['logs', 'restart', 'errors', 'publish', 'shell'];
const NEEDS = { logs: 'logs', search: 'logs', restart: 'restart', deploy: 'publish', undeploy: 'publish', backup: 'publish', job: 'publish', shell: 'shell' };
/** When to send an alarm, in percent. Each must last a while, so a short peak sends nothing. */
export const LIMITS = { disk: 85, memory: 92, busy: 90 };
const NEAR = 0.92, LOOPS = 3; // of a service's own memory limit; restarts in ten minutes
const SERVICES = 200, KEPT_NAMES = 1000, PROBLEMS = 100; // of one server, so that one in the wrong hands cannot fill Burgut
const CALLS = { report: 30, next: 240, done: 240, 'shell/out': 500, 'shell/in': 500, storage: 300 }; // a minute
const WEEK = 7 * 24 * 60 * 60_000;

const num = (v, most = 1e18) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, most) : 0);
const str = (v, most = 120) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, most) : '');
const pair = (v) => ({ used: num(v?.used), total: num(v?.total) });
const NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/;

const INSIDE = /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\.|^(::|f[cd]|fe[89ab])/i;
/** An address people on the internet can reach, or nothing. */
const publicIp = (v, kind) => (typeof v === 'string' && isIP(v) === kind && !INSIDE.test(v) ? v : '');

/** Only what we know, in the types we expect. A report comes from another machine. */
export function cleanReport(r) {
  return {
    helper: str(r.helper, 20), os: str(r.os), kernel: str(r.kernel), cores: num(r.cores, 4096), upSince: num(r.upSince),
    allow: ALLOW.filter((a) => Array.isArray(r.allow) && r.allow.includes(a)),
    busy: num(r.busy, 1), memory: pair(r.memory), disk: pair(r.disk), came: num(r.came), went: num(r.went),
    ip: publicIp(r.ip, 4), ip6: publicIp(r.ip6, 6),
    docker: ['yes', 'no', 'failed'].includes(r.docker) ? r.docker : 'no',
    guard: ['ok', 'missing', 'old'].includes(r.guard) ? r.guard : null, // the firewall rules for apps, only where publishing is allowed
    services: (Array.isArray(r.services) ? r.services : []).filter((s) => NAME.test(s?.name ?? '')).slice(0, SERVICES).map((s) => ({
      name: s.name, image: str(s.image, 200), state: str(s.state, 20), health: str(s.health, 20), since: num(s.since), keep: s.keep === true,
      busy: num(s.busy, 1), memory: num(s.memory), limit: num(s.limit), came: num(s.came), went: num(s.went), restarts: Math.floor(num(s.restarts, 1e9)), oom: Math.floor(num(s.oom, 1e9)),
      ...(NAME.test(s.app ?? '') ? { app: s.app, release: Math.floor(num(s.release)) } : {}),
    })),
  };
}

/** What is wrong with a service that is meant to run, in words; or null. */
export function wrongWith(s) {
  if (s.state === 'gone') return `${s.name} is gone. It was running before.`;
  if (s.state === 'restarting') return `${s.name} keeps stopping and starting again.`;
  if (s.state === 'running') return s.health === 'unhealthy' ? `${s.name} runs but does not answer properly.` : null;
  return s.keep && s.state !== 'created' ? `${s.name} is stopped.` : null;
}

export function findProblems(id, r, limits = LIMITS) {
  const out = [];
  // Service names come from the server, so emails and viewers get a sentence without them.
  const add = (what, text, after = 2 * MINUTE, plain = text) => out.push({ id: `${id} ${what}`, text, plain, after });
  const share = (p) => (p.total ? p.used / p.total : 0);
  if (share(r.disk) * 100 > limits.disk) add('disk', `The disk is more than ${limits.disk}% full.`);
  if (share(r.memory) * 100 > limits.memory) add('memory', `Memory is more than ${limits.memory}% full.`, 10 * MINUTE);
  if (r.busy * 100 > limits.busy) add('busy', `The processor is more than ${limits.busy}% busy.`, 15 * MINUTE);
  if (r.docker === 'failed') add('docker', 'Docker does not answer, so its services cannot be seen.');
  if (r.guard === 'missing' || r.guard === 'old') add('guard', 'The firewall rules for apps are not in place, so this server starts no apps or jobs. Run there: sudo systemctl start burgut-guard');
  for (const s of r.services) {
    const text = s.app ? null : s.loops ? `${s.name} keeps stopping and starting again.` : wrongWith(s); // apps are looked at as a whole
    if (text) add(`service ${s.name}`, text, 2 * MINUTE, 'A service does not run as it should. Open Burgut to see which.');
    if (s.oomAt && r.at - s.oomAt < HOUR) add(`oom ${s.name}`, `${s.name} ran out of memory${s.limit ? `: it needed more than its limit of ${Math.round(s.limit / 1024 ** 2)} MB` : ''}. It, or a part of it, was stopped.`, 0, 'A service ran out of memory. Open Burgut to see which.');
    else if (s.state === 'running' && s.limit && s.memory / s.limit > NEAR) add(`near ${s.name}`, `${s.name} uses more than ${NEAR * 100}% of the memory it may use.`, 10 * MINUTE, `A service uses more than ${NEAR * 100}% of the memory it may use. Open Burgut to see which.`);
    if (s.app && s.loops) add(`loops ${s.name}`, `${s.name} keeps stopping and starting again.`, 0, 'A service keeps stopping and starting again. Open Burgut to see which.');
  }
  return out;
}

export function createServers({ store, now, allow, origin, problems, errors, apps, more, note }) {
  const startedAt = now();
  const lines = new Map(); // server id → { tasks, poll }
  const names = new Map(); // server id → the services that have graphs, read again every hour
  const open = new Map(); // task id → { server, done }
  const line = (id) => lines.get(id) ?? lines.set(id, { tasks: [], poll: null }).get(id);
  const find = (id) => store.get('SELECT * FROM servers WHERE id = ?', String(id));
  const reportOf = (row) => (row.report ? JSON.parse(row.report) : null);

  const limitsOf = (row) => ({ ...LIMITS, ...(row.limits ? JSON.parse(row.limits) : {}) });

  // ---- From the helper ----

  const byKey = (auth) => {
    const key = /^Bearer ([\w-]{43})$/.exec(auth ?? '')?.[1];
    return key ? store.get('SELECT * FROM servers WHERE key = ?', hash(key)) : undefined;
  };
  function join({ code }) {
    const row = typeof code === 'string' && code ? store.get('SELECT * FROM servers WHERE code = ?', hash(code)) : null;
    if (!row || now() - row.code_at > CODE_MS) return no(410, 'code');
    const key = random();
    store.run('UPDATE servers SET key = ?, code = NULL, code_at = NULL WHERE id = ?', hash(key), row.id);
    line(row.id).poll?.({}); // whoever waits with the old key
    note(null, 'connected a server', row.id);
    return ok({ key, name: row.name });
  }
  const check = (row, r, limits = limitsOf(row)) => problems.keep(row.id, row.name, [...findProblems(row.id, r, limits), ...apps.problems(row.id, r)].slice(0, PROBLEMS));
  /** The graphs of each service. The copies of an app are added up, so its graph goes on when a new release replaces them. */
  function keepServices(row, r, before) {
    const sums = new Map(), kept = names.get(row.id) ?? names.set(row.id, new Set(store.all('SELECT DISTINCT service FROM service_readings WHERE server = ?', row.id).map((x) => x.service))).get(row.id);
    for (const s of r.services) {
      const was = before?.services.find((x) => x.name === s.name);
      s.oomAt = s.oom ? now() : was?.oomAt ?? 0;
      const again = was && s.restarts > was.restarts ? s.restarts - was.restarts : 0;
      s.again = [...(was?.again ?? []).filter(([at]) => at > now() - 10 * MINUTE), ...(again ? [[now(), again]] : [])].slice(-10);
      s.loops = s.again.reduce((n, [, x]) => n + x, 0) >= LOOPS;
      if (s.state === 'gone') continue;
      const key = s.app ? `app:${s.app}` : s.name;
      if (!kept.has(key) && kept.size >= KEPT_NAMES) continue;
      kept.add(key);
      const all = sums.get(key) ?? sums.set(key, { busy: 0, memory: 0, came: 0, went: 0, restarts: 0 }).get(key);
      for (const k of ['busy', 'memory', 'came', 'went']) all[k] += s[k];
      all.restarts += again;
    }
    for (const [service, x] of sums) for (const { step, at } of slots(now())) {
      store.run(`INSERT INTO service_readings (server, service, step, at, n, busy, memory, came, went, restarts) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET n = n + 1,
        busy = (busy * n + excluded.busy) / (n + 1), memory = (memory * n + excluded.memory) / (n + 1), came = (came * n + excluded.came) / (n + 1), went = (went * n + excluded.went) / (n + 1),
        restarts = min(restarts + excluded.restarts, 1000000000000)`, row.id, service, step, at, x.busy, x.memory, x.came, x.went, x.restarts);
    }
  }
  function report(row, body) {
    const r = { ...cleanReport(body), at: now() }, before = reportOf(row);
    // A service that was meant to run and is no longer there at all stays on the list until the owner says it may go.
    if (r.docker === 'failed') r.services = before?.services ?? [];
    else for (const s of before?.services ?? []) if (s.keep && !s.app && !r.services.some((x) => x.name === s.name)) r.services.push({ ...s, state: 'gone', health: '', busy: 0, memory: 0, oom: 0 });
    r.services.length = Math.min(r.services.length, SERVICES);
    const share = (p) => (p.total ? Math.min(1, p.used / p.total) : 0);
    store.together(() => {
      if (r.docker === 'yes') {
        keepServices(row, r, before);
        apps.receive(row.id, body.apps);
      }
      apps.ended(row.id, body.care, body.doing); // also when Docker did not answer this time: the server says it only once
      store.run('UPDATE servers SET seen_at = ?, report = ? WHERE id = ?', now(), JSON.stringify(r), row.id);
      for (const { step, at } of slots(now())) {
        store.run(`INSERT INTO readings (server, step, at, n, busy, memory, disk, came, went) VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?) ON CONFLICT DO UPDATE SET n = n + 1,
          busy = (busy * n + excluded.busy) / (n + 1), memory = (memory * n + excluded.memory) / (n + 1), disk = (disk * n + excluded.disk) / (n + 1),
          came = (came * n + excluded.came) / (n + 1), went = (went * n + excluded.went) / (n + 1)`, row.id, step, at, r.busy, share(r.memory), share(r.disk), r.came, r.went);
      }
      errors.receive(row.id, body.errors, r.allow.includes('errors'));
    });
    check(row, r);
    return ok();
  }
  /** Answers with a task as soon as there is one, or with nothing after a while. `onGone` tells when the caller hangs up. */
  function next(row, _, onGone) {
    const l = line(row.id);
    l.poll?.({}); // an older request of the same helper
    if (l.tasks.length) return ok({ task: l.tasks.shift() });
    return new Promise((answer) => {
      const end = (body) => {
        clearTimeout(timer);
        if (l.poll === end) l.poll = null;
        answer(ok(body));
      };
      const timer = setTimeout(() => end({}), WAIT_MS).unref();
      l.poll = end;
      onGone?.(() => end({}));
    });
  }
  function done(row, { id, result, error }) {
    const t = open.get(String(id));
    if (t?.server !== row.id) return no(404, 'task');
    t.done(error ? { error: 'failed', text: str(error, 200) } : { result: typeof result === 'string' ? result.slice(0, 250_000) : '' });
    return ok();
  }
  const HELPER = { report, next, done, ...more };

  /** Gives the helper a task and waits for its answer. Without a service it is about all of them. */
  function ask(row, action, service, more = {}) {
    const r = reportOf(row);
    if (!r || now() - row.seen_at > SILENT_MS) return Promise.resolve({ error: 'silent' });
    if (!r.allow.includes(NEEDS[action])) return Promise.resolve({ error: 'not_allowed' });
    if (service !== null && !r.services.some((s) => (s.name === service || (action === 'search' && s.app === service)) && s.state !== 'gone')) return Promise.resolve({ error: 'gone' });
    const l = line(row.id), task = { ...more, id: random(16), action, service };
    if (l.tasks.length >= 20) return Promise.resolve({ error: 'wait' });
    return new Promise((answer) => {
      const end = (what) => {
        clearTimeout(timer);
        open.delete(task.id);
        l.tasks = l.tasks.filter((t) => t !== task);
        answer(what);
      };
      const timer = setTimeout(() => end({ error: 'slow' }), TASK_MS);
      open.set(task.id, { server: row.id, done: end });
      if (l.poll) l.poll({ task }); else l.tasks.push(task);
    });
  }

  // ---- From the page ----

  const quiet = (row) => !!row.key && !!row.seen_at && now() - row.seen_at > SILENT_MS;
  const card = (row) => ({ id: row.id, name: row.name, joined: !!row.key, seenAt: row.seen_at, silent: quiet(row), problems: problems.of(row.id).length, report: reportOf(row), limits: limitsOf(row) });
  /** With `s`, only the servers their role covers. */
  const all = (s) => store.all('SELECT * FROM servers ORDER BY name COLLATE NOCASE, added_at').filter((row) => !s || s.may('servers', 'read', { server: row.id }) || s.may('logs', 'read', { server: row.id }) || s.may('apps', 'add', { newApp: row.id })).map(card);

  function history({ id, range }) {
    const r = rangeOf(range, now());
    if (!r || !find(id)) return no(404, 'gone');
    return ok({ ...r, rows: store.all('SELECT at, busy, memory, disk, came, went FROM readings WHERE server = ? AND step = ? AND at >= ? ORDER BY at', String(id), r.step, r.from) });
  }
  /** One service: what it is now and its graphs. */
  function service({ id, service: name }) {
    const row = find(id), s = row && reportOf(row)?.services.find((x) => x.name === name);
    return s ? ok({ ...s, on: row.name, silent: quiet(row), allow: reportOf(row).allow }) : no(404, 'gone');
  }
  function serviceHistory({ id, service: name, range }) {
    const r = rangeOf(range, now());
    if (!r || !find(id) || typeof name !== 'string') return no(404, 'gone');
    return ok({ ...r, rows: store.all('SELECT at, busy, memory, came, went, restarts FROM service_readings WHERE server = ? AND service = ? AND step = ? AND at >= ? ORDER BY at', String(id), name, r.step, r.from) });
  }
  const cleanName = (v) => str(v, 40).replace(/\s+/g, ' ').trim();
  /** A new server, or a new code for one that has to connect again. */
  function add({ id, name: typed }, s) {
    const code = random(), name = cleanName(typed);
    let row = id ? find(id) : null;
    if (id && !row) return no(404, 'gone');
    if (!id && !name) return no(400, 'name');
    if (!id && store.get('SELECT count(*) n FROM servers').n >= MOST) return no(409, 'most');
    if (row) store.run('UPDATE servers SET code = ?, code_at = ? WHERE id = ?', hash(code), now(), row.id);
    else {
      row = { id: random(16) };
      store.run('INSERT INTO servers (id, name, code, code_at, added_at) VALUES (?, ?, ?, ?, ?)', row.id, name, hash(code), now(), now());
    }
    note(s.staff, id ? 'made a new code for a server' : 'added a server', row.id);
    return ok({ id: row.id, command: `curl -fsSL ${origin}/helper/install.sh | sudo bash -s -- ${code}` });
  }
  function rename({ id, name: typed }, s) {
    const name = cleanName(typed);
    if (!name) return no(400, 'name');
    if (!store.run('UPDATE servers SET name = ? WHERE id = ?', name, String(id))) return no(404, 'gone');
    note(s.staff, 'renamed a server', String(id));
    return ok();
  }
  function remove({ id }, s) {
    if (!store.run('DELETE FROM servers WHERE id = ?', String(id))) return no(404, 'gone');
    lines.get(id)?.poll?.({});
    lines.delete(id);
    problems.forget(String(id));
    note(s.staff, 'removed a server', String(id));
    return ok();
  }
  function forget({ id, service }, s) {
    const row = find(id), r = row && reportOf(row);
    if (!r?.services.some((x) => x.name === service && x.state === 'gone')) return no(404, 'gone');
    r.services = r.services.filter((x) => x.name !== service);
    store.run('UPDATE servers SET report = ? WHERE id = ?', JSON.stringify(r), row.id);
    if (!quiet(row)) check(row, r);
    note(s.staff, `took ${service} off the list`, row.id);
    return ok();
  }
  function limit({ id, ...typed }, s) {
    const row = find(id);
    if (!row) return no(404, 'gone');
    const limits = Object.fromEntries(Object.keys(LIMITS).map((k) => [k, typed[k]]));
    if (!Object.values(limits).every((v) => Number.isInteger(v) && v >= 10 && v <= 99)) return no(400, 'limit');
    store.run('UPDATE servers SET limits = ? WHERE id = ?', JSON.stringify(limits), row.id);
    const r = reportOf(row);
    if (r && !quiet(row)) check(row, r, limits);
    note(s.staff, 'changed the alarm limits', row.id);
    return ok();
  }
  const WHY = { silent: 409, not_allowed: 403, gone: 404, wait: 429, slow: 504, failed: 502 };
  const refuse = (r) => ({ status: WHY[r.error], body: { error: r.error, text: r.text } });
  const act = (action, what) => async ({ id, service }, s) => {
    const row = find(id);
    if (!row || typeof service !== 'string' || !NAME.test(service)) return no(404, 'gone');
    note(s.staff, `${what} ${service}`, row.id); // before it happens: also a step that fails was asked for
    const r = await ask(row, action, service);
    return r.error ? refuse(r) : ok({ result: r.result });
  };
  /** The server itself searches its logs; nothing of them is kept here, nor the word in our action log. */
  async function search({ id, service, word, from, to }, s) {
    const row = find(id), one = service || null;
    if (!row || (one !== null && (typeof one !== 'string' || !NAME.test(one)))) return no(404, 'gone');
    if (typeof word !== 'string' || word.length > 200 || ![from, to].every(Number.isFinite) || from < 1000 || to <= from || to - from > WEEK + HOUR) return no(400, 'search');
    note(s.staff, 'searched the logs', row.id);
    const r = await ask(row, 'search', one, { word, from: from / 1000, to: to / 1000 });
    if (r.error) return refuse(r);
    try {
      const found = JSON.parse(r.result);
      return ok({ result: typeof found.text === 'string' ? found.text : '', early: found.early === true, more: found.more === true });
    } catch {
      return no(502, 'failed');
    }
  }

  /** Every minute: servers that went quiet. */
  function look() {
    for (const row of store.all('SELECT * FROM servers WHERE key IS NOT NULL AND seen_at IS NOT NULL')) {
      // After a restart of Burgut itself every server gets time to call again.
      if (now() - Math.max(row.seen_at, startedAt) <= SILENT_MS) continue;
      // Nobody knows whether its other problems are over, so they stay.
      const silent = `${row.id} silent`, before = problems.of(row.id).filter((p) => p.id !== silent).map((p) => ({ id: p.id, text: p.text, plain: p.plain, after: Infinity }));
      problems.keep(row.id, row.name, [...before, { id: silent, text: 'The server is silent. It may be off, or its connection or the Burgut helper has stopped.', after: 0 }]);
    }
  }
  return {
    join, look, all,
    /** For the apps: a server as they need it, and a task for it. */
    serverOf: (id) => { const row = find(id); return row ? { id: row.id, name: row.name, silent: quiet(row), report: reportOf(row) } : null; },
    ask: (id, action, data) => { const row = find(id); return row ? ask(row, action, null, { data }) : Promise.resolve({ error: 'gone' }); },
    helper: (what, auth, body, onGone) => {
      if (!Object.hasOwn(HELPER, what)) return no(404, 'not_found');
      const row = byKey(auth);
      if (!row) return no(401, 'key');
      return allow(`${what} ${row.id}`, CALLS[what], MINUTE) ? HELPER[what](row, body, onGone) : no(429, 'wait');
    },
    knows: (auth) => !!byKey(auth),
    tidy: () => { tidyHistory(store, 'readings', now()); tidyHistory(store, 'service_readings', now()); names.clear(); },
    routes: {
      servers: { who: 'all', run: (_, s) => ok({ servers: all(s) }) },
      server: { who: 'all', run: ({ id }, s) => { const row = find(id); return row ? ok({ ...card(row), list: problems.of(row.id).map((p) => ({ text: s.may('logs', 'read', { server: row.id }) ? p.text : p.plain ?? p.text, since: p.since })) }) : no(404, 'gone'); } },
      'server/history': { who: 'all', run: history },
      service: { who: 'all', run: service },
      'service/history': { who: 'all', run: serviceHistory },
      'server/logs': { who: 'all', run: act('logs', 'read the log of') },
      'server/restart': { who: 'all', fresh: true, run: act('restart', 'restarted') },
      'server/forget': { who: 'all', run: forget },
      'servers/add': { who: 'all', fresh: true, run: add },
      'logs/search': { who: 'all', run: search },
      'servers/limits': { who: 'all', run: limit },
      'servers/rename': { who: 'all', run: rename },
      'servers/remove': { who: 'all', fresh: true, run: remove },
    },
  };
}
