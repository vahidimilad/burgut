import assert from 'node:assert/strict';
import { test } from 'node:test';

import { lastSlot } from '../src/emails.js';
import { DAY, HOUR, make, MIN, service } from './kit.mjs';

const settle = () => new Promise((r) => setImmediate(r));
const BASE = { kinds: { problems: 'now', errors: 'summary', security: 'now', signin: 'now' }, servers: [], summary: { how: 'daily', hours: 6, at: [8], day: 1, zone: 0 }, limit: null };

async function ready() {
  const t = await make(); // the clock starts at 2026-12-21 15:00 UTC, a Monday
  const owner = await t.join('owner@example.com', 'owner');
  await owner.ask('mail/save', { host: 'smtp.example.com', port: 465, user: 'u', password: 'p', from: 'deck@example.com' });
  t.mail.length = 0;
  const s = await t.server(owner.ask, 'Web', ['logs', 'errors']);
  const error = (text) => ({ service: 'maps', shape: text, text, more: [], n: 1, first: t.clock.t - 5000, last: t.clock.t - 1000 });
  const pass = async (ms) => { t.clock.t += ms; await s.report({ services: [service('maps')] }); await t.app.look(); await settle(); await settle(); };
  const ask = async (path, body) => {
    const r = await owner.ask(path, body);
    if (r.status !== 401) return r;
    await owner.ask('login', { response: owner.passkey.use((await owner.ask('login/start')).body.options) });
    return owner.ask(path, body);
  };
  const save = async (more) => { const r = await ask('emails/save', { ...BASE, ...more }); return r; };
  return { ...t, owner, s, error, pass, ask, save };
}

test('summary times: every few hours, daily at set hours, weekly, in the owner’s time zone', () => {
  const at = (iso) => Date.parse(iso);
  assert.equal(lastSlot({ how: 'hours', hours: 6, at: [8], day: 1, zone: 0 }, at('2026-12-21T15:00:00Z')), at('2026-12-21T12:00:00Z'));
  assert.equal(lastSlot({ how: 'daily', hours: 6, at: [8, 18], day: 1, zone: 0 }, at('2026-12-21T15:00:00Z')), at('2026-12-21T08:00:00Z'));
  assert.equal(lastSlot({ how: 'daily', hours: 6, at: [8, 18], day: 1, zone: 0 }, at('2026-12-21T07:00:00Z')), at('2026-12-20T18:00:00Z'));
  // 8:00 in Toronto (UTC-5) is 13:00 UTC
  assert.equal(lastSlot({ how: 'daily', hours: 6, at: [8], day: 1, zone: -300 }, at('2026-12-21T15:00:00Z')), at('2026-12-21T13:00:00Z'));
  // weekly on Wednesday (3): Monday the 21st looks back to the 16th
  assert.equal(lastSlot({ how: 'weekly', hours: 6, at: [9], day: 3, zone: 0 }, at('2026-12-21T15:00:00Z')), at('2026-12-16T09:00:00Z'));
});

test('new installs: errors wait for one daily summary with the list as a text file', async () => {
  const t = await ready();
  const shown = (await t.ask('emails')).body;
  assert.deepEqual(shown.kinds, { problems: 'now', errors: 'summary', security: 'now', signin: 'now' });
  await t.s.report({ services: [service('maps')], errors: [t.error('TypeError: x is undefined'), t.error('Database is locked')] });
  await t.pass(2 * MIN);
  assert.equal(t.mail.length, 0, 'nothing right away: ' + t.mail.map((m) => m.subject).join(' | '));
  assert.equal((await t.ask('emails')).body.waiting, 1);
  await t.pass(16 * HOUR); // 07:02 the next day: not 8:00 yet
  assert.equal(t.mail.filter((m) => m.subject.includes('summary')).length, 0);
  await t.pass(HOUR);      // 08:02
  const got = t.mail.filter((m) => m.subject.includes('summary'));
  assert.equal(got.length, 1);
  assert.equal(got[0].to, 'owner@example.com');
  assert.match(got[0].text, /Errors found in the logs: 1/);
  assert.equal(got[0].attachments.length, 1);
  assert.match(got[0].attachments[0].filename, /^burgut-summary-2026-12-22\.txt$/);
  assert.match(got[0].attachments[0].content, /Errors on Web/);
  assert.ok(!got[0].attachments[0].content.includes('TypeError'), 'still never the text of an error');
  await t.pass(DAY);
  assert.equal(t.mail.filter((m) => m.subject.includes('summary')).length, 1, 'nothing waiting, no empty summary');
  assert.equal((await t.ask('emails')).body.month >= 1, true);
});

