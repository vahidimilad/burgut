import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { keepOut, makeInvite } from '../src/access.js';
import { readAddress } from '../src/address.js';
import { openStore } from '../src/store.js';
import { createPasskey, HOUR, make, MIN } from './kit.mjs';

test('any address works, except numbers, paths and plain http', () => {
  for (const good of ['https://deck.example.com', 'https://example.com', 'https://a.b.example.co.uk', 'http://localhost:8790']) assert.equal(readAddress(good), good);
  for (const bad of ['http://example.com', 'https://203.0.113.7', 'https://[::1]', 'https://example.com/deck', 'example.com', '', undefined]) assert.throws(() => readAddress(bad), /DECK_ADDRESS/);
});

test('an invitation works once, and a sign-in answer too', async () => {
  const t = await make();
  const { ask, passkey, codes, token } = await t.join('owner@example.com', 'owner');
  assert.equal(codes.length, 8);
  const mine = (await ask('me')).body;
  assert.deepEqual({ email: mine.email, role: mine.role, limited: mine.limited, roleName: mine.roleName, servers: mine.servers }, { email: 'owner@example.com', role: 'owner', limited: false, roleName: 'Owner', servers: 'all' });
  assert.equal((await t.browser()('invite/start', { token })).status, 410);
  const b = t.browser(), answer = passkey.use((await b('login/start')).body.options);
  const r = await b('login', { response: answer });
  assert.match(r.cookie, /^__Host-burgut=[\w-]{43}; Path=\/; Max-Age=43200; HttpOnly; Secure; SameSite=Strict$/);
  assert.equal((await t.browser()('login', { response: answer })).status, 401);
  for (const bad of [createPasskey({ origin: 'https://evil.example' }), createPasskey({ verified: false })]) {
    const again = makeInvite({ store: t.store, keys: t.keys, now: () => t.clock.t }, { email: 'x@example.com', role: 'viewer' });
    const { options } = (await b('invite/start', { token: again })).body;
    assert.equal((await b('invite', { token: again, response: bad.make(options) })).status, 400);
  }
});

test('only our own page, with a session, gets answers; sessions end', async () => {
  const t = await make();
  const { ask } = await t.join('owner@example.com', 'owner');
  assert.equal((await ask('overview', {}, 'https://evil.example')).status, 403);
  assert.equal((await ask('overview', {}, null)).status, 403);
  assert.equal((await t.browser()('overview')).status, 401);
  assert.equal((await ask('toString')).status, 404);
  t.clock.t += 29 * MIN;
  assert.equal((await ask('overview', { quiet: true })).status, 200);
  t.clock.t += 2 * MIN;
  assert.equal((await ask('overview')).status, 401, 'a page left open does not keep it alive');
});

test('a viewer sees everything and changes nothing', async () => {
  const t = await make();
  const owner = await t.join('owner@example.com', 'owner'), viewer = await t.join('v@example.com', 'viewer');
  const s = await t.server(owner.ask, 'Web', ['logs', 'restart']);
  await s.report();
  for (const p of ['overview', 'servers', 'sites', 'keys']) assert.equal((await viewer.ask(p)).status, 200, p);
  assert.equal((await viewer.ask('server', { id: s.id })).status, 200);
  for (const p of ['team', 'team/invite', 'team/remove', 'servers/add', 'servers/rename', 'servers/remove', 'server/logs', 'server/restart', 'server/forget', 'servers/limits', 'logs/search', 'errors', 'error', 'error/set', 'sites/save', 'sites/remove', 'mail', 'mail/save', 'mail/remove', 'codes']) {
    assert.equal((await viewer.ask(p, { id: s.id })).body.error, 'role', p);
  }
});

test('serious steps ask for the passkey again', async () => {
  const t = await make();
  const { ask, passkey } = await t.join('owner@example.com', 'owner');
  t.clock.t += 6 * MIN;
  for (const p of ['servers/add', 'servers/remove', 'server/restart', 'mail/save', 'mail/remove', 'team/invite', 'team/remove', 'keys/start', 'codes', 'backups/now', 'jobs/run', 'jobs/remove']) assert.equal((await ask(p)).body.error, 'fresh', p);
  assert.equal((await ask('again', { response: passkey.use((await ask('again/start')).body.options) })).status, 200);
  assert.equal((await ask('servers/add', { name: 'A' })).status, 200);
});

test('a recovery code works once, only to add a passkey, and the owners hear of it', async () => {
  const t = await make();
  const { ask, codes } = await t.join('owner@example.com', 'owner');
  await ask('mail/save', { host: 'smtp.example.com', port: 465, user: 'u', password: 'p', from: 'deck@example.com' });
  const b = t.browser();
  assert.equal((await b('recover', { code: codes[0].toLowerCase() })).status, 200);
  assert.equal((await t.browser()('recover', { code: codes[0] })).status, 401);
  assert.equal((await b('servers')).body.error, 'add_passkey');
  assert.equal((await b('keys/add', { response: createPasskey().make((await b('keys/start')).body.options) })).status, 200);
  assert.equal((await b('servers')).status, 200);
  assert.match(t.mail.at(-1).subject, /recovery code was used/);
});

