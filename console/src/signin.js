/**
 * Signing in with a password and a code sent by email, a forgotten password, a new email address, and starting someone's
 * sign-in over. All of it only works when Burgut can send email: without that, people use passkeys only.
 */
import { randomInt } from 'node:crypto';

import { no, ok } from './answers.js';
import { hash, random, same } from './crypto.js';
import { cleanEmail } from './limits.js';
import { checkPassword, hashPassword, weakness } from './passwords.js';

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const CODE_MS = 10 * MINUTE, CODE_TRIES = 5, RESET_MS = 30 * MINUTE, EMAIL_MS = HOUR;

/**
 * `start(staff)` makes a session and returns its cookie. `mail.ready()` says whether email can go out; `mail.send(to,
 * subject, text)` sends one. `clear(staff)` takes away every way in: passkeys, codes, sessions, password.
 */
export function createSignin({ store, keys, now, origin, allow, mail, note, start, staffEmail, clear, mine, makeInvite }) {
  const codeHash = (ticket, code) => keys.keyed('sign-code', `${ticket}\0${code}`);
  const send = (to, subject, text) => mail.send(to, `Burgut: ${subject}`, `${text}\n\nBurgut: ${origin}\n`);
  const quietly = (to, subject, text) => void send(to, subject, text).catch((err) => console.error(`email not sent: ${err?.code ?? err?.name ?? 'error'}`));
  const person = (id) => store.get('SELECT * FROM staff WHERE id = ? AND gone = 0', id);
  const masked = (email) => email.replace(/^(.)[^@]*(@.*)$/, '$1•••$2');
  // An address waiting in an invitation counts too: whoever holds that invitation would come in as the one who moved there.
  const taken = (find) => !!(store.get('SELECT 1 x FROM staff WHERE email_find = ?', find) || store.get('SELECT 1 x FROM invites WHERE email_find = ? AND at > ?', find, now() - 48 * HOUR));

  /** Emails six numbers and returns the ticket that goes with them, or an error answer. */
  async function sendCode(staff, use) {
    if (!allow(`codes ${staff.id}`, 5, HOUR)) return no(429, 'wait');
    const ticket = random(), code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    store.together(() => {
      store.run('DELETE FROM sign_codes WHERE staff = ? AND use = ?', staff.id, use);
      store.run('INSERT INTO sign_codes (id, staff, use, code, at) VALUES (?, ?, ?, ?, ?)', hash(ticket), staff.id, use, codeHash(ticket, code), now());
    });
    try {
      await send(staffEmail(staff), `your code is ${code}`, `Your code for Burgut is ${code}\n\nIt works once, for 10 minutes. If you did not just type your password, someone else knows it: change it on “Your sign-in”, and tell an owner.`);
    } catch (err) {
      console.error(`code not sent: ${err?.code ?? err?.name ?? 'error'}`);
      store.run('DELETE FROM sign_codes WHERE id = ?', hash(ticket));
      return no(502, 'mail_send');
    }
    return ok({ ticket, to: masked(staffEmail(staff)) });
  }
  /** The staff id when the code is right. Each ticket allows five tries in ten minutes. */
  function takeCode(ticket, code, use) {
    if (typeof ticket !== 'string' || ticket.length > 64) return { error: no(401, 'code_old') };
    return store.together(() => {
      const row = store.get('SELECT * FROM sign_codes WHERE id = ? AND use = ?', hash(ticket), use);
      if (!row || now() - row.at > CODE_MS || row.tries >= CODE_TRIES) {
        if (row) store.run('DELETE FROM sign_codes WHERE id = ?', row.id);
        return { error: no(401, 'code_old') };
      }
      const typed = typeof code === 'string' ? code.replace(/\D/g, '') : '';
      if (typed.length !== 6 || !same(codeHash(ticket, typed), row.code)) {
        if (row.tries + 1 >= CODE_TRIES) store.run('DELETE FROM sign_codes WHERE id = ?', row.id);
        else store.run('UPDATE sign_codes SET tries = tries + 1 WHERE id = ?', row.id);
        return { error: no(401, row.tries + 1 >= CODE_TRIES ? 'code_old' : 'code') };
      }
      store.run('DELETE FROM sign_codes WHERE id = ?', row.id);
      return { staff: row.staff };
    });
  }
  const noMail = () => (mail.ready() ? null : no(409, 'no_mail'));

  // ---- Before signing in ----

  async function login({ email: typed, password }, net) {
    const stop = noMail();
    if (stop) return stop;
    const email = cleanEmail(typed), find = email ? keys.keyed('staff', email) : null;
    if (!allow(`password ${net}`, 20, 15 * MINUTE) || (find && !allow(`password ${find}`, 10, 15 * MINUTE))) return no(429, 'wait');
    const staff = find ? store.get('SELECT * FROM staff WHERE email_find = ? AND gone = 0', find) : null;
    // The same answer, and about the same time, for an unknown address and a wrong password.
    if (!(await checkPassword(password, staff?.password)) || !staff) return no(401, 'password');
    return sendCode(staff, 'login');
  }
  function loginCode({ ticket, code }) {
    const r = takeCode(ticket, code, 'login');
    if (r.error) return r.error;
    if (!store.get('SELECT 1 x FROM staff WHERE id = ? AND gone = 0 AND password IS NOT NULL', r.staff)) return no(401, 'code_old');
    note(r.staff, 'signed in with a password');
    return { ...ok(), cookie: start(r.staff) };
  }

  /** Always the same answer, so nobody learns from it who is on the team. */
  function forgot({ email: typed }, net) {
    const stop = noMail();
    if (stop) return stop;
    const email = cleanEmail(typed);
    if (!email) return no(400, 'email');
    const find = keys.keyed('staff', email);
    const staff = store.get('SELECT * FROM staff WHERE email_find = ? AND gone = 0', find);
    const netOk = allow(`forgot ${net}`, 10, HOUR);
    if (staff && netOk && allow(`forgot ${find}`, 3, HOUR)) {
      // After the answer: making the link and the email takes time, which would tell who is on the team.
      setImmediate(() => {
        const token = random();
        store.together(() => {
          store.run("DELETE FROM sign_links WHERE staff = ? AND use = 'password'", staff.id);
          store.run("INSERT INTO sign_links (token, staff, use, at) VALUES (?, ?, 'password', ?)", hash(token), staff.id, now());
        });
        quietly(email, 'a new password', `Someone asked for a new Burgut password for this address. To choose one, open this link within 30 minutes:\n\n${origin}/#reset=${token}\n\nIt works once. If it was not you, do nothing: your sign-in stays as it is.`);
      });
    }
    return ok();
  }
  const link = (token, use, ms) => {
    const l = typeof token === 'string' && token.length <= 64 ? store.get('SELECT * FROM sign_links WHERE token = ? AND use = ?', hash(token), use) : null;
    return l && now() - l.at <= ms && person(l.staff) ? l : null;
  };
  function resetStart({ token }) {
    const l = link(token, 'password', RESET_MS);
    return l ? ok({ email: staffEmail(person(l.staff)) }) : no(410, 'link');
  }
  async function reset({ token, password }) {
    const before = link(token, 'password', RESET_MS);
    if (!before) return no(410, 'link');
    const email = staffEmail(person(before.staff));
    const weak = weakness(password, email);
    if (weak) return no(400, weak);
    const stored = await hashPassword(password);
    return store.together(() => {
      const l = link(token, 'password', RESET_MS); // again: it may have been used meanwhile
      if (!l) return no(410, 'link');
      store.run('DELETE FROM sign_links WHERE token = ?', l.token);
      store.run('UPDATE staff SET password = ? WHERE id = ?', stored, l.staff);
      // Whoever was signed in with the old password, or anything else, is out.
      for (const table of ['staff_sessions', 'sign_codes']) store.run(`DELETE FROM ${table} WHERE staff = ?`, l.staff);
      note(l.staff, 'chose a new password with an emailed link');
      quietly(email, 'your password was changed', 'The password of your Burgut sign-in was just changed with a link sent to this address, and you were signed out everywhere. If it was not you, tell an owner right away.');
      return ok();
    });
  }

  /** Joining with a password instead of a passkey. `join(invite, staffId)` does the rest, as with a passkey. */
  const joinWith = (invited, join) => async ({ token, password }) => {
    const stop = noMail();
    if (stop) return stop;
    const before = invited(token);
    if (!before) return no(410, 'invite');
    const weak = weakness(password, before.plain);
    if (weak) return no(400, weak);
    const stored = await hashPassword(password);
    return join(token, (id) => store.run('UPDATE staff SET password = ? WHERE id = ?', stored, id));
  };

  // ---- Signed in ----

  async function setPassword({ password }, s) {
    const stop = noMail();
    if (stop) return stop;
    const email = staffEmail(person(s.staff)), weak = weakness(password, email);
    if (weak) return no(400, weak);
    const stored = await hashPassword(password);
    return store.together(() => {
      if (!store.get('SELECT 1 x FROM staff_sessions WHERE id = ?', s.id)) return no(401, 'signed_out');
      store.run('UPDATE staff SET password = ? WHERE id = ?', stored, s.staff);
      store.run('DELETE FROM staff_sessions WHERE staff = ? AND id <> ?', s.staff, s.id);
      store.run("DELETE FROM sign_links WHERE staff = ? AND use = 'password'", s.staff); // an older forgot-password link
      store.run('UPDATE staff_sessions SET limited = 0, fresh_at = ? WHERE id = ?', now(), s.id);
      note(s.staff, s.has_password ? 'changed their password' : 'set a password');
      quietly(email, 'your password was changed', 'A password was just set for your Burgut sign-in, and you were signed out on other devices. If it was not you, tell an owner right away.');
      return ok();
    });
  }
  function dropPassword(_, s) {
    if (!s.has_password) return ok();
    if (!store.get('SELECT 1 x FROM passkeys WHERE staff = ?', s.staff)) return no(409, 'last_way');
    store.run('UPDATE staff SET password = NULL WHERE id = ?', s.staff);
    store.run('DELETE FROM sign_codes WHERE staff = ?', s.staff);
    note(s.staff, 'removed their password');
    return ok();
  }

  /** Instead of a passkey, before a serious step: the password, then a code. */
  async function againPassword({ password }, s) {
    if (!s.has_password) return no(409, 'no_password');
    const stop = noMail();
    if (stop) return stop;
    if (!allow(`password ${s.email_find}`, 10, 15 * MINUTE)) return no(429, 'wait');
    const staff = person(s.staff);
    if (!staff || !(await checkPassword(password, staff.password))) return no(401, 'password');
    return sendCode(staff, `again ${s.id}`);
  }
  function againCode({ ticket, code }, s) {
    const r = takeCode(ticket, code, `again ${s.id}`);
    if (r.error) return r.error;
    store.run('UPDATE staff_sessions SET fresh_at = ? WHERE id = ?', now(), s.id);
    return ok();
  }

  /** A new email address counts once a link sent to it is opened by the same person, signed in. */
  async function newEmail({ email: typed }, s) {
    const stop = noMail();
    if (stop) return stop;
    const email = cleanEmail(typed), old = staffEmail(person(s.staff));
    if (!email) return no(400, 'email');
    if (email === old) return no(400, 'same_email');
    if (!allow(`new email ${s.staff}`, 5, HOUR)) return no(429, 'wait');
    // Whether the address belongs to someone else is not said here: only its owner learns it, by email.
    if (taken(keys.keyed('staff', email))) {
      try {
        await send(email, 'this address is already in use', 'Someone on a Burgut team asked to use this address for their sign-in, but it already belongs to a sign-in or an invitation there, so nothing changed. If you did not expect this, tell an owner.');
      } catch (err) {
        console.error(`email not sent: ${err?.code ?? err?.name ?? 'error'}`);
        return no(502, 'mail_send');
      }
      note(s.staff, 'asked to change their email address');
      return ok({ to: email });
    }
    const token = random();
    store.together(() => {
      store.run("DELETE FROM sign_links WHERE staff = ? AND use = 'email'", s.staff);
      store.run("INSERT INTO sign_links (token, staff, use, email, at) VALUES (?, ?, 'email', ?, ?)", hash(token), s.staff, keys.seal(email, `link:${hash(token)}`), now());
    });
    try {
      await send(email, 'confirm your new address', `To use this address for your Burgut sign-in, open this link within an hour, in a browser where you are signed in to Burgut:\n\n${origin}/#email=${token}\n\nIf you did not ask for this, do nothing.`);
    } catch (err) {
      console.error(`email not sent: ${err?.code ?? err?.name ?? 'error'}`);
      store.run('DELETE FROM sign_links WHERE token = ?', hash(token));
      return no(502, 'mail_send');
    }
    quietly(old, 'a new email address was asked for', `Someone signed in as you asked to use ${masked(email)} for your Burgut sign-in instead of this address. It changes only once a link sent there is opened. If it was not you, sign in, choose “Sign out everywhere” and tell an owner.`);
    note(s.staff, 'asked to change their email address');
    return ok({ to: email });
  }
  function confirmEmail({ token }, s) {
    return store.together(() => {
      const l = link(token, 'email', EMAIL_MS);
      if (!l) return no(410, 'link');
      if (l.staff !== s.staff) return no(403, 'not_yours');
      const email = keys.open(l.email, `link:${l.token}`), old = staffEmail(person(s.staff)), find = keys.keyed('staff', email);
      store.run('DELETE FROM sign_links WHERE token = ?', l.token);
      if (taken(find)) return no(409, 'email_taken');
      store.run('UPDATE staff SET email_find = ?, email = ? WHERE id = ?', find, keys.seal(email, `staff:${s.staff}`), s.staff);
      store.run('DELETE FROM staff_sessions WHERE staff = ? AND id <> ?', s.staff, s.id);
      store.run("DELETE FROM sign_links WHERE staff = ? AND use = 'password'", s.staff); // sent to the old address
      note(s.staff, 'changed their email address');
      quietly(old, 'your email address was changed', `Your Burgut sign-in now uses ${masked(email)}. You were signed out on other devices. If it was not you, tell an owner right away.`);
      return ok({ email });
    });
  }

  /** For someone who cannot get in, or whose devices may be in the wrong hands: every way in ends, and a new invitation is made. */
  function resetSomeone({ id }, s) {
    if (id === s.staff) return no(409, 'yourself');
    const p = typeof id === 'string' ? person(id) : null;
    if (!p) return no(404, 'gone');
    if (!mine(p.role, s)) return no(403, 'more_than_yours');
    const email = staffEmail(p);
    const token = store.together(() => {
      clear(p.id);
      note(s.staff, 'reset someone’s sign-in', p.id);
      return makeInvite({ email, role: p.role, by: s.staff });
    });
    const joinLink = `${origin}/#invite=${token}`;
    const emailed = mail.ready();
    if (emailed) quietly(email, 'join again', `Your sign-in to Burgut was reset by someone on your team: your passkeys, password and sessions no longer work. To come back, open this link within 48 hours and make a new passkey or password:\n\n${joinLink}\n\nIf you did not expect this, ask your team about it before you open the link.`);
    // Who resets someone does not get their way in: with email, only the person does. Without, there is no other way.
    return ok(emailed ? { emailed } : { link: joinLink, emailed });
  }

  return {
    OPEN: { 'password/login': login, 'password/code': loginCode, 'password/forgot': forgot, 'password/reset/start': resetStart, 'password/reset': reset },
    joinWith,
    ROUTES: {
      'me/password': { who: 'limited', fresh: true, run: setPassword },
      'me/password/remove': { who: 'all', fresh: true, run: dropPassword },
      'again/password': { who: 'all', run: againPassword },
      'again/code': { who: 'all', run: againCode },
      'me/email': { who: 'all', fresh: true, run: newEmail },
      'email/confirm': { who: 'all', run: confirmEmail },
      'team/reset': { who: 'all', fresh: true, run: resetSomeone },
    },
  };
}
