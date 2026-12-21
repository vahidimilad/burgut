import assert from 'node:assert/strict';
import { test } from 'node:test';

import { weakness } from '../src/passwords.js';
import { make, MIN } from './kit.mjs';

const GOOD = 'tall-green-river-87';
const settle = () => new Promise((r) => setImmediate(r));
const MAIL = { host: 'smtp.example.com', port: 465, user: 'u', password: 'p', from: 'deck@example.com' };

async function ready({ mail = true } = {}) {
  const t = await make();
  const owner = await t.join('owner@example.com', 'owner');
  if (mail) assert.equal((await owner.ask('mail/save', MAIL)).status, 200);
  const last = (to) => [...t.mail].reverse().find((m) => m.to === to);
  const codeFor = (to) => /is (\d{6})/.exec(last(to)?.text ?? '')?.[1];
  const linkIn = (to, kind) => new RegExp(`#${kind}=([\\w-]{43})`).exec(last(to)?.text ?? '')?.[1];
  /** Signs in from a new browser with the password and the code from the email. */
  const signIn = async (email, password, ip) => {
    const ask = t.browser(ip);
    const r = await ask('password/login', { email, password });
    if (r.status !== 200) return { ask, r };
    return { ask, r: await ask('password/code', { ticket: r.body.ticket, code: codeFor(email) }) };
  };
  return { ...t, owner, last, codeFor, linkIn, signIn };
}

test('what counts as a weak password', () => {
  for (const p of ['short-one', 'password1234', 'Password123!', 'P@ssw0rd2026!', 'qwertyuiop12', '123456789012', 'aaaaaaaaaaaaaa', 'abcabcabcabc', 'letmein-2026!!', 'burgut123456']) assert.ok(weakness(p, 'x@example.com'), p);
  assert.equal(weakness('jane.doesmith99', 'jane.doesmith@example.com'), 'password_email');
  for (const p of [GOOD, 'correct horse battery staple', 'Kj8#mQ2!xLp9']) assert.equal(weakness(p, 'owner@example.com'), null, p);
});

test('without email, there are no passwords', async () => {
  const t = await ready({ mail: false });
  assert.equal((await t.browser()('login/start')).body.password, false);
  assert.equal((await t.browser()('password/login', { email: 'owner@example.com', password: GOOD })).body.error, 'no_mail');
  assert.equal((await t.browser()('password/forgot', { email: 'owner@example.com' })).body.error, 'no_mail');
  assert.equal((await t.owner.ask('me/password', { password: GOOD })).body.error, 'no_mail');
});

test('a password, then the emailed code; wrong and old codes do not work', async () => {
  const t = await ready();
  assert.equal((await t.owner.ask('me/password', { password: 'password1234' })).body.error, 'password_common');
  assert.equal((await t.owner.ask('me/password', { password: GOOD })).status, 200);
  assert.equal((await t.owner.ask('me')).body.password, true);
  assert.equal((await t.browser()('login/start')).body.password, true);

  // A wrong password and an unknown address get the same answer, and no email goes out.
  const before = t.mail.length;
  const wrong = await t.browser('3.3.3.3')('password/login', { email: 'owner@example.com', password: 'not-the-right-one' });
  const nobody = await t.browser('3.3.3.4')('password/login', { email: 'nobody@example.com', password: GOOD });
  assert.deepEqual([wrong.status, wrong.body], [401, { error: 'password' }]);
  assert.deepEqual([nobody.status, nobody.body], [401, { error: 'password' }]);
  assert.equal(t.mail.length, before);

  // Five tries for one code, then it is gone, even the right one.
  const ask = t.browser('4.4.4.4');
  const { ticket } = (await ask('password/login', { email: 'owner@example.com', password: GOOD })).body;
  const code = t.codeFor('owner@example.com');
  assert.match(code, /^\d{6}$/);
  const other = code === '000000' ? '111111' : '000000';
  for (let i = 0; i < 4; i += 1) assert.equal((await ask('password/code', { ticket, code: other })).body.error, 'code');
  assert.equal((await ask('password/code', { ticket, code: other })).body.error, 'code_old');
  assert.equal((await ask('password/code', { ticket, code })).body.error, 'code_old');

  // Ten minutes.
  const late = t.browser('5.5.5.5');
  const second = (await late('password/login', { email: 'owner@example.com', password: GOOD })).body.ticket;
  t.clock.t += 11 * MIN;
  assert.equal((await late('password/code', { ticket: second, code: t.codeFor('owner@example.com') })).body.error, 'code_old');

  // The right code, in time, once.
  const { ask: inside, r } = await t.signIn('owner@example.com', GOOD, '6.6.6.6');
  assert.equal(r.status, 200);
  assert.equal((await inside('me')).body.email, 'owner@example.com');
  assert.ok((await t.owner.ask('team')).body.log.some((l) => l.what === 'signed in with a password'));
});

