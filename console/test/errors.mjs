import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DAY, HOUR, make, MIN, service } from './kit.mjs';

const settle = () => new Promise((r) => setImmediate(r));
const NOW = { kinds: { problems: 'now', errors: 'summary', security: 'now', signin: 'now' }, servers: [], summary: { how: 'daily', hours: 6, at: [8], day: 1, zone: 0 }, limit: null };
async function ready(allow = ['logs', 'errors']) {
  const t = await make();
  const owner = await t.join('owner@example.com', 'owner');
  await owner.ask('mail/save', { host: 'smtp.example.com', port: 465, user: 'u', password: 'p', from: 'deck@example.com' });
  // New installs keep errors for a daily summary; these tests are about the emails that go out right away.
  assert.equal((await owner.ask('emails/save', { ...NOW, kinds: { ...NOW.kinds, errors: 'now' } })).status, 200);
  t.mail.length = 0;
  const s = await t.server(owner.ask, 'Web', allow);
  const error = (text, more = {}) => ({ service: 'maps', shape: text, text, more: ['    at f'], n: 1, first: t.clock.t - 5000, last: t.clock.t - 1000, ...more });
  const send = (...errors) => s.report({ services: [service('maps')], errors });
  const pass = async (ms) => { t.clock.t += ms; await t.app.look(); await settle(); };
  /** Signs in again after a long time. */
  const ask = async (path, body) => {
    const r = await owner.ask(path, body);
    if (r.status !== 401) return r;
    await owner.ask('login', { response: owner.passkey.use((await owner.ask('login/start')).body.options) });
    return owner.ask(path, body);
  };
  const open = async (state = 'open') => (await ask('errors', { state })).body.errors;
  // Jumps in time also make the server look silent; those emails are tested elsewhere.
  const about = (word) => t.mail.filter((m) => m.subject.includes(word));
  return { ...t, ask, s, error, send, pass, open, about };
}

test('the same errors are put together and a new kind is emailed once, without its text', async () => {
  const t = await ready();
  await t.send(t.error('TimeoutError', { n: 3 }), t.error('TypeError'));
  await t.send(t.error('TimeoutError', { n: 2 }));
  await t.pass(0);
  const list = await t.open();
  assert.deepEqual(list.map((e) => [e.text, e.n, e.day]).sort(), [['TimeoutError', 5, 5], ['TypeError', 1, 1]]);
  assert.equal(t.about('Errors on').length, 1);
  assert.match(t.about('Errors on')[0].text, /maps: 2 new kinds of errors/);
  assert.doesNotMatch(t.about('Errors on')[0].text, /Timeout|TypeError/);
  await t.pass(HOUR);
  assert.equal(t.about('Errors on').length, 1);
  const one = (await t.ask('error', { id: list.find((e) => e.n === 5).id })).body;
  assert.equal(one.rows.length, 168);
  assert.equal(one.rows.reduce((a, r) => a + r.n, 0), 5);
  assert.deepEqual(one.more, ['    at f']);
  assert.equal(one.logs, true);
});

test('many new kinds send one email in 15 minutes, not many', async () => {
  const t = await ready();
  for (let i = 0; i < 14; i++) {
    await t.send(t.error(`Error ${i}`));
    await t.pass(MIN);
  }
  assert.equal(t.about('Errors on').length, 1);
  await t.pass(2 * MIN);
  assert.equal(t.about('Errors on').length, 2);
  assert.match(t.about('Errors on')[1].text, /13 new kinds/);
});

test('a solved error that comes back is emailed; an ignored one is not', async () => {
  const t = await ready();
  await t.send(t.error('A'), t.error('B'));
  await t.pass(0);
  const list = await t.open(), id = (text) => list.find((e) => e.text === text).id;
  assert.equal((await t.ask('error/set', { id: id('A'), state: 'solved' })).status, 200);
  assert.equal((await t.ask('error/set', { id: id('B'), state: 'ignored' })).status, 200);
  assert.equal((await t.ask('error/set', { id: id('B'), state: 'constructor' })).status, 404);
  assert.equal((await t.open()).length, 0);
  await t.pass(16 * MIN);
  await t.send(t.error('A'), t.error('B'));
  await t.pass(0);
  assert.equal(t.about('Errors on').length, 2);
  assert.match(t.about('Errors on')[1].text, /maps: a solved error came back/);
  assert.deepEqual((await t.open()).map((e) => [e.text, e.back]), [['A', true]]);
  assert.equal((await t.open('ignored'))[0].n, 2);
});

