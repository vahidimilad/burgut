/** What VueDeck answers, without the network part (server.js). */
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';

import { createAccess } from './access.js';
import { no, ok } from './answers.js';
import { createApps } from './apps.js';
import { createCare } from './care.js';
import { createErrors } from './errors.js';
import { createLimiter, networkOf } from './limits.js';
import { createMail } from './mail.js';
import { createNonces } from './nonces.js';
import { createProblems } from './problems.js';
import { createServers } from './servers.js';
import { createMailRoutes, createSettings } from './settings.js';
import { createShell } from './shell.js';
import { createSites } from './sites.js';
import { createStorage } from './storage.js';

const MINUTE = 60_000;
const file = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');
const VERSIONS = { version: JSON.parse(file('../package.json')).version, helper: /^VERSION = '([\d.]+)'/m.exec(file('../../helper/helper.py'))?.[1] };
const HELPER = ['/helper/join', '/helper/report', '/helper/next', '/helper/done', '/helper/shell/out', '/helper/shell/in', '/helper/storage'];

export function createApp({ store, keys, origin, now = () => Date.now(), makeTransport, fetchImpl, resolve, work = tmpdir(), secret = '', askStorage }) {
  const allow = createLimiter(now);
  const nonces = createNonces({ keys, now, ms: 10 * MINUTE });
  const settings = createSettings({ store, keys });
  const mail = createMail({ settings, make: makeTransport });

  /** Emails the owners. */
  async function tell(subject, text) {
    for (const to of access.owners()) {
      await mail.send(to, `VueDeck: ${subject}`, `${text}\n\nOpen VueDeck: ${origin}\n`).catch((err) => console.error(`email not sent: ${err?.code ?? err?.name ?? 'error'}`));
    }
  }
  const note = (staff, what, about) => access.note(staff, what, about);
  const problems = createProblems({ store, now, allow, tell });
  const errors = createErrors({ store, now, tell, note });
  const shell = createShell({
    now, note, tell, access: { ask: (use) => access.askPasskey(use), prove: (use, response) => access.provePasskey(use, response), email: (s) => access.myEmail(s) },
    send: (id, data) => servers.ask(id, 'shell', data), serverOf: (id) => servers.serverOf(id),
  });
  const servers = createServers({
    store, now, allow, origin, problems, errors, note, more: { ...shell.helper, storage: (row, body) => care.door(row, body) },
    apps: { receive: (id, list) => apps.receive(id, list), ended: (id, ended, doing) => care.receive(id, ended, doing), problems: (id, r) => [...apps.problems(id, r), ...care.problems(id)] },
  });
  const apps = createApps({ store, keys, now, origin, note, resolve, ask: servers.ask, serverOf: servers.serverOf });
  const storage = createStorage({ settings, now, problems, note, copy: store.copy, secret, work, ask: askStorage });
  const care = createCare({ store, keys, now, note, ask: servers.ask, storage, apps: apps.care });
  const sites = createSites({ store, now, problems, note, fetchImpl });
  const sender = createMailRoutes({ settings, mail, note, emailOf: (s) => keys.open(s.email, `staff:${s.staff}`) });
  const access = createAccess({
    store, keys, now, origin, allow, nonces, tell,
    more: {
      ...servers.routes, ...errors.routes, ...sites.routes, ...apps.routes, ...care.routes, ...storage.routes, ...shell.routes,
      overview: { who: 'all', run: (_, s) => ok({ errors: s.role === 'owner' ? errors.open() : 0, problems: problems.list(), servers: servers.all(), sites: sites.all(), apps: apps.all(), mail: !settings.read('mail') ? 'none' : mail.failed() ? 'failed' : 'ok' }) },
      about: { who: 'all', run: () => ok(VERSIONS) },
      mail: { who: 'owner', run: sender.read },
      'mail/save': { who: 'owner', fresh: true, run: sender.save },
      'mail/remove': { who: 'owner', fresh: true, run: sender.remove },
    },
  });

  async function handle({ method, path, auth, body, ip, from, cookies, onGone }) {
    if (method === 'GET' && path === '/health') return store.get('SELECT 1 AS up').up ? ok() : no(500, 'database');
    if (method !== 'POST') return no(404, 'not_found');
    const net = networkOf(ip);
    if (!allow(`any ${net}`, 1200, MINUTE)) return no(429, 'wait');
    if (path === '/helper/join') return allow(`join ${net}`, 20, 10 * MINUTE) ? servers.join(body) : no(429, 'wait');
    if (path.startsWith('/helper/')) return servers.helper(path.slice(8), auth, body, onGone);
    if (path.startsWith('/api/')) return access.handle({ path: path.slice(5), from, cookies, body, net });
    return no(404, 'not_found');
  }
  /** Big requests only from who may send them: a server with its key, or an owner who is signed in. */
  const MOST = { '/helper/report': 400_000, '/helper/done': 400_000, '/helper/shell/out': 400_000, '/helper/storage': 130_000, '/api/apps/save': 130_000, '/api/apps/compose': 130_000 };
  function room({ path, auth, cookies }) {
    const most = Object.hasOwn(MOST, path) ? MOST[path] : 0;
    return most && (path.startsWith('/helper/') ? servers.knows(auth) : access.isOwner(cookies)) ? most : 16_000;
  }
  return {
    handle, room,
    /** Run every minute. */
    look: async () => { servers.look(); errors.look(); apps.look(); shell.look(); await Promise.all([sites.look(), care.look(), storage.look()]); },
    /** Deletes what is no longer needed. Run every hour. */
    tidy: () => { access.tidy(); servers.tidy(); errors.tidy(); sites.tidy(); apps.tidy(); },
    /** One of our own paths, so it is safe to write in a log. */
    known: (path) => HELPER.includes(path) || (path.startsWith('/api/') && access.known(path.slice(5))),
  };
}