test('too many tries wait, per account and per network', async () => {
  const t = await ready();
  await t.owner.ask('me/password', { password: GOOD });
  for (let i = 0; i < 10; i += 1) assert.equal((await t.browser(`7.7.7.${i}`)('password/login', { email: 'owner@example.com', password: `wrong-guess-${i}xyz` })).body.error, 'password');
  assert.equal((await t.browser('7.7.8.1')('password/login', { email: 'owner@example.com', password: GOOD })).body.error, 'wait', 'the account waits, from anywhere');
  const net = t.browser('8.8.8.8');
  for (let i = 0; i < 20; i += 1) assert.equal((await net('password/login', { email: `p${i}@example.com`, password: GOOD })).body.error, 'password');
  assert.equal((await net('password/login', { email: 'p99@example.com', password: GOOD })).body.error, 'wait', 'one network waits for all addresses');
  t.clock.t += 16 * MIN;
  assert.equal((await t.signIn('owner@example.com', GOOD, '7.7.8.2')).r.status, 200);
});

test('a forgotten password: the same answer for everyone, a link that works once for 30 minutes', async () => {
  const t = await ready();
  const dev = await t.join('dev@example.com', 'viewer');
  const before = t.mail.length;
  const known = await t.browser()('password/forgot', { email: 'dev@example.com' });
  const unknown = await t.browser()('password/forgot', { email: 'stranger@example.com' });
  assert.deepEqual([known.status, known.body], [unknown.status, unknown.body]);
  await settle();
  assert.equal(t.mail.length, before + 1, 'only the known address gets an email');
  const token = t.linkIn('dev@example.com', 'reset');
  assert.ok(token);

  const page = t.browser();
  assert.equal((await page('password/reset/start', { token })).body.email, 'dev@example.com');
  assert.equal((await page('password/reset', { token, password: 'dev@example.com1' })).body.error, 'password_email');
  assert.equal((await page('password/reset', { token, password: GOOD })).status, 200);
  assert.equal((await dev.ask('me')).body.error, 'signed_out', 'every session ended');
  assert.equal((await page('password/reset', { token, password: GOOD })).body.error, 'link', 'once');
  await settle();
  assert.match(t.last('dev@example.com').subject, /password was changed/);
  assert.equal((await t.signIn('dev@example.com', GOOD, '9.1.1.1')).r.status, 200);

  await t.browser()('password/forgot', { email: 'dev@example.com' });
  const old = t.linkIn('dev@example.com', 'reset');
  t.clock.t += 31 * MIN;
  assert.equal((await t.browser()('password/reset', { token: old, password: GOOD })).body.error, 'link', '30 minutes');
});

test('a serious step takes a password and code as well as a passkey', async () => {
  const t = await ready();
  await t.owner.ask('me/password', { password: GOOD });
  const { ask } = await t.signIn('owner@example.com', GOOD, '9.2.2.2');
  t.clock.t += 6 * MIN;
  assert.equal((await ask('team/invite', { email: 'a@example.com', role: 'viewer' })).body.error, 'fresh');
  assert.equal((await ask('again/password', { password: 'not-it-at-all' })).body.error, 'password');
  const { ticket } = (await ask('again/password', { password: GOOD })).body;
  assert.equal((await ask('again/code', { ticket, code: 'nope' })).body.error, 'code');
  // A code for another session does not count here.
  const elsewhere = (await t.owner.ask('again/password', { password: GOOD })).body.ticket;
  assert.equal((await ask('again/code', { ticket: elsewhere, code: t.codeFor('owner@example.com') })).body.error, 'code_old');
  const mine = (await ask('again/password', { password: GOOD })).body.ticket;
  assert.equal((await ask('again/code', { ticket: mine, code: t.codeFor('owner@example.com') })).status, 200);
  assert.equal((await ask('team/invite', { email: 'a@example.com', role: 'viewer' })).status, 200);
  // Without a password, only a passkey.
  const viewer = await t.join('v@example.com', 'viewer');
  assert.equal((await viewer.ask('again/password', { password: GOOD })).body.error, 'no_password');
});

