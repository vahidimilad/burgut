import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

import { makeInvite } from '../src/access.js';
import { NEEDS } from '../src/roles.js';
import { openStore } from '../src/store.js';
import { make, MIN, service } from './kit.mjs';

const SPEC = { image: 'ghcr.io/me/web:1', port: 8080, domains: [], env: [{ name: 'KEY', value: 'very-secret', secret: true }], volumes: [], copies: 1, memory: 128, cpu: 0.5, command: [], check: '', login: null };
const settle = () => new Promise((r) => setImmediate(r));

/** An owner, two servers that allow everything, an app on each: web on A, shop on B. */
async function ready() {
  const t = await make();
  const owner = await t.join('owner@example.com', 'owner');
  await owner.ask('mail/save', { host: 'smtp.example.com', port: 465, user: 'u', password: 'p', from: 'deck@example.com' });
  const a = await t.server(owner.ask, 'A', ['publish', 'logs', 'restart', 'errors']), b = await t.server(owner.ask, 'B', ['publish', 'logs', 'restart', 'errors']);
  await a.report();
  await b.report();
  const put = async (s, name) => {
    const waiting = s.call('next'), asked = owner.ask('apps/save', { server: s.id, name, spec: SPEC });
    const task = (await waiting).body.task;
    await s.call('done', { id: task.id, result: '' });
    return (await asked).body.id;
  };
  const web = await put(a, 'web'), shop = await put(b, 'shop');
  /** Makes a role as the owner and lets someone join with it. */
  const role = async (body) => {
    const r = await owner.ask('roles/save', body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.id;
  };
  const person = async (email, roleId) => t.join(email, roleId);
  return { ...t, owner, a, b, web, shop, role, person };
}

test('a role holding nothing is refused every step that needs a right', async () => {
  const t = await ready();
  const nobody = await t.person('n@example.com', await t.role({ name: 'Nobody', rights: {}, servers: [], apps: [] }));
  for (const path of Object.keys(NEEDS)) {
    const r = await nobody.ask(path, { id: t.web, server: t.a.id, state: 'open' });
    assert.equal(r.status, 403, path);
    assert.equal(r.body.error, 'role', path);
  }
  for (const path of ['shell/start', 'storage/key', 'codes']) assert.equal((await nobody.ask(path, { id: t.a.id })).body.error, 'role', path);
  const o = (await nobody.ask('overview')).body;
  assert.deepEqual([o.servers, o.apps, o.sites, o.problems, o.errors], [[], [], [], [], 0]);
  assert.equal((await nobody.ask('me')).body.roleName, 'Nobody');
});

test('a developer of one app sees and changes only that app', async () => {
  const t = await ready();
  const dev = await t.person('dev@example.com', await t.role({ name: 'Developer', rights: { apps: ['read', 'edit'], backups: ['read'], jobs: ['add', 'edit'] }, servers: [], apps: [t.web] }));
  assert.deepEqual((await dev.ask('apps')).body.apps.map((x) => x.name), ['web']);
  assert.deepEqual((await dev.ask('overview')).body.apps.map((x) => x.name), ['web']);
  assert.equal((await dev.ask('overview')).body.servers.length, 0);
  const mine = (await dev.ask('app', { id: t.web })).body;
  assert.ok(mine.spec, 'who may change it sees what it is made of');
  assert.ok(!JSON.stringify(mine).includes('very-secret'));
  // Another app, or a server, is not shown to exist; a right not given is refused.
  for (const [path, body] of [['app', { id: t.shop }], ['apps/update', { id: t.shop }], ['app/care', { id: t.shop }], ['jobs/save', { id: t.shop, name: 'x', when: { every: 'day', time: '03:00' }, command: 'true' }], ['app/history', { id: t.shop, range: 'hour' }]]) {
    assert.equal((await dev.ask(path, body)).status, 404, path);
  }
  for (const [path, body] of [['apps/remove', { id: t.web }], ['servers', {}], ['server', { id: t.a.id }], ['apps/save', { server: t.a.id, name: 'new', spec: SPEC }], ['backups/now', { id: t.web }], ['jobs/remove', { id: t.web, job: 'x' }], ['logs/search', { id: t.a.id }], ['team', {}], ['mail', {}]]) {
    assert.equal((await dev.ask(path, body)).body.error, 'role', path);
  }
  // Read on jobs came with add and edit by itself.
  const care = (await dev.ask('app/care', { id: t.web })).body;
  assert.deepEqual([care.backups, care.jobs], [[], []]);
  assert.equal((await dev.ask('roles')).body.error, 'role');
});

test('all apps on chosen servers: new apps only there', async () => {
  const t = await ready();
  const dev = await t.person('d2@example.com', await t.role({ name: 'Team A', rights: { servers: ['read'], apps: ['read', 'add', 'edit', 'delete'] }, servers: [t.a.id], apps: 'all' }));
  assert.deepEqual((await dev.ask('apps')).body.apps.map((x) => x.name), ['web']);
  assert.deepEqual((await dev.ask('servers')).body.servers.map((x) => x.name), ['A']);
  assert.equal((await dev.ask('apps/save', { server: t.b.id, name: 'new', spec: SPEC })).status, 404, 'not on another server');
  assert.equal((await dev.ask('servers/add', { name: 'C' })).body.error, 'role');
  assert.equal((await dev.ask('server/restart', { id: t.a.id, service: 'x' })).body.error, 'role');
});

test('support reads logs and errors, and changes nothing', async () => {
  const t = await ready();
  const help = await t.person('help@example.com', await t.role({ name: 'Support', rights: { logs: ['read'] }, servers: 'all', apps: [] }));
  await t.a.report({ services: [service('web')] });
  const asked = help.ask('logs/search', { id: t.a.id, service: 'web', word: '', from: t.clock.t - 60 * MIN, to: t.clock.t });
  const task = (await t.a.call('next')).body.task;
  await t.a.call('done', { id: task.id, result: JSON.stringify({ text: 'line' }) });
  assert.equal((await asked).body.result, 'line');
  assert.equal((await help.ask('errors', { state: 'open' })).status, 200);
  assert.deepEqual((await help.ask('servers')).body.servers.map((x) => x.name), ['A', 'B'], 'to choose where to search');
  assert.equal((await help.ask('server', { id: t.a.id })).body.error, 'role');
  for (const path of ['error/set', 'server/restart', 'apps', 'team', 'servers/limits', 'sites/save', 'storage']) assert.equal((await help.ask(path, { id: t.a.id, state: 'open' })).body.error, 'role', path);
});

test('nobody gives more than they hold, and owners stay as they are', async () => {
  const t = await ready();
  const dev = await t.role({ name: 'Developer', rights: { apps: ['read', 'edit'] }, servers: [], apps: [t.web] });
  const lead = await t.role({ name: 'Lead', rights: { team: ['read', 'add', 'edit', 'delete'], servers: ['read'] }, servers: [t.a.id], apps: [] });
  const boss = await t.person('lead@example.com', lead), devs = await t.person('dev@example.com', dev);
  const [devId, leadId] = ['dev@example.com', 'lead@example.com'].map((e) => t.store.all('SELECT id, email_find FROM staff').find((p) => p.email_find === t.keys.keyed('staff', e)).id);
  const ownerId = t.store.get("SELECT id FROM staff WHERE role = 'owner'").id;
  const refused = async (path, body, error) => assert.equal((await boss.ask(path, body)).body.error, error, `${path} ${JSON.stringify(body)}`);
  await refused('roles/save', { name: 'More', rights: { apps: ['read'] }, servers: [], apps: [] }, 'more_than_yours');
  await refused('roles/save', { name: 'Wider', rights: { servers: ['read'] }, servers: 'all', apps: [] }, 'more_than_yours');
  await refused('roles/save', { name: 'Act', rights: { servers: ['read', 'edit'] }, servers: [t.a.id], apps: [] }, 'more_than_yours');
  await refused('roles/save', { id: dev, name: 'Developer', rights: {}, servers: [], apps: [] }, 'more_than_yours');
  await refused('roles/save', { id: lead, name: 'Lead', rights: { team: ['read'] }, servers: [t.a.id], apps: [] }, 'own_role');
  await refused('roles/remove', { id: dev }, 'more_than_yours');
  await refused('team/role', { id: devId, role: lead }, 'more_than_yours');
  await refused('team/role', { id: leadId, role: lead }, 'yourself');
  await refused('team/role', { id: ownerId, role: lead }, 'owner');
  await refused('team/remove', { id: ownerId }, 'more_than_yours');
  await refused('team/remove', { id: devId }, 'more_than_yours');
  await refused('team/invite', { email: 'x@example.com', role: 'owner' }, 'more_than_yours');
  await refused('team/invite', { email: 'x@example.com', role: dev }, 'more_than_yours');
  await refused('roles/save', { name: 'Owner', rights: {}, servers: [], apps: [] }, 'role_name');
  // Inside what they hold, it works.
  const small = (await boss.ask('roles/save', { name: 'Watcher', rights: { servers: ['read'] }, servers: [t.a.id], apps: [] })).body.id;
  assert.ok(small);
  assert.equal((await boss.ask('team/invite', { email: 'w@example.com', role: small })).status, 200);
  // An owner cannot be made something else, nor someone made an owner, by a role change.
  assert.equal((await t.owner.ask('team/role', { id: devId, role: 'owner' })).body.error, 'owner');
  assert.equal((await t.owner.ask('team/role', { id: devId, role: small })).status, 200);
  assert.equal((await devs.ask('apps')).body.error, 'role', 'the new role counts at once');
  assert.equal((await t.owner.ask('roles/remove', { id: small })).body.error, 'role_used');
  const log = (await t.owner.ask('team')).body.log.map((l) => l.what);
  for (const what of ['made the role Developer', 'made the role Watcher', 'gave someone the role Watcher', 'invited someone as Watcher']) assert.ok(log.includes(what), what);
});

test('alarm emails go to whom the role covers, unless they turned them off', async () => {
  const t = await ready();
  const onA = await t.role({ name: 'A people', rights: { servers: ['read'], alarms: ['read'] }, servers: [t.a.id], apps: [] });
  const onB = await t.role({ name: 'B people', rights: { servers: ['read'], alarms: ['read'] }, servers: [t.b.id], apps: [] });
  const quiet = await t.person('quiet@example.com', onA);
  await t.person('a@example.com', onA);
  await t.person('b@example.com', onB);
  assert.equal((await quiet.ask('me/alarms', { on: false })).status, 200);
  assert.equal((await quiet.ask('me')).body.alarms, false);
  t.mail.length = 0;
  await t.a.report({ services: [service('db')] });
  for (let i = 0; i < 5; i++) {
    await t.a.report({ services: [service('db', { state: 'exited' })] });
    t.clock.t += MIN;
  }
  await settle();
  assert.deepEqual(t.mail.filter((m) => m.subject === 'Burgut: Problem with A').map((m) => m.to).sort(), ['a@example.com', 'owner@example.com']);
});

test('the old database: viewers keep what they could do, passkeys stay', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'burgut-roles-')), file = join(dir, 'deck.db');
  try {
    const old = new DatabaseSync(file);
    old.exec(`PRAGMA foreign_keys = ON;
      CREATE TABLE staff (id TEXT PRIMARY KEY, email_find TEXT NOT NULL UNIQUE, email BLOB NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner', 'viewer')), added_at INTEGER NOT NULL, gone INTEGER NOT NULL DEFAULT 0) STRICT;
      CREATE TABLE passkeys (id TEXT PRIMARY KEY, staff TEXT NOT NULL REFERENCES staff(id) ON DELETE CASCADE, public_key BLOB NOT NULL, counter INTEGER NOT NULL, label TEXT NOT NULL, added_at INTEGER NOT NULL, used_at INTEGER NOT NULL) STRICT;
      CREATE TABLE invites (token TEXT PRIMARY KEY, email_find TEXT NOT NULL UNIQUE, email BLOB NOT NULL, role TEXT NOT NULL CHECK (role IN ('owner', 'viewer')), by TEXT, at INTEGER NOT NULL) STRICT;
      INSERT INTO staff VALUES ('v1', 'f1', x'00', 'viewer', 1, 0);
      INSERT INTO passkeys VALUES ('k1', 'v1', x'00', 0, 'Laptop', 1, 1);`);
    old.close();
    const s = openStore(file);
    assert.equal(s.get('SELECT role FROM staff').role, 'viewer');
    assert.equal(s.get('SELECT count(*) n FROM passkeys').n, 1);
    assert.equal(s.get('SELECT alarms FROM staff').alarms, 1);
    assert.deepEqual(JSON.parse(s.get("SELECT rights FROM roles WHERE id = 'viewer'").rights), { servers: ['read'], apps: ['read'], backups: ['read'], jobs: ['read'], alarms: ['read'] });
    s.run("UPDATE staff SET role = 'abc' WHERE id = 'v1'"); // any role id now
    s.run("DELETE FROM roles WHERE id = 'viewer'");
    s.close();
    const again = openStore(file);
    assert.equal(again.get("SELECT count(*) n FROM roles WHERE id = 'viewer'").n, 0, 'a removed Viewer role does not come back');
    assert.equal(again.get('SELECT count(*) n FROM passkeys').n, 1);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an invitation with a removed role does not let anyone in', async () => {
  const t = await ready();
  const gone = await t.role({ name: 'Short', rights: { servers: ['read'] }, servers: 'all', apps: [] });
  makeInvite({ store: t.store, keys: t.keys, now: () => t.clock.t }, { email: 'late@example.com', role: gone });
  assert.equal((await t.owner.ask('roles/remove', { id: gone })).body.error, 'role_used', 'waiting invitations count');
  t.store.run('DELETE FROM invites');
  assert.equal((await t.owner.ask('roles/remove', { id: gone })).status, 200);
});