test('someone removed is out at once, with the invitations they made', async () => {
  const t = await make();
  const a = await t.join('a@example.com', 'owner'), b = await t.join('b@example.com', 'owner');
  const link = (await b.ask('team/invite', { email: 'c@example.com', role: 'owner' })).body.link;
  const { staff } = (await a.ask('team')).body;
  assert.equal((await a.ask('team/remove', { id: staff.find((s) => s.email === 'b@example.com').id })).status, 200);
  assert.equal((await b.ask('me')).status, 401);
  assert.equal((await t.browser()('invite/start', { token: link.split('=')[1] })).status, 410);
  assert.equal((await a.ask('team/remove', { id: staff.find((s) => s.email === 'a@example.com').id })).status, 409);
  t.clock.t += 13 * HOUR;
  assert.equal((await a.ask('me')).status, 401);
});

test('removing a passkey ends the other sessions of that person, not this one', async () => {
  const t = await make();
  const { ask, passkey } = await t.join('owner@example.com', 'owner');
  assert.equal((await ask('keys/add', { response: createPasskey().make((await ask('keys/start')).body.options), label: 'Phone' })).status, 200);
  const laptop = t.browser();
  assert.equal((await laptop('login', { response: passkey.use((await laptop('login/start')).body.options) })).status, 200);
  const phone = (await ask('keys')).body.passkeys.find((k) => k.label === 'Phone');
  assert.equal((await laptop('keys/remove', { id: phone.id })).status, 200);
  assert.equal((await laptop('me')).status, 200, 'the one who removed it stays');
  assert.equal((await ask('me')).status, 401, 'the lost device is out');
});

test('after a restore, who was removed since then stays out, and nobody removed keeps a passkey', async () => {
  const t = await make(), dir = mkdtempSync(`${tmpdir()}/vd-`);
  try {
    const a = await t.join('a@example.com', 'owner');
    await t.join('b@example.com', 'owner');
    await t.join('c@example.com', 'viewer');
    t.store.copy(`${dir}/then.db`); // the backup
    const id = async (email) => (await a.ask('team')).body.staff.find((s) => s.email === email).id;
    assert.equal((await a.ask('team/remove', { id: await id('b@example.com') })).status, 200);
    const c = await id('c@example.com');
    assert.equal((await a.ask('team/remove', { id: c })).status, 200);
    await t.join('c@example.com', 'viewer'); // invited again: back
    t.store.copy(`${dir}/now.db`);
    const then = openStore(`${dir}/then.db`), { staff, removed } = keepOut(then, openStore(`${dir}/now.db`));
    const email = (p) => t.keys.open(p.email, `staff:${p.id}`);
    assert.deepEqual(removed.map(email), ['b@example.com']);
    assert.deepEqual(staff.map((p) => [email(p), p.role, p.keys]), [['a@example.com', 'owner', 1], ['c@example.com', 'viewer', 1]]);
    assert.equal(then.get("SELECT count(*) n FROM passkeys p JOIN staff s ON s.id = p.staff WHERE s.gone = 1").n, 0);
    assert.equal(then.get("SELECT count(*) n FROM recovery r JOIN staff s ON s.id = r.staff WHERE s.gone = 1").n, 0);
    then.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('strangers get small requests, and few at once; without Caddy their address is not taken from a header', async () => {
  const dir = mkdtempSync(`${tmpdir()}/vd-`), port = 20_000 + Math.floor(Math.random() * 20_000), held = [];
  const child = spawn(process.execPath, ['--no-warnings', fileURLToPath(new URL('../src/server.js', import.meta.url))], {
    env: { ...process.env, PORT: String(port), DATABASE: `${dir}/deck.db`, DECK_ADDRESS: `http://localhost:${port}`, DECK_SECRET: randomBytes(32).toString('base64') }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  try {
    await new Promise((ok, bad) => { child.stdout.on('data', (d) => String(d).includes('ready') && ok()); child.on('exit', bad); });
    const post = (body, headers = {}) => new Promise((ok, bad) => {
      const r = request({ port, method: 'POST', path: '/api/login', headers: { 'Content-Type': 'application/json', Origin: `http://localhost:${port}`, ...headers } }, (res) => { res.resume(); ok(res.statusCode); });
      r.on('error', bad).end(body);
    });
    assert.equal(await post('x'.repeat(5_000)), 413, 'more than a passkey needs');
    for (let i = 0; i < 8; i++) { // they send a little, then wait
      const s = connect(port);
      await new Promise((ok) => s.on('connect', ok));
      s.write(`POST /api/login HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 3000\r\n\r\n{"a":`);
      held.push(s);
    }
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await post('{}'), 429);
    assert.equal(await post('{}', { 'X-Forwarded-For': '203.0.113.9' }), 429, 'another address in a header does not help');
    for (const s of held) s.destroy();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(await post('{}'), 401, 'room again');
  } finally {
    for (const s of held) s.destroy();
    child.kill();
    await new Promise((r) => child.on('exit', r));
    rmSync(dir, { recursive: true, force: true });
  }
});
