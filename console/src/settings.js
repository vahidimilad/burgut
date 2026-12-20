/** What the owner types in Settings. Each value is encrypted, because it can hold a password. */
import { no, ok } from './answers.js';
import { cleanEmail } from './limits.js';

export function createSettings({ store, keys }) {
  return {
    read(name) {
      const row = store.get('SELECT value FROM settings WHERE name = ?', name);
      return row ? JSON.parse(keys.open(row.value, `setting:${name}`)) : null;
    },
    write(name, value) {
      if (value === null) store.run('DELETE FROM settings WHERE name = ?', name);
      else store.run('INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value', name, keys.seal(JSON.stringify(value), `setting:${name}`));
    },
  };
}

const text = (v, most) => (typeof v === 'string' && v.length <= most && !/[\r\n]/.test(v) ? v.trim() : '');

/** The email sender. The password goes in and never comes out again. */
export function createMailRoutes({ settings, mail, note, emailOf }) {
  return {
    read() {
      const s = settings.read('mail');
      return ok(s ? { host: s.host, port: s.port, user: s.user, from: s.from, failed: mail.failed() } : { host: null });
    },
    /** Kept only after a test email went out. */
    async save({ host: h, port, user: u, password, from: f }, who) {
      const host = text(h, 253), from = cleanEmail(f), user = text(u, 254), old = settings.read('mail');
      if (!/^[a-z0-9.-]+$/i.test(host)) return no(400, 'mail_host');
      if (!Number.isInteger(port) || port < 1 || port > 65_535) return no(400, 'mail_port');
      if (!from) return no(400, 'mail_from');
      // An empty password means "as before", but never for another host: that would hand it to a stranger.
      const pass = typeof password === 'string' && password ? password : old?.host === host && old.user === user ? old.password : '';
      if (user && !pass) return no(400, 'mail_password');
      const next = { host, port, user, from, password: pass };
      try {
        await mail.send(emailOf(who), 'VueDeck can send email', 'This is a test. From now on VueDeck writes to the owners when something is wrong.', next);
      } catch (err) {
        console.error(`test email not sent: ${err?.code ?? err?.name ?? 'error'}`);
        return no(502, 'mail_test');
      }
      settings.write('mail', next);
      note(who.staff, 'changed the email sender');
      return ok();
    },
    remove(_, who) {
      settings.write('mail', null);
      note(who.staff, 'removed the email sender');
      return ok();
    },
  };
}