test('settings: a role may only see them; changing the email sender or the storage is for owners', async () => {
  const t = await ready();
  assert.equal((await t.owner.ask('roles/save', { name: 'S', rights: { settings: ['read', 'edit'] }, servers: [], apps: [] })).body.error, 'role');
  const s = await t.person('s@example.com', await t.role({ name: 'S', rights: { settings: ['read'] }, servers: [], apps: [] }));
  assert.equal((await s.ask('mail')).status, 200);
  assert.equal((await s.ask('storage')).status, 200);
  for (const [path, body] of [['mail/save', { host: 'evil.example.net', port: 465, user: 'u', password: 'p', from: 'x@example.com' }], ['mail/remove', {}], ['storage/save', { url: 'https://s3.example.net', bucket: 'b1', region: 'r', user: 'u', secret: 's' }], ['storage/remove', {}], ['storage/kept', {}]]) {
    assert.equal((await s.ask(path, body)).body.error, 'role', path);
  }
  // A role saved before this rule keeps only what it still allows.
  const old = await t.person('old@example.com', await t.role({ name: 'Old', rights: { settings: ['read'] }, servers: [], apps: [] }));
  t.store.run("UPDATE roles SET rights = ? WHERE name = 'Old'", JSON.stringify({ settings: ['read', 'edit', 'delete'] }));
  assert.deepEqual((await old.ask('me')).body.rights, { settings: ['read'] });
  assert.equal((await old.ask('mail/save', { host: 'evil.example.net', port: 465, user: 'u', password: 'p', from: 'x@example.com' })).body.error, 'role');
  assert.equal(t.store.get("SELECT 1 x FROM log WHERE what = 'changed the email sender' AND staff = (SELECT id FROM staff WHERE role = (SELECT id FROM roles WHERE name = 'Old'))"), undefined);
});