test('a kind that is off sends nothing; one server can differ from the rest', async () => {
  const t = await ready();
  assert.equal((await t.save({ kinds: { ...BASE.kinds, errors: 'off' } })).status, 200);
  await t.s.report({ services: [service('maps')], errors: [t.error('Boom')] });
  await t.pass(2 * MIN);
  await t.pass(2 * DAY);
  assert.equal(t.mail.filter((m) => /Errors|summary/.test(m.subject)).length, 0);
  assert.equal((await t.save({ kinds: { ...BASE.kinds, errors: 'off' }, servers: [{ id: t.s.id, errors: 'now' }] })).status, 200);
  assert.equal((await t.ask('emails')).body.servers.find((x) => x.id === t.s.id).errors, 'now');
  await t.s.report({ services: [service('maps')], errors: [t.error('Another one')] });
  await t.pass(16 * MIN);
  assert.equal(t.mail.filter((m) => m.subject.includes('Errors on Web')).length, 1);
});

test('the monthly limit holds alarms back, but not sign-in emails, and they come in the next month’s summary', async () => {
  const t = await ready();
  const used = (await t.ask('emails')).body.month;
  assert.equal((await t.save({ kinds: { ...BASE.kinds, errors: 'now' }, limit: used + 1 })).status, 200);
  await t.s.report({ services: [service('maps')], errors: [t.error('One')] });
  await t.pass(2 * MIN);
  assert.equal(t.mail.filter((m) => m.subject.includes('Errors on Web')).length, 1);
  const state = (await t.ask('emails')).body;
  assert.equal(state.full, true);
  assert.equal((await t.ask('overview')).body.mail, 'limit');
  await t.s.report({ services: [service('maps')], errors: [t.error('Two')] });
  await t.pass(16 * MIN);
  assert.equal(t.mail.filter((m) => m.subject.includes('Errors on Web')).length, 1, 'held back');
  assert.equal((await t.ask('emails')).body.waiting, 1);
  await t.pass(DAY);
  assert.equal(t.mail.filter((m) => m.subject.includes('summary')).length, 0, 'no summary over the limit either');
  await t.pass(12 * DAY); // January: the count starts again
  assert.equal(t.mail.filter((m) => m.subject.includes('summary')).length, 1);
});

test('sign-in emails are on by default; turning them off needs a passkey and switches passwords off', async () => {
  const t = await ready();
  assert.equal((await t.owner.ask('login/start')).body.password, true);
  assert.equal((await t.save({ kinds: { ...BASE.kinds, signin: 'off' } })).status, 200, 'this owner has a passkey');
  assert.equal((await t.owner.ask('login/start')).body.password, false);
  assert.equal((await t.browser('5.5.5.5')('password/login', { email: 'owner@example.com', password: 'whatever-it-is-123' })).body.error, 'no_mail');
});

test('what is typed is checked, and only owners may change it', async () => {
  const t = await ready();
  assert.equal((await t.save({ kinds: { ...BASE.kinds, signin: 'summary' } })).body.error, 'emails_kind');
  assert.equal((await t.save({ summary: { ...BASE.summary, at: [] } })).body.error, 'emails_summary');
  assert.equal((await t.save({ summary: { ...BASE.summary, at: [24] } })).body.error, 'emails_summary');
  assert.equal((await t.save({ limit: 0 })).body.error, 'emails_limit');
  const viewer = await t.join('viewer@example.com', 'viewer');
  assert.notEqual((await viewer.ask('emails/save', BASE)).status, 200);
  assert.notEqual((await viewer.ask('emails')).status, 200);
});