test('joining with a password, and the last passkey or password stays', async () => {
  const t = await ready();
  const token = (await t.owner.ask('team/invite', { email: 'new@example.com', role: 'viewer' })).body.link.split('=')[1];
  const ask = t.browser();
  assert.equal((await ask('invite/start', { token })).body.password, true);
  assert.equal((await ask('invite/password', { token, password: '123456789012' })).body.error, 'password_common');
  assert.equal((await ask('invite/password', { token, password: GOOD })).status, 200);
  assert.deepEqual([(await ask('me')).body.password, (await ask('me')).body.passkeys], [true, 0]);
  assert.equal((await ask('invite/password', { token, password: GOOD })).body.error, 'invite');
  assert.equal((await ask('me/password/remove')).body.error, 'last_way');
  // An owner with a password may remove the last passkey.
  await t.owner.ask('me/password', { password: GOOD });
  const keys = (await t.owner.ask('keys')).body.passkeys;
  assert.equal((await t.owner.ask('keys/remove', { id: keys[0].id })).status, 200);
});

test('a new email address counts once its link is opened by the same person', async () => {
  const t = await ready();
  await t.owner.ask('me/password', { password: GOOD });
  const other = await t.signIn('owner@example.com', GOOD, '9.3.3.3');
  const viewer = await t.join('v@example.com', 'viewer');
  // An address already on the team: the same answer as any other, and only that address hears of it, with no link.
  assert.equal((await t.owner.ask('me/email', { email: 'v@example.com' })).status, 200);
  assert.match(t.last('v@example.com').subject, /already in use/);
  assert.equal(t.linkIn('v@example.com', 'email'), undefined);
  assert.equal((await t.owner.ask('me/email', { email: 'Owner@Example.com' })).body.error, 'same_email');
  assert.equal((await t.owner.ask('me/email', { email: 'boss@example.org' })).status, 200);
  await settle();
  const token = t.linkIn('boss@example.org', 'email');
  assert.ok(token);
  assert.match(t.last('owner@example.com').text, /b•••@example\.org/, 'the old address hears of it');
  assert.equal((await viewer.ask('email/confirm', { token })).body.error, 'not_yours');
  assert.equal((await t.owner.ask('email/confirm', { token })).body.email, 'boss@example.org');
  assert.equal((await t.owner.ask('me')).body.email, 'boss@example.org');
  assert.equal((await other.ask('me')).body.error, 'signed_out', 'other sessions end');
  assert.equal((await t.owner.ask('email/confirm', { token })).body.error, 'link', 'once');
  assert.equal((await t.signIn('boss@example.org', GOOD, '9.3.3.4')).r.status, 200);
  assert.equal((await t.signIn('owner@example.com', GOOD, '9.3.3.5')).r.body.error, 'password');
  await settle();
  assert.match(t.last('owner@example.com').subject, /email address was changed/);
});

