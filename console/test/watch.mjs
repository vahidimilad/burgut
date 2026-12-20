import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DAY, HOUR, make, MIN, service } from './kit.mjs';

const ready = async (allow) => {
  const t = await make();
  const { ask } = await t.join('owner@example.com', 'owner');
  await ask('mail/save', { host: 'smtp.example.com', port: 465, user: 'u', password: 'secret-word', from: 'deck@example.com' });
  t.mail.length = 0;
  return { ...t, ask, s: await t.server(ask, 'Web', allow) };
};
const settle = () => new Promise((r) => setImmediate(r));

test('a code joins once, within an hour; a wrong key gets nothing', async () => {
  const { app, ask, s, clock } = await ready();
  const join = (code) => app.handle({ method: 'POST', path: '/helper/join', body: { code }, ip: '8.8.8.8' });
  assert.equal((await join(s.code)).status, 410);
  for (const bad of [null, '', 5, {}]) assert.equal((await join(bad)).status, 410);
  assert.equal((await s.call('report', {}, 'x'.repeat(43))).status, 401);
  assert.equal((await s.call('toString')).status, 404);
  const late = (await ask('servers/add', { name: 'Late' })).body.command.split(' ').at(-1);
  clock.t += HOUR + 1;
  assert.equal((await join(late)).status, 410);
});

test('connecting again makes the old key useless', async () => {
  const { app, ask, s } = await ready();
  const code = (await ask('servers/add', { id: s.id })).body.command.split(' ').at(-1);
  assert.equal((await s.report()).status, 200, 'the old key works until the new one is made');
  assert.equal((await app.handle({ method: 'POST', path: '/helper/join', body: { code }, ip: '8.8.8.8' })).status, 200);
  assert.equal((await s.report()).status, 401);
});

test('a strange report is cleaned, not trusted', async () => {
  const { ask, s } = await ready();
  await s.report({ helper: {}, allow: ['logs', 'exec'], busy: 99, memory: 'x', disk: null, docker: 'maybe', os: 'A\u0000\nB'.repeat(99), cores: -4, services: [null, 5, service('../etc'), service('ok', { state: 7, memory: 'a' }), service('a b')] });
  const { report } = (await ask('server', { id: s.id })).body;
  assert.deepEqual(report.allow, ['logs']);
  assert.equal(report.busy, 1);
  assert.deepEqual(report.memory, { used: 0, total: 0 });
  assert.equal(report.docker, 'no');
  assert.equal(report.os.length, 120);
  assert.deepEqual(report.services.map((x) => x.name), ['ok']);
});

test('a server that only allows watching refuses everything, also for an owner', async () => {
  const { ask, s } = await ready([]);
  await s.report({ services: [service('web')] });
  for (const p of ['server/logs', 'server/restart']) assert.equal((await ask(p, { id: s.id, service: 'web' })).body.error, 'not_allowed');
});

test('a task reaches the waiting helper and its answer comes back', async () => {
  const { ask, s, server } = await ready(['logs', 'restart']);
  await s.report({ services: [service('web')] });
  const other = await server(ask, 'Other');
  const waiting = s.call('next');
  const asked = ask('server/logs', { id: s.id, service: 'web' });
  const { task } = (await waiting).body;
  assert.deepEqual({ action: task.action, service: task.service }, { action: 'logs', service: 'web' });
  assert.equal((await other.call('done', { id: task.id, result: 'fake' })).status, 404, 'another server cannot answer it');
  assert.equal((await s.call('done', { id: task.id, result: 'hello' })).status, 200);
  assert.equal((await asked).body.result, 'hello');
  assert.equal((await s.call('done', { id: task.id, result: 'twice' })).status, 404);

  const failing = ask('server/restart', { id: s.id, service: 'web' });
  await settle();
  const next = (await s.call('next')).body.task;
  await s.call('done', { id: next.id, error: 'This server does not allow that.' });
  assert.deepEqual(await failing, { status: 502, body: { error: 'failed', text: 'This server does not allow that.' } });
  for (const bad of ['nope', '../x', '', null, {}]) assert.equal((await ask('server/restart', { id: s.id, service: bad })).status, 404);
  const { log } = (await ask('team')).body;
  assert.ok(log.some((l) => l.what === 'restarted web' && l.where === 'Web'));
});

