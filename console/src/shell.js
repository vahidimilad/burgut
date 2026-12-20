/**
 * The command window: a root shell on a server, for an owner, and only where that server allows it. Each window asks
 * for a passkey of its own, is written in the action log, and is emailed to every owner. What is typed is kept nowhere.
 */
import { no, ok } from './answers.js';
import { random } from './crypto.js';

const MINUTE = 60_000;
const IDLE_MS = 10 * MINUTE, ALONE_MS = 60 * MINUTE, GONE_MS = MINUTE, LONGEST_MS = 4 * 60 * MINUTE, WAIT_MS = 20_000, MOST = 250_000;

/** `access` gives { ask, prove, email }, `send(server, id)` asks the server to open one. */
export function createShell({ now, note, tell, access, send, serverOf }) {
  const all = new Map();
  const wake = (w, who) => { const f = w[who]; w[who] = null; f?.(); };
  /** Waits until `who` is woken, or for a while. */
  const wait = (w, who, ms = WAIT_MS) => new Promise((done) => {
    wake(w, who);
    const timer = setTimeout(() => { if (w[who] === end) w[who] = null; done(); }, ms).unref(), end = () => { clearTimeout(timer); done(); };
    w[who] = end;
  });
  function end(w, why) {
    if (w.ended) return;
    w.ended = why;
    w.endedAt = now();
    note(w.staff, `closed the command window after ${Math.max(1, Math.round((now() - w.openedAt) / MINUTE))} min`, w.server);
    wake(w, 'reader');
    wake(w, 'helper');
  }
  /** Closes what nobody uses. Each step calls it, and so does the clock. */
  function look() {
    for (const w of all.values()) {
      const t = now();
      if (w.ended) { if (t - w.endedAt > MINUTE) all.delete(w.id); continue; }
      if (t - Math.max(w.typedAt, w.saidAt) > IDLE_MS || t - w.typedAt > ALONE_MS) end(w, 'It was closed because nobody used it.');
      else if (t - w.readAt > GONE_MS) end(w, 'The page was closed.');
      else if (t - w.openedAt > LONGEST_MS) end(w, 'A window stays open for 4 hours at most.');
    }
  }
  const mine = ({ window }, s) => { look(); const w = typeof window === 'string' ? all.get(window) : null; return w?.session === s.id ? w : null; };

  const routes = {
    'shell/start': { who: 'owner', run: async ({ id }, s) => (serverOf(id) ? ok({ options: await access.ask(`shell ${s.id} ${id}`) }) : no(404, 'gone')) },
    'shell/open': { who: 'owner', run: async ({ id, response }, s) => {
      const server = typeof id === 'string' ? serverOf(id) : null;
      if (!server) return no(404, 'gone');
      if ((await access.prove(`shell ${s.id} ${id}`, response))?.staff !== s.staff) return no(401, 'passkey');
      look();
      if ([...all.values()].some((w) => w.server === id && !w.ended)) return no(409, 'shell_busy');
      const t = now(), w = { id: random(16), server: id, staff: s.staff, session: s.id, out: '', typed: '', openedAt: t, typedAt: t, saidAt: t, readAt: t, ended: null, reader: null, helper: null };
      w.id = `w${w.id}`; // a name in systemd must not begin with -
      all.set(w.id, w);
      note(s.staff, 'opened a command window', id);
      void tell(`A command window was opened on ${server.name}`, `${access.email(s)} opened a command window on ${server.name}. It gives full control of that server. If this was not one of you: run there “sudo vuedeck-helper allow nothing”, then remove that person from the team.`);
      const r = await send(id, { id: w.id });
      if (r.error) { w.ended = 'no'; all.delete(w.id); return { status: r.error === 'not_allowed' ? 403 : 502, body: { error: r.error === 'not_allowed' ? 'shell_off' : r.error, text: r.text } }; }
      return ok({ window: w.id });
    } },
    'shell/read': { who: 'owner', quiet: true, run: async (body, s) => {
      const w = mine(body, s);
      if (!w) return no(404, 'gone');
      w.readAt = now();
      if (!w.out && !w.ended) await wait(w, 'reader');
      w.readAt = now();
      const text = w.out;
      w.out = '';
      return ok({ text, ended: w.ended });
    } },
    'shell/write': { who: 'owner', run: (body, s) => {
      const w = mine(body, s);
      if (!w || w.ended) return no(404, 'gone');
      if (typeof body.text !== 'string' || !body.text || w.typed.length + body.text.length > 16_000) return no(400, 'shell_long');
      w.typed += body.text;
      w.typedAt = now();
      wake(w, 'helper');
      return ok();
    } },
    'shell/close': { who: 'owner', run: (body, s) => { const w = mine(body, s); if (w) end(w, 'You closed it.'); return ok(); } },
  };

  /** From the server that has the shell. */
  const helper = {
    'shell/out': (row, { id, text, ended }) => {
      const w = all.get(String(id));
      if (w?.server !== row.id) return ok({ close: true });
      if (typeof text === 'string' && text) {
        w.saidAt = now();
        w.out = (w.out + text).slice(-MOST);
        wake(w, 'reader');
      }
      if (ended) end(w, String(ended).slice(0, 200));
      return ok(w.ended ? { close: true } : {});
    },
    'shell/in': async (row, { id }, onGone) => {
      const w = all.get(String(id));
      if (w?.server !== row.id) return ok({ close: true });
      let gone = false;
      onGone?.(() => { gone = true; wake(w, 'helper'); });
      if (!w.typed && !w.ended) await wait(w, 'helper');
      if (gone) return ok({});
      const text = w.typed;
      w.typed = '';
      return ok({ text, ...(w.ended ? { close: true } : {}) });
    },
  };
  return { routes, helper, look };
}