test('resetting someone’s sign-in: only within one’s own role, and every way in ends', async () => {
  const t = await ready();
  const lead = (await t.owner.ask('roles/save', { name: 'Lead', rights: { team: ['read', 'edit'], servers: ['read'] }, servers: 'all', apps: 'all' })).body.id;
  const helper = (await t.owner.ask('roles/save', { name: 'Helper', rights: { servers: ['read'] }, servers: 'all', apps: 'all' })).body.id;
  const watcher = (await t.owner.ask('roles/save', { name: 'Watcher', rights: { team: ['read'] }, servers: 'all', apps: 'all' })).body.id;
  const l = await t.join('lead@example.com', lead), h = await t.join('helper@example.com', helper), w = await t.join('w@example.com', watcher);
  await h.ask('me/password', { password: GOOD });
  const ids = Object.fromEntries((await t.owner.ask('team')).body.staff.map((p) => [p.email, p.id]));

  assert.equal((await w.ask('team/reset', { id: ids['helper@example.com'] })).body.error, 'role');
  assert.equal((await l.ask('team/reset', { id: ids['owner@example.com'] })).body.error, 'more_than_yours');
  assert.equal((await l.ask('team/reset', { id: ids['lead@example.com'] })).body.error, 'yourself');
  const r = await l.ask('team/reset', { id: ids['helper@example.com'] });
  assert.equal(r.status, 200);
  assert.equal(r.body.emailed, true);
  assert.equal((await h.ask('me')).body.error, 'signed_out');
  assert.equal((await t.signIn('helper@example.com', GOOD, '9.4.4.4')).r.body.error, 'password', 'the password is gone');
  await settle();
  const token = t.linkIn('helper@example.com', 'invite');
  assert.ok(token);
  assert.equal(r.body.link, undefined, 'who resets does not get their way in when it was emailed');
  assert.equal((await t.browser()('invite/start', { token })).body.roleName, 'Helper', 'back with the same role');
  assert.ok((await t.owner.ask('team')).body.log.some((x) => x.what === 'reset someone’s sign-in'));
  // An owner may reset another owner.
  const second = await t.join('o2@example.com', 'owner');
  const o2 = (await t.owner.ask('team')).body.staff.find((p) => p.email === 'o2@example.com').id;
  assert.equal((await t.owner.ask('team/reset', { id: o2 })).status, 200);
  assert.equal((await second.ask('me')).body.error, 'signed_out');
});

test('an address waiting in an invitation cannot be moved to: its holder would come in as that person', async () => {
  const t = await ready();
  const lead = (await t.owner.ask('roles/save', { name: 'Lead', rights: { team: ['read', 'add'], servers: ['read'] }, servers: 'all', apps: 'all' })).body.id;
  const small = (await t.owner.ask('roles/save', { name: 'Small', rights: { servers: ['read'] }, servers: 'all', apps: 'all' })).body.id;
  const l = await t.join('lead@example.com', lead);
  const invite = (await l.ask('team/invite', { email: 'trap@example.com', role: small })).body.link.split('=')[1];
  // The owner moves there: asked before, or the invitation made between asking and opening the link.
  assert.equal((await t.owner.ask('me/email', { email: 'trap@example.com' })).status, 200);
  assert.equal(t.linkIn('trap@example.com', 'email'), undefined);
  assert.equal((await t.owner.ask('me/email', { email: 'later@example.com' })).status, 200);
  await settle();
  const token = t.linkIn('later@example.com', 'email');
  await l.ask('team/invite', { email: 'later@example.com', role: small });
  assert.equal((await t.owner.ask('email/confirm', { token })).body.error, 'email_taken');
  assert.equal((await t.owner.ask('me')).body.role, 'owner');
  // And the invitation itself only makes a new person.
  const j = await t.browser()('invite/password', { token: invite, password: GOOD });
  assert.equal(j.status, 200);
  assert.equal((await t.owner.ask('me')).body.email, 'owner@example.com', 'the owner is still in');
});

test('forgot password answers alike, and does its work after answering', async () => {
  const t = await ready();
  const before = t.mail.length;
  const known = await t.browser('5.5.5.5')('password/forgot', { email: 'owner@example.com' });
  const nobody = await t.browser('5.5.5.6')('password/forgot', { email: 'nobody@example.com' });
  assert.deepEqual([known.status, known.body], [nobody.status, nobody.body]);
  assert.equal(t.store.get("SELECT count(*) n FROM sign_links WHERE use = 'password'").n, 0, 'nothing done before the answer');
  await settle();
  await settle();
  assert.equal(t.store.get("SELECT count(*) n FROM sign_links WHERE use = 'password'").n, 1);
  assert.equal(t.mail.length, before + 1);
});

test('a forgot-password link stops working once a new password is set another way', async () => {
  const t = await ready();
  await t.owner.ask('me/password', { password: GOOD });
  await t.browser('6.6.6.6')('password/forgot', { email: 'owner@example.com' });
  await settle();
  await settle();
  const token = t.linkIn('owner@example.com', 'reset');
  assert.ok(token);
  assert.equal((await t.owner.ask('me/password', { password: 'another-long-river-55' })).status, 200);
  assert.equal((await t.browser('6.6.6.7')('password/reset', { token, password: 'third-long-river-66' })).body.error, 'link');
});
