/**
 * Who may do what. People sign in with a passkey, or when Burgut can send email, with a password and an emailed code
 * (signin.js). Every request is checked here: that it comes from Burgut's own page, the session, the role, and for
 * serious actions a passkey, or a password and code, used in the last minutes.
 */
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';

import { no, ok } from './answers.js';
import { hash, random } from './crypto.js';
import { cleanEmail } from './limits.js';
import { NEEDS } from './roles.js';
import { createSignin } from './signin.js';

const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const IDLE_MS = 30 * MINUTE, LONGEST_MS = 12 * HOUR, FRESH_MS = 5 * MINUTE, INVITE_MS = 48 * HOUR, LOG_MS = 365 * DAY;
const COOKIE = '__Host-burgut';

/** Makes a one-time invitation and returns its token. Also used by bin/deck.js on the server. */
export function makeInvite({ store, keys, now }, { email, role, by = null }) {
  const token = random();
  const find = keys.keyed('staff', email);
  store.run('DELETE FROM invites WHERE email_find = ?', find);
  store.run('INSERT INTO invites (token, email_find, email, role, by, at) VALUES (?, ?, ?, ?, ?, ?)', hash(token), find, keys.seal(email, 'invite'), role, by, now());
  return token;
}

/**
 * After a restore: people removed since then stay removed, and nobody marked removed keeps a passkey or recovery code.
 * `live` is the database that ran until now, when there is one; it is closed here. Says who can come in, and who was kept out.
 */
export function keepOut(s, live) {
  const gone = new Set();
  if (live) {
    try {
      for (const r of live.all('SELECT id FROM staff WHERE gone = 1')) gone.add(r.id);
      // Also who was removed and whose row is gone since, but not who was invited again and is back.
      for (const r of live.all("SELECT about FROM log WHERE what = 'removed someone from the team' AND about NOT IN (SELECT id FROM staff)")) gone.add(r.about);
    } catch {
      // a damaged database is why one restores: then only what the backup says
    } finally {
      live.close();
    }
  }
  const removed = s.all('SELECT * FROM staff WHERE gone = 0').filter((p) => gone.has(p.id));
  s.together(() => {
    for (const p of removed) s.run('UPDATE staff SET gone = 1 WHERE id = ?', p.id);
    for (const table of ['passkeys', 'recovery', 'sign_codes', 'sign_links']) s.run(`DELETE FROM ${table} WHERE staff IN (SELECT id FROM staff WHERE gone = 1)`);
    s.run('UPDATE staff SET password = NULL WHERE gone = 1');
    if (removed.length) s.run('INSERT INTO log (at, what) VALUES (?, ?)', Date.now(), `kept ${removed.length} removed ${removed.length === 1 ? 'person' : 'people'} out after a restore`);
  });
  const staff = s.all("SELECT s.*, (SELECT count(*) FROM passkeys WHERE staff = s.id) keys, (SELECT name FROM roles WHERE id = s.role) role_name FROM staff s WHERE gone = 0 ORDER BY role = 'owner' DESC, added_at");
  return { staff, removed };
}

/** 16 letters and numbers, without ones that look alike. */
const LETTERS = 'ABCDEFGHJKMNPQRSTVWXYZ23456789';
const recoveryCode = () => {
  let out = '';
  while (out.length < 16) for (const b of Buffer.from(random(24), 'base64url')) if (b < 240 && out.length < 16) out += LETTERS[b % 30];
  return out.match(/.{4}/g).join('-');
};
const plainCode = (text) => (typeof text === 'string' ? text : '').toUpperCase().replace(/[^A-Z0-9]/g, '');