test('a stopped service is emailed once after two minutes, and once when it is back', async () => {
  const { ask, s, clock, mail } = await ready();
  await s.report({ services: [service('web'), service('job', { keep: false, state: 'exited' })] });
  for (let i = 0; i < 5; i++) {
    await s.report({ services: [service('web', { state: 'exited' })] });
    clock.t += MIN;
  }
  await settle();
  assert.deepEqual(mail.map((m) => m.subject), ['Burgut: Problem with Web']);
  assert.match(mail[0].text, /A service does not run as it should/);
  assert.ok(!mail[0].text.includes('web'), 'a name from the server is not emailed');
  assert.ok((await ask('overview')).body.problems.some((p) => p.text === 'web is stopped.'));
  assert.equal(mail[0].to, 'owner@example.com');
  await s.report({ services: [service('web')] });
  await settle();
  assert.equal(mail.at(-1).subject, 'Burgut: Solved: Web');
  assert.equal((await ask('overview')).body.problems.length, 0);
});

test('a service that vanishes stays on the list until the owner takes it off', async () => {
  const { ask, s, clock, mail } = await ready();
  await s.report({ services: [service('web'), service('db')] });
  for (let i = 0; i < 4; i++) {
    await s.report({ services: [service('web')] });
    clock.t += MIN;
  }
  await settle();
  assert.match(mail[0].text, /A service does not run as it should/);
  assert.ok((await ask('server', { id: s.id })).body.list.some((p) => /db is gone/.test(p.text)));
  assert.equal((await ask('server/forget', { id: s.id, service: 'web' })).status, 404, 'only a gone one');
  assert.equal((await ask('server/forget', { id: s.id, service: 'db' })).status, 200);
  assert.deepEqual((await ask('server', { id: s.id })).body.report.services.map((x) => x.name), ['web']);
});

test('a silent server is emailed within five minutes, and its other problems are not called solved', async () => {
  const { app, ask, s, clock, mail } = await ready();
  for (let i = 0; i < 4; i++) {
    await s.report({ disk: { used: 9, total: 10 } });
    clock.t += MIN;
  }
  await settle();
  assert.equal(mail.length, 1);
  for (let i = 0; i < 4; i++) {
    clock.t += MIN;
    await app.look();
  }
  await settle();
  assert.deepEqual(mail.map((m) => m.subject), ['Burgut: Problem with Web', 'Burgut: Problem with Web']);
  assert.match(mail[1].text, /silent/);
  assert.equal((await ask('server', { id: s.id })).body.silent, true);
  await s.report({ disk: { used: 9, total: 10 } });
  await settle();
  assert.match(mail.at(-1).text, /Over: The server is silent/);
  assert.doesNotMatch(mail.at(-1).text, /disk/);
  assert.equal(mail.length, 3);
});

test('graphs: averages at each size, and a month stays small', async () => {
  const { app, s, clock, store, ask, join } = await ready();
  for (let i = 0; i < 31 * 24 * 12; i++) {
    await s.report({ busy: i % 2 ? 0.4 : 0.2 });
    clock.t += 5 * MIN;
    if (i % 288 === 0) app.tidy();
  }
  app.tidy();
  const all = store.get('SELECT count(*) n FROM readings').n;
  assert.ok(all < 700, `${all} rows`);
  assert.equal((await ask('me')).status, 401, 'a month later the session is over');
  const again = await join('second@example.com', 'owner');
  const { rows, step, from, to } = (await again.ask('server/history', { id: s.id, range: 'month' })).body;
  assert.equal(step, 6 * 3600);
  assert.equal((to - from) / step + 1, 120);
  assert.ok(rows.length >= 119 && rows.length <= 120, `${rows.length} points`);
  assert.ok(Math.abs(rows[10].busy - 0.3) < 0.01);
  assert.equal((await again.ask('server/history', { id: s.id, range: 'constructor' })).status, 404);
});

test('a website is down after two failed checks, and back after one good', async () => {
  const { app, ask, clock, mail, web } = await ready();
  for (const bad of ['', 'ftp://x.example', 'https://u:p@x.example', 'javascript:alert(1)', 5]) assert.equal((await ask('sites/save', { url: bad })).status, 400, String(bad));
  const { id } = (await ask('sites/save', { url: 'example.com/shop' })).body;
  await settle();
  const site = async () => (await ask('site', { id })).body;
  const first = await site();
  assert.deepEqual([first.url, first.name, first.works], ['https://example.com/shop', 'example.com', true]);
  web.status = 503;
  await app.look();
  assert.equal((await site()).works, true, 'one miss is not yet down');
  clock.t += MIN;
  await app.look();
  await settle();
  assert.equal((await site()).works, false);
  assert.match(mail[0].text, /error 503/);
  web.fails = 'CERT_HAS_EXPIRED';
  await app.look();
  assert.match((await site()).answer, /certificate has expired/);
  web.fails = null;
  web.status = 200;
  await app.look();
  await settle();
  assert.equal(mail.at(-1).subject, 'Burgut: Solved: example.com');
  assert.equal(mail.length, 2);
  assert.equal((await site()).uptime, 2 / 5);
});