test('an error that suddenly happens much more often is emailed once in 6 hours', async () => {
  const t = await ready();
  t.clock.t += 30 * MIN; // the middle of an hour
  for (let i = 0; i < 24; i++) { await t.send(t.error('A', { n: 10 })); await t.pass(HOUR); }
  assert.equal(t.about('Errors on').length, 1, 'ten an hour is the usual');
  await t.send(t.error('A', { n: 40 }));
  await t.pass(0);
  assert.equal(t.about('Errors on').length, 1, 'four times the usual is not enough');
  await t.send(t.error('A', { n: 40 }));
  await t.pass(0);
  assert.match(t.about('Errors on')[1].text, /much more often than usual/);
  await t.pass(20 * MIN);
  assert.equal(t.about('Errors on').length, 2);
});

test('errors are taken only from a server that allows it, and go when it no longer does', async () => {
  const t = await ready([]);
  await t.send(t.error('A'));
  assert.equal((await t.open()).length, 0);
  const yes = { services: [service('maps')], allow: ['errors'] };
  await t.s.report({ ...yes, errors: [t.error('A')] });
  assert.equal((await t.open()).length, 1);
  await t.s.report({ ...yes, allow: [] });
  assert.equal((await t.open()).length, 0);
  assert.equal(t.store.get('SELECT count(*) n FROM error_hours').n, 0);
});

test('strange errors are cleaned or left out, and there is a most', async () => {
  const t = await ready();
  await t.s.report({ errors: 'x' });
  await t.send(null, 5, {}, t.error('', {}), t.error('A', { service: '../x' }), t.error('B'.repeat(900), { n: -4, first: 'x', last: 1e20, more: 'x' }), t.error('C\u0000\nD', { more: [5, 'y'.repeat(999)] }));
  const list = await t.open();
  assert.deepEqual(list.map((e) => e.text.length).sort((a, b) => a - b), [4, 300]);
  assert.ok(list.every((e) => e.lastAt <= t.clock.t && e.firstAt <= e.lastAt && e.n === 1));
  for (let i = 0; i < 7; i++) await t.send(...Array.from({ length: 100 }, (_, j) => t.error(`E ${i} ${j}`)));
  assert.equal(t.store.get('SELECT count(*) n FROM errors').n, 500);
  t.clock.t += 31 * DAY;
  t.app.tidy();
  assert.equal(t.store.get('SELECT count(*) n FROM errors').n, 0);
});

test('a search runs on the server, and our log does not keep the word', async () => {
  const t = await ready();
  await t.send();
  const ask = { id: t.s.id, service: '', word: 'sam@example.com', from: t.clock.t - HOUR, to: t.clock.t };
  for (const bad of [{ word: null }, { word: 'x'.repeat(201) }, { from: 'x' }, { from: t.clock.t - 8 * DAY }, { to: 1 }]) assert.equal((await t.ask('logs/search', { ...ask, ...bad })).status, 400);
  assert.equal((await t.ask('logs/search', { ...ask, service: 'other' })).status, 404);
  const answer = async (result) => {
    const asked = t.ask('logs/search', ask);
    await settle();
    const { task } = (await t.s.call('next')).body;
    await t.s.call('done', { id: task.id, result });
    return { task, r: await asked };
  };
  const { task, r } = await answer(JSON.stringify({ text: 'found', early: false, more: true }));
  assert.deepEqual([task.action, task.service, task.word, task.to - task.from], ['search', null, 'sam@example.com', 3600]);
  assert.deepEqual(r.body, { result: 'found', early: false, more: true });
  assert.equal((await answer('not json')).r.status, 502);
  assert.equal((await answer('null')).r.status, 502);
  assert.doesNotMatch(JSON.stringify((await t.ask('team')).body.log), /sam@/);
  await t.s.report({ services: [service('maps')], allow: ['errors', 'restart'] });
  assert.equal((await t.ask('logs/search', ask)).body.error, 'not_allowed');
});

test('a server has its own alarm limits', async () => {
  const t = await ready();
  const full = () => t.s.report({ disk: { used: 75, total: 100 } });
  await full();
  assert.equal((await t.ask('overview')).body.problems.length, 0);
  for (const bad of [{ disk: 5 }, { disk: 100 }, { disk: '70' }, { disk: 70.5 }, {}]) assert.equal((await t.ask('servers/limits', { id: t.s.id, memory: 90, busy: 90, ...bad })).body.error, 'limit');
  assert.equal((await t.ask('servers/limits', { id: t.s.id, disk: 70, memory: 90, busy: 90 })).status, 200);
  assert.match((await t.ask('overview')).body.problems[0].text, /more than 70% full/);
  await full();
  await t.pass(2 * MIN);
  await full();
  await settle();
  assert.match(t.mail[0].text, /more than 70% full/);
});