/** `tell(subject, text)` emails the owners. `more` are the routes of the other parts, with the same rules. */
/** `mail` is { ready(), send(to, subject, text) }. */
export function createAccess({ store, keys, now, origin, allow, nonces, tell, roles, mail, more }) {
  const rpID = new URL(origin).hostname;
  const staffEmail = (s) => keys.open(s.email, `staff:${s.id}`);
  const nameOf = (id) => {
    const s = store.get('SELECT * FROM staff WHERE id = ?', id);
    return s ? staffEmail(s) : 'Someone removed';
  };
  const note = (staff, what, about = null) => store.run('INSERT INTO log (at, staff, what, about) VALUES (?, ?, ?, ?)', now(), staff, what, about);

  // ---- Passkeys ----

  const expected = (use) => (given) => nonces.take(use, Buffer.from(given, 'base64url').toString('utf8'));
  const askPasskey = (use) => generateAuthenticationOptions({ rpID, userVerification: 'required', challenge: nonces.make(use) });

  /** The passkey row of a right answer, or null. */
  async function provePasskey(use, response) {
    const key = typeof response?.id === 'string' && store.get('SELECT p.* FROM passkeys p JOIN staff s ON s.id = p.staff WHERE p.id = ? AND s.gone = 0', response.id);
    if (!key) return null;
    try {
      const r = await verifyAuthenticationResponse({
        response, expectedChallenge: expected(use), expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: key.id, publicKey: new Uint8Array(key.public_key), counter: key.counter },
      });
      if (!r.verified) return null;
      // Nothing changed means the passkey was removed while it was being checked.
      return store.run('UPDATE passkeys SET counter = ?, used_at = ? WHERE id = ?', r.authenticationInfo.newCounter, now(), key.id) ? key : null;
    } catch {
      return null;
    }
  }

  const askNewPasskey = (use, staffId, email) => generateRegistrationOptions({
    rpName: 'Burgut', rpID, userName: email, userID: new Uint8Array(Buffer.from(staffId)), challenge: nonces.make(use), attestationType: 'none',
    // An invitation takes the place of all old passkeys, so the same device may make a new one.
    excludeCredentials: use.startsWith('invite') ? [] : store.all('SELECT id FROM passkeys WHERE staff = ?', staffId),
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  });
  async function readNewPasskey(use, response) {
    try {
      const r = await verifyRegistrationResponse({ response, expectedChallenge: expected(use), expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true });
      const credential = r.verified ? r.registrationInfo.credential : null;
      return credential && !store.get('SELECT 1 x FROM passkeys WHERE id = ?', credential.id) ? credential : null;
    } catch {
      return null;
    }
  }
  const savePasskey = (staff, credential, label) => store.run('INSERT INTO passkeys (id, staff, public_key, counter, label, added_at, used_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    credential.id, staff, credential.publicKey, credential.counter, typeof label === 'string' && label.trim() ? label.trim().slice(0, 40) : 'Passkey', now(), now());

  // ---- Sessions ----

  const cookie = (value, seconds) => `${COOKIE}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; Secure; SameSite=Strict`;
  function start(staff, limited = 0) {
    const key = random();
    store.run('INSERT INTO staff_sessions (id, staff, made_at, used_at, fresh_at, limited) VALUES (?, ?, ?, ?, ?, ?)', hash(key), staff, now(), now(), limited ? 0 : now(), limited);
    return cookie(key, LONGEST_MS / 1000);
  }
  function session(header, quiet) {
    const key = new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{43})(?:;|$)`).exec(header ?? '')?.[1];
    const s = key && store.get('SELECT x.*, s.role, s.email, s.email_find, s.alarms, s.password IS NOT NULL has_password FROM staff_sessions x JOIN staff s ON s.id = x.staff WHERE x.id = ? AND s.gone = 0', hash(key));
    if (!s) return null;
    if (now() - s.used_at > IDLE_MS || now() - s.made_at > LONGEST_MS) {
      store.run('DELETE FROM staff_sessions WHERE id = ?', s.id);
      return null;
    }
    // A page left open asks by itself ("quiet"); that does not count as someone being there.
    if (!quiet) store.run('UPDATE staff_sessions SET used_at = ? WHERE id = ?', now(), s.id);
    const grant = roles.grant(s.role);
    return { ...s, owner: grant.owner, grant, may: (area, act, where) => roles.may(grant, area, act, where) };
  }
  const myEmail = (s) => keys.open(s.email, `staff:${s.staff}`);
  const me = (_, s) => ok({
    email: myEmail(s), role: s.role, limited: !!s.limited, roleName: roles.nameOf(s.role), rights: s.grant.rights, servers: s.grant.servers, apps: s.grant.apps, alarms: !!s.alarms,
    password: !!s.has_password, passkeys: store.get('SELECT count(*) n FROM passkeys WHERE staff = ?', s.staff).n, mail: mail.ready(),
  });
  /** Every way in ends for this person: passkeys, recovery codes, sessions, the password, and codes and links by email. */
  const clear = (staff) => {
    for (const table of ['passkeys', 'recovery', 'staff_sessions', 'sign_codes', 'sign_links']) store.run(`DELETE FROM ${table} WHERE staff = ?`, staff);
    store.run('UPDATE staff SET password = NULL WHERE id = ?', staff);
  };

  // ---- Before signing in ----

  async function enter({ response }) {
    const key = await provePasskey('login', response);
    if (!key) return no(401, 'passkey');
    note(key.staff, 'signed in');
    return { ...ok(), cookie: start(key.staff) };
  }

  function recover({ code }) {
    const row = store.get('SELECT r.* FROM recovery r JOIN staff s ON s.id = r.staff WHERE r.code = ? AND s.gone = 0', hash(plainCode(code)));
    if (!row) return no(401, 'recovery');
    store.run('DELETE FROM recovery WHERE code = ?', row.code);
    note(row.staff, 'used a recovery code');
    void tell('A recovery code was used', 'Someone signed in to Burgut with a recovery code. If it was not one of you, remove that person from the team right away and invite them again.');
    return { ...ok(), cookie: start(row.staff, 1) };
  }

  const invited = (token) => {
    const i = typeof token === 'string' ? store.get('SELECT * FROM invites WHERE token = ?', hash(token)) : null;
    return i && now() - i.at <= INVITE_MS ? { ...i, plain: keys.open(i.email, 'invite') } : null;
  };
  async function inviteStart({ token }) {
    const i = invited(token);
    if (!i) return no(410, 'invite');
    const known = store.get('SELECT * FROM staff WHERE email_find = ?', i.email_find);
    return ok({ email: i.plain, role: i.role, roleName: roles.nameOf(i.role), password: mail.ready(), options: await askNewPasskey(`invite ${i.token}`, known?.id ?? random(16), i.plain) });
  }
  function newCodes(staff) {
    store.run('DELETE FROM recovery WHERE staff = ?', staff);
    const codes = Array.from({ length: 8 }, recoveryCode);
    for (const c of codes) store.run('INSERT INTO recovery (code, staff) VALUES (?, ?)', hash(plainCode(c)), staff);
    return codes;
  }
  async function inviteTake({ token, response, label }) {
    const before = invited(token);
    if (!before) return no(410, 'invite');
    const credential = await readNewPasskey(`invite ${before.token}`, response);
    if (!credential) return no(400, 'passkey');
    return join(token, (id) => savePasskey(id, credential, label));
  }
  /** Takes the invitation and lets the person in; `way(id)` saves their passkey or password. */
  function join(token, way) {
    return store.together(() => {
      const i = invited(token); // again: another request may have used it meanwhile
      if (!i) return no(410, 'invite');
      store.run('DELETE FROM invites WHERE token = ?', i.token);
      const known = store.get('SELECT * FROM staff WHERE email_find = ?', i.email_find);
      const id = known?.id ?? random(16);
      if (known) {
        // Someone who lost their way in: whoever holds the old passkeys or password is out.
        clear(id);
        store.run('UPDATE staff SET gone = 0, role = ? WHERE id = ?', i.role, id);
      } else store.run('INSERT INTO staff (id, email_find, email, role, added_at) VALUES (?, ?, ?, ?, ?)', id, i.email_find, keys.seal(i.plain, `staff:${id}`), i.role, now());
      way(id);
      note(id, 'joined with an invitation');
      return { ...ok({ ok: true, codes: i.role === 'owner' ? newCodes(id) : [] }), cookie: start(id) };
    });
  }

  // ---- The team, and one's own sign-in ----

  /** Whether `s` may give or take away this role: not more than they hold, and only owners make or touch owners. */
  const mine = (role, s) => roles.within(roles.grant(role), s.grant);
  const team = (_, s) => ok({
    staff: store.all('SELECT s.*, (SELECT count(*) FROM passkeys WHERE staff = s.id) keys FROM staff s WHERE gone = 0 ORDER BY added_at').map((p) => ({ id: p.id, email: staffEmail(p), role: p.role, roleName: roles.nameOf(p.role), addedAt: p.added_at, passkeys: p.keys, password: !!p.password, mine: p.id !== s.staff && mine(p.role, s) })),
    invites: store.all('SELECT * FROM invites WHERE at > ? ORDER BY at', now() - INVITE_MS).map((i) => ({ id: i.token, email: keys.open(i.email, 'invite'), role: i.role, roleName: roles.nameOf(i.role), until: i.at + INVITE_MS, mine: mine(i.role, s) })),
    log: store.all('SELECT * FROM log ORDER BY id DESC LIMIT 100').map((l) => ({ id: l.id, at: l.at, who: l.staff ? nameOf(l.staff) : 'On the server', what: l.what, where: l.about && store.get('SELECT name FROM servers WHERE id = ? UNION ALL SELECT name FROM sites WHERE id = ? UNION ALL SELECT s.name FROM apps a JOIN servers s ON s.id = a.server WHERE a.id = ?', l.about, l.about, l.about)?.name })),
  });
  function invite({ email: typed, role }, s) {
    const email = cleanEmail(typed);
    if (!email) return no(400, 'email');
    if (typeof role !== 'string' || !roles.exists(role)) return no(400, 'role');
    if (!mine(role, s)) return no(403, 'more_than_yours');
    if (store.get('SELECT 1 x FROM staff WHERE email_find = ? AND gone = 0', keys.keyed('staff', email))) return no(409, 'member');
    const token = store.together(() => makeInvite({ store, keys, now }, { email, role, by: s.staff }));
    note(s.staff, role === 'owner' ? 'invited an owner' : `invited someone as ${roles.nameOf(role)}`);
    return ok({ link: `${origin}/#invite=${token}` });
  }
  function uninvite({ id }, s) {
    const i = store.get('SELECT * FROM invites WHERE token = ?', String(id));
    if (!i) return no(404, 'gone');
    if (!mine(i.role, s)) return no(403, 'more_than_yours');
    store.run('DELETE FROM invites WHERE token = ?', i.token);
    note(s.staff, 'took back an invitation');
    return ok();
  }
  function dismiss({ id }, s) {
    if (id === s.staff) return no(409, 'yourself');
    const p = store.get('SELECT * FROM staff WHERE id = ? AND gone = 0', String(id));
    if (!p) return no(404, 'gone');
    if (!mine(p.role, s)) return no(403, 'more_than_yours');
    return store.together(() => {
      if (!store.run('UPDATE staff SET gone = 1 WHERE id = ? AND gone = 0', String(id))) return no(404, 'gone');
      clear(String(id));
      store.run('DELETE FROM invites WHERE by = ?', String(id)); // no way back through an invitation made earlier
      note(s.staff, 'removed someone from the team', String(id));
      return ok();
    });
  }

  /** Gives someone another role. Owners stay owners: to change that, remove them and invite them again. */
  function setRole({ id, role }, s) {
    if (id === s.staff) return no(409, 'yourself');
    const p = store.get('SELECT * FROM staff WHERE id = ? AND gone = 0', String(id));
    if (!p) return no(404, 'gone');
    if (p.role === 'owner' || role === 'owner') return no(409, 'owner');
    if (typeof role !== 'string' || !roles.exists(role)) return no(400, 'role');
    if (!mine(p.role, s) || !mine(role, s)) return no(403, 'more_than_yours');
    if (p.role === role) return ok();
    store.together(() => {
      store.run('UPDATE staff SET role = ? WHERE id = ?', role, p.id);
      note(s.staff, `gave someone the role ${roles.nameOf(role)}`, p.id);
    });
    return ok();
  }
  function alarms({ on }, s) {
    if (typeof on !== 'boolean') return no(400, 'alarms');
    store.run('UPDATE staff SET alarms = ? WHERE id = ?', on ? 1 : 0, s.staff);
    note(s.staff, on ? 'turned alarm emails on' : 'turned alarm emails off');
    return ok();
  }

  const myKeys = (_, s) => ok({
    passkeys: store.all('SELECT id, label, added_at AS addedAt, used_at AS usedAt FROM passkeys WHERE staff = ? ORDER BY added_at', s.staff),
    codes: store.get('SELECT count(*) n FROM recovery WHERE staff = ?', s.staff).n,
    role: s.role,
  });
  async function addKey({ response, label }, s) {
    const credential = await readNewPasskey(`add ${s.id}`, response);
    if (!credential) return no(400, 'passkey');
    return store.together(() => {
      if (!store.get('SELECT 1 x FROM staff_sessions WHERE id = ?', s.id)) return no(401, 'signed_out'); // removed meanwhile
      savePasskey(s.staff, credential, label);
      store.run('UPDATE staff_sessions SET limited = 0, fresh_at = ? WHERE id = ?', now(), s.id);
      note(s.staff, 'added a passkey');
      return ok();
    });
  }
  function dropKey({ id }, s) {
    if (store.get('SELECT count(*) n FROM passkeys WHERE staff = ?', s.staff).n < 2 && !s.has_password) return no(409, 'last_passkey');
    if (!store.run('DELETE FROM passkeys WHERE id = ? AND staff = ?', String(id), s.staff)) return no(404, 'gone');
    // A passkey is often removed because its device was lost: whoever is signed in elsewhere is out.
    store.run('DELETE FROM staff_sessions WHERE staff = ? AND id <> ?', s.staff, s.id);
    note(s.staff, 'removed a passkey');
    return ok();
  }
  async function again({ response }, s) {
    const key = await provePasskey(`again ${s.id}`, response);
    if (key?.staff !== s.staff) return no(401, 'passkey');
    store.run('UPDATE staff_sessions SET fresh_at = ? WHERE id = ?', now(), s.id);
    return ok();
  }
  const leave = (all) => (_, s) => {
    store.run(`DELETE FROM staff_sessions WHERE ${all ? 'staff' : 'id'} = ?`, all ? s.staff : s.id);
    if (all) note(s.staff, 'signed out everywhere');
    return { ...ok(), cookie: cookie('', 0) };
  };

  /** Runs a step and writes it in the log when it worked. */
  const logged = (run, what) => (body, s) => {
    const r = run(body, s);
    const text = typeof what === 'function' ? what(body) : what;
    const about = typeof body.id === 'string' ? body.id : null;
    const last = store.get('SELECT what, about FROM log WHERE staff = ? ORDER BY id DESC LIMIT 1', s.staff);
    const same = last?.what === text && last.about === about; // a page drawn again is not a new action
    if (r.status === 200 && text && !same) note(s.staff, text, about);
    return r;
  };

  const signin = createSignin({
    store, keys, now, origin, allow, mail, note, start, staffEmail, clear, mine: (role, s) => mine(role, s),
    makeInvite: (what) => makeInvite({ store, keys, now }, what),
  });
  const OPEN = {
    'login/start': async () => ok({ options: await askPasskey('login'), password: mail.ready() }),
    login: enter,
    recover,
    'invite/start': inviteStart,
    invite: inviteTake,
    'invite/password': signin.joinWith(invited, join),
    ...signin.OPEN,
  };
  /** who: "limited" also after a recovery code, "all" staff, "owner". fresh: a passkey in the last five minutes. */
  const ROUTES = {
    me: { who: 'limited', run: me },
    leave: { who: 'limited', run: leave(false) },
    'keys/start': { who: 'limited', fresh: true, run: async (_, s) => ok({ options: await askNewPasskey(`add ${s.id}`, s.staff, myEmail(s)) }) },
    'keys/add': { who: 'limited', fresh: true, run: addKey },
    keys: { who: 'all', run: myKeys },
    'keys/remove': { who: 'all', fresh: true, run: dropKey },
    'again/start': { who: 'all', run: async (_, s) => ok({ options: await askPasskey(`again ${s.id}`) }) },
    again: { who: 'all', run: again },
    'leave-all': { who: 'all', run: leave(true) },
    'me/alarms': { who: 'all', run: alarms },
    codes: { who: 'owner', fresh: true, run: logged((_, s) => ok({ codes: store.together(() => newCodes(s.staff)) }), 'made new recovery codes') },
    team: { who: 'all', run: team },
    'team/invite': { who: 'all', fresh: true, run: invite },
    'team/uninvite': { who: 'all', run: uninvite },
    'team/remove': { who: 'all', fresh: true, run: dismiss },
    'team/role': { who: 'all', fresh: true, run: setRole },
    ...signin.ROUTES,
    ...roles.routes,
    ...more,
  };

  /** `path` is what comes after /api/. */
  async function handle({ path, from, cookies, body, net }) {
    if (from !== origin) return no(403, 'origin');
    if (Object.hasOwn(OPEN, path)) return allow(`open ${net}`, 30, 10 * MINUTE) ? OPEN[path](body, net) : no(429, 'wait');
    if (!Object.hasOwn(ROUTES, path)) return no(404, 'not_found');
    const route = ROUTES[path];
    const s = session(cookies, body.quiet === true || route.quiet === true);
    if (!s) return no(401, 'signed_out');
    if (s.limited && route.who !== 'limited') return no(403, 'add_passkey');
    const need = Object.hasOwn(NEEDS, path) ? NEEDS[path](body) : null;
    if (need) {
      const any = Array.isArray(need[0]) ? need : [need];
      // First whether the area and act are theirs at all; then whether the place is: one outside it is not shown to exist.
      if (!any.some(([area, act]) => s.may(area, act))) return no(403, 'role');
      if (!any.some(([area, act, where]) => s.may(area, act, where))) return no(404, 'gone');
    } else if (route.who === 'owner' && !s.owner) return no(403, 'role');
    if (route.fresh && !s.limited && now() - s.fresh_at > FRESH_MS) return no(403, 'fresh');
    return route.run(body, s);
  }

  function tidy() {
    const t = now();
    store.run('DELETE FROM staff_sessions WHERE used_at < ? OR made_at < ?', t - IDLE_MS, t - LONGEST_MS);
    store.run('DELETE FROM invites WHERE at < ?', t - INVITE_MS);
    store.run('DELETE FROM sign_codes WHERE at < ?', t - HOUR);
    store.run('DELETE FROM sign_links WHERE at < ?', t - DAY);
    store.run('DELETE FROM log WHERE at < ?', t - LOG_MS);
    store.run('DELETE FROM staff WHERE gone = 1 AND id NOT IN (SELECT staff FROM log WHERE staff IS NOT NULL)');
  }
  const owners = () => store.all("SELECT * FROM staff WHERE gone = 0 AND role = 'owner'").map(staffEmail);
  /** Who gets an alarm about `about` (a server, website or app id, or "burgut" for Burgut itself) from `area`. */
  function recipients({ area, about }) {
    const kind = store.get("SELECT 'server' k FROM servers WHERE id = ? UNION ALL SELECT 'site' FROM sites WHERE id = ? UNION ALL SELECT 'app' FROM apps WHERE id = ?", about, about, about)?.k;
    const [a, where] = about === 'burgut' ? ['settings', null] : kind === 'server' ? [area, { server: about }] : kind === 'app' ? [area === 'alarms' ? 'apps' : area, { app: about }] : ['alarms', null];
    return store.all('SELECT * FROM staff WHERE gone = 0 AND alarms = 1').filter((p) => roles.may(roles.grant(p.role), a, 'read', where)).map(staffEmail);
  }
  const known = (path) => Object.hasOwn(OPEN, path) || Object.hasOwn(ROUTES, path);
  /** Without counting as someone being there. */
  const isOwner = (cookies) => session(cookies, true)?.role === 'owner';
  /** Whether the step may be big: only for who may do it. */
  const mayBig = (cookies, path) => {
    const s = session(cookies, true), need = s && Object.hasOwn(NEEDS, path) ? NEEDS[path]({}) : null;
    return !!s && (s.owner || (!!need && !Array.isArray(need[0]) && (s.may(need[0], 'add') || s.may(need[0], 'edit'))));
  };
  const isStaff = (cookies) => !!session(cookies, true);
  return { handle, tidy, known, isOwner, isStaff, mayBig, owners, recipients, note, logged, askPasskey, provePasskey, myEmail };
}