test('the email password goes in, never out, and never to another host', async () => {
  const { ask, store } = await ready();
  assert.doesNotMatch(JSON.stringify((await ask('mail')).body), /secret-word/);
  assert.ok(!Buffer.from(store.get("SELECT value FROM settings WHERE name = 'mail'").value).includes('secret-word'));
  const same = { port: 465, user: 'u', password: '', from: 'deck@example.com' };
  assert.equal((await ask('mail/save', { ...same, host: 'smtp.example.com' })).status, 200);
  assert.equal((await ask('mail/save', { ...same, host: 'evil.example' })).body.error, 'mail_password');
  assert.equal((await ask('mail/save', { ...same, host: 'broken.example', password: 'x' })).body.error, 'mail_test');
  assert.equal((await ask('mail')).body.host, 'smtp.example.com', 'a sender that fails its test is not kept');
});

test('tidying keeps what is in use', async () => {
  const { app, clock, store } = await ready();
  clock.t += 2 * DAY;
  app.tidy();
  assert.equal(store.get('SELECT count(*) n FROM servers').n, 1);
  assert.equal(store.get('SELECT count(*) n FROM staff_sessions').n, 0);
});

test('website checks follow no redirect and never ask Burgut\'s own machine or its cloud', async () => {
  const { app, ask, web, names } = await ready();
  for (const bad of ['http://127.0.0.1:8790/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'https://[::ffff:127.0.0.1]/', 'https://[::ffff:a9fe:a9fe]/', 'http://[fe80::1]/', 'http://0.0.0.0/', 'localhost.example']) {
    if (bad === 'localhost.example') names.set('localhost.example', ['127.0.0.1']);
    assert.equal((await ask('sites/save', { url: bad })).body.error, 'url_inward', bad);
  }
  names.set('lan.example', ['192.168.1.20']);
  assert.equal((await ask('sites/save', { url: 'http://lan.example' })).status, 200, 'a LAN is fine');
  web.status = 302;
  const { id } = (await ask('sites/save', { url: 'shop.example' })).body;
  await settle();
  assert.equal(web.asked.how.redirect, 'manual');
  assert.equal(web.asked.how.address, '93.184.215.14', 'it asks the address that was checked, not a new answer of the name server');
  assert.deepEqual([(await ask('site', { id })).body.answer, (await ask('site', { id })).body.works], ['302', true], 'a redirect is an answer');
  names.set('shop.example', ['169.254.169.254']); // the name now leads inward
  await app.look();
  assert.match((await ask('site', { id })).body.answer, /own machine/);
});

test('a viewer sees no text that came from a server', async () => {
  const { ask, s, clock, join } = await ready();
  await s.report({ services: [service('evil.example.com')] });
  for (let i = 0; i < 4; i++) { await s.report({ services: [service('evil.example.com', { state: 'exited' })] }); clock.t += MIN; }
  const viewer = await join('v@example.com', 'viewer');
  const seen = JSON.stringify([(await viewer.ask('overview')).body.problems, (await viewer.ask('server', { id: s.id })).body.list]);
  assert.ok(!seen.includes('evil') && seen.includes('A service does not run as it should'), seen);
  assert.ok(JSON.stringify((await ask('overview')).body.problems).includes('evil.example.com is stopped.'), 'an owner sees it');
});

test('missing firewall rules for apps become a problem; a strange value is dropped', async () => {
  const { findProblems } = await import('../src/servers.js');
  const r = { disk: {}, memory: {}, busy: 0, docker: 'yes', services: [], at: 0 };
  assert.deepEqual(findProblems('s', { ...r, guard: 'ok' }), []);
  for (const guard of ['missing', 'old']) assert.match(findProblems('s', { ...r, guard })[0].plain, /firewall rules for apps/);
  assert.deepEqual(findProblems('s', { ...r, guard: null }), []);
});
