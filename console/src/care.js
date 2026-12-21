/**
 * Backups of the folders that apps keep, and commands that run on a timer. Burgut keeps the clock and the list; the
 * server does the work and says in its reports how it ended.
 */
import { no, ok } from './answers.js';
import { random } from './crypto.js';
import { cleanJob, Wrong } from './spec.js';
import { COPY, linkTo } from './storage.js';
import { cleanWhen, nextAt } from './times.js';

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
const LOST_MS = 5 * MINUTE, LOOK_MS = 7 * DAY, RUNS = 20, JOBS = 30, PARTS = 1000;
const LONGEST_MS = 24 * 60 * MINUTE, LINKS = 2000, WEEKS = 4; // a backup that takes longer has failed; links one backup may ask for
const whole = (v) => (Number.isFinite(v) && v >= 0 ? Math.min(Math.floor(v), 1e15) : 0);
const say = (v, most) => (typeof v === 'string' ? v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').slice(0, most) : '');

/** `apps` is { find, busy, live, start }: an app, whether a release is on its way, what runs, and a new release. */
export function createCare({ store, keys, now, note, ask, storage, apps }) {
  const seal = (kind, id, text) => keys.seal(text, `${kind}:${id}`), open = (kind, id, bytes) => keys.open(bytes, `${kind}:${id}`);
  const planOf = (app) => store.get('SELECT * FROM backup_plans WHERE app = ?', app);
  const runningCopy = (app) => store.get("SELECT 1 x FROM backups WHERE app = ? AND state = 'running'", app);
  const runningJob = (job) => store.get("SELECT 1 x FROM job_runs WHERE job = ? AND state = 'running'", job);
  function failCopy(id, text) {
    const b = store.get("SELECT b.name, a.server, a.name AS app_name FROM backups b JOIN apps a ON a.id = b.app WHERE b.id = ? AND b.state = 'running'", id);
    if (b?.name) store.run('INSERT OR IGNORE INTO storage_drops (folder, name) VALUES (?, ?)', `${b.server}/${b.app_name}`, b.name); // what it sent so far
    return store.run("UPDATE backups SET state = 'failed', text = ?, done_at = ? WHERE id = ? AND state = 'running'", seal('backup', id, text), now(), id);
  }
  const failRun = (id, text) => store.run("UPDATE job_runs SET state = 'failed', text = ?, done_at = ? WHERE id = ? AND state = 'running'", seal('run', id, text), now(), id);
  const WHY = { silent: 'The server is silent.', not_allowed: 'The server does not allow it.', wait: 'The server has too much to do.', slow: 'The server did not answer in time.', gone: 'The server is gone.' };
  const folderOf = (app) => `${app.server}/${app.name}`, placeOf = (app) => storage.place(folderOf(app)), keyOf = (app) => storage.keyOf(folderOf(app));
  /**
   * The good backups of an app that may go: all but the `keep` newest, and never the newest one of each of the last
   * 4 weeks. So a server in the wrong hands that sends new backups every day cannot push out the ones from before.
   * `coming`: a new one is on its way, and will be the newest of this week.
   */
  function going(app, keep, coming = false) {
    const good = store.all("SELECT * FROM backups WHERE app = ? AND state = 'good' ORDER BY at DESC, rowid DESC", app), stay = new Set(good.slice(0, Math.max(keep, 0)).map((b) => b.id));
    // Weeks of the calendar, not counted back from now: the newest of a week that is over stays the newest of it.
    const week = (at) => Math.floor(at / (7 * DAY)), current = week(now());
    for (let w = coming ? 1 : 0; w < WEEKS; w++) {
      const b = good.find((x) => week(x.at) === current - w);
      if (b) stay.add(b.id);
    }
    return good.filter((b) => !stay.has(b.id));
  }

  // ---- Doing it ----

  function newCopy(app, why) {
    const id = `b${random(12)}`;
    store.run("INSERT INTO backups (id, app, at, state, why, text) VALUES (?, ?, ?, 'running', ?, ?)", id, app.id, now(), why, seal('backup', id, ''));
    return id;
  }
  async function backup(app, why) {
    const good = store.all("SELECT * FROM backups WHERE app = ? AND state = 'good' ORDER BY at DESC", app.id), keep = planOf(app.id)?.keep ?? 14;
    const away = placeOf(app), looked = good.find((b) => b.looked)?.at ?? 0, drop = going(app.id, keep - 1, true).map((b) => b.name), id = newCopy(app, why);
    const r = await ask(app.server, 'backup', { app: app.name, id, key: keyOf(app), away: !!away, look: !!away && now() - looked > LOOK_MS, drop });
    if (r.error) failCopy(id, WHY[r.error] ?? r.text ?? 'The server could not do it.');
    return id;
  }
  async function work(job, app, why) {
    const id = `r${random(12)}`, spec = apps.live(app), j = JSON.parse(open('job', job.id, job.spec));
    store.run("INSERT INTO job_runs (id, job, at, state, why, text) VALUES (?, ?, ?, 'running', ?, ?)", id, job.id, now(), why, seal('run', id, ''));
    store.run('DELETE FROM job_runs WHERE job = ? AND id NOT IN (SELECT id FROM job_runs WHERE job = ? ORDER BY at DESC, rowid DESC LIMIT ?)', job.id, job.id, RUNS);
    const r = spec ? await ask(app.server, 'job', { app: app.name, id, job: job.name, command: j.command, minutes: j.minutes, hide: spec.env.filter((e) => e.secret).map((e) => e.name) }) : { text: 'The app is not online.', error: 'x' };
    if (r.error) failRun(id, WHY[r.error] ?? r.text ?? 'The server could not do it.');
    return id;
  }

  /** Every minute: what is due, and what no server speaks about any more. */
  async function look() {
    const t = now(), later = [];
    // A backup that takes hours is stuck, or a server keeps it open to get links. The one before a restore ends with its release.
    for (const b of store.all("SELECT id, app, why FROM backups WHERE state = 'running' AND at < ?", t - LONGEST_MS)) if (b.why !== 'restore' || !apps.busy(b.app)) failCopy(b.id, 'It took more than 24 hours, so Burgut stopped waiting for it.');
    for (const p of store.all('SELECT * FROM backup_plans WHERE next_at <= ?', t)) {
      const app = apps.find(p.app), spec = apps.live(app);
      if (apps.busy(app.id) || runningCopy(app.id)) continue; // the next minute
      store.run('UPDATE backup_plans SET next_at = ? WHERE app = ?', nextAt(JSON.parse(p.at), t), p.app);
      if (spec?.volumes.length && spec.copies) later.push(() => backup(app, 'timer')); // files of a paused app do not change
    }
    for (const j of store.all('SELECT * FROM jobs WHERE active = 1 AND next_at <= ?', t)) {
      const app = apps.find(j.app);
      if (apps.busy(app.id)) continue;
      store.run('UPDATE jobs SET next_at = ? WHERE id = ?', nextAt(JSON.parse(j.at), t), j.id);
      if (!runningJob(j.id) && apps.live(app)?.copies) later.push(() => work(j, app, 'timer')); // never twice at the same time
    }
    await Promise.all([clean(), ...later.map((f) => f())]);
  }
  /** Old backups leave the storage. Only Burgut can do that, so a server in the wrong hands cannot take them away. */
  async function clean() {
    for (const { folder, name } of store.all('SELECT * FROM storage_drops LIMIT 50')) {
      const place = storage.place(folder);
      try {
        if (place) await storage.ask(place, 'DELETE', name);
      } catch {
        return; // again in a minute
      }
      store.run('DELETE FROM storage_drops WHERE folder = ? AND name = ?', folder, name);
    }
  }

  // ---- From the server ----

  /** Part of a report, inside its transaction. `doing` are the ids it is working on. */
  function receive(server, care, doing) {
    for (const c of (Array.isArray(care) ? care : []).slice(0, 200)) {
      const id = String(c?.id);
      const b = store.get("SELECT b.*, a.name AS app_name FROM backups b JOIN apps a ON a.id = b.app WHERE b.id = ? AND a.server = ? AND b.state = 'running'", id, server);
      if (b) {
        if (c.state === 'none') store.run('DELETE FROM backups WHERE id = ?', id); // nothing to save before a restore
        else if (c.state !== 'good' || !COPY.test(c.name)) failCopy(id, say(c.text, 600) || 'The server could not do it.');
        else if (b.name && b.name !== c.name) failCopy(id, 'The server named another file than the one it sent to the storage.');
        else {
          store.run("UPDATE backups SET state = 'good', text = ?, done_at = ?, name = ?, bytes = ?, files = ?, size = ?, still = ?, away = ?, looked = ? WHERE id = ?", seal('backup', id, say(c.text, 600)), now(), c.name, whole(c.bytes), whole(c.files), whole(c.size),
            Number.isFinite(c.still) && c.still >= 0 ? Math.min(c.still, 1e9) : 0, c.away === true ? 1 : 0, c.looked === true ? 1 : 0, id);
          // The server says which files it deleted, but it never decides which backups go.
          const gone = new Set(Array.isArray(c.dropped) ? c.dropped.slice(0, 200).map(String) : []);
          for (const x of going(b.app, planOf(b.app)?.keep ?? 14)) if (gone.has(x.name) && x.id !== id) {
            if (x.away) store.run('INSERT OR IGNORE INTO storage_drops (folder, name) VALUES (?, ?)', `${server}/${b.app_name}`, x.name);
            store.run('DELETE FROM backups WHERE id = ?', x.id);
          }
          store.run("DELETE FROM backups WHERE app = ? AND state = 'failed' AND at < ?", b.app, now() - 30 * DAY);
        }
        continue;
      }
      const r = store.get("SELECT r.id FROM job_runs r JOIN jobs j ON j.id = r.job JOIN apps a ON a.id = j.app WHERE r.id = ? AND a.server = ? AND r.state = 'running'", id, server);
      if (r) store.run('UPDATE job_runs SET state = ?, text = ?, done_at = ? WHERE id = ?', c.state === 'good' ? 'good' : 'failed', seal('run', id, say(c.text, 4000)), now(), id);
    }
    if (!Array.isArray(doing)) return;
    const on = new Set(doing.map(String)), old = now() - LOST_MS, lost = 'The server was restarted in the middle of it.';
    // The backup before a restore belongs to its release, so it is lost only when that is over.
    for (const b of store.all("SELECT b.id, b.app, b.why FROM backups b JOIN apps a ON a.id = b.app WHERE a.server = ? AND b.state = 'running' AND b.at < ?", server, old)) if (!on.has(b.id) && (b.why !== 'restore' || !apps.busy(b.app))) failCopy(b.id, lost);
    for (const r of store.all("SELECT r.id FROM job_runs r JOIN jobs j ON j.id = r.job JOIN apps a ON a.id = j.app WHERE a.server = ? AND r.state = 'running' AND r.at < ?", server, old)) if (!on.has(r.id)) failRun(r.id, lost);
  }
  /** A server asks for the next step with the storage, for a backup of its own app. A finished backup can only be read. */
  async function door(row, { op, app: typed, name, size, upload, n, tags }) {
    const app = store.get('SELECT * FROM apps WHERE server = ? AND name = ?', row.id, String(typed)), place = app && placeOf(app), refuse = (error) => ok({ error });
    if (!place || typeof name !== 'string' || !COPY.test(name)) return refuse('Burgut has no storage for this.');
    if (op === 'get') { // a backup Burgut knows as good, or the one being made once it is all there, to read it back
      const known = store.get("SELECT bytes FROM backups WHERE app = ? AND name = ? AND state = 'good'", app.id, name);
      if (known) return ok({ url: linkTo(place, 'GET', name), bytes: known.bytes });
      const mine = store.get("SELECT * FROM backups WHERE app = ? AND name = ? AND state = 'running' AND sent = 1", app.id, name);
      if (!mine) return refuse('Burgut has no such backup.');
      if (mine.links >= LINKS) return refuse('This backup asked for too many links.');
      store.run('UPDATE backups SET links = links + 1 WHERE id = ?', mine.id);
      return ok({ url: linkTo(place, 'GET', name), bytes: mine.bytes });
    }
    const up = typeof upload === 'string' && /^[\x21-\x7e]{1,2000}$/.test(upload) ? upload : null;
    // Parts of a large file that did not end are thrown away, also after Burgut gave up on that backup.
    if (op === 'stop') {
      const b = store.get("SELECT id FROM backups WHERE app = ? AND name = ? AND state IN ('running', 'failed')", app.id, name);
      if (!b || !up) return refuse('Burgut does not wait for this backup.');
      try {
        await storage.ask(place, 'DELETE', name, { query: { uploadId: up } });
        return ok();
      } catch (err) {
        return refuse(say(String(err.message), 200));
      }
    }
    // Only for the backup that is being made, for the one file it began with, and not without end.
    const run = store.get("SELECT * FROM backups WHERE app = ? AND state = 'running'", app.id);
    if (!run || (run.name && run.name !== name) || store.get("SELECT 1 x FROM backups WHERE app = ? AND name = ? AND state <> 'running'", app.id, name)) return refuse('Burgut does not wait for this backup.');
    if (run.links >= LINKS) return refuse('This backup asked for too many links.');
    store.run('UPDATE backups SET name = ?, links = links + 1 WHERE id = ?', name, run.id);
    try {
      if (op === 'put') return ok({ url: linkTo(place, 'PUT', name) });
      if (op === 'parts') {
        const made = /<UploadId>([^<]{1,2000})<\/UploadId>/.exec((await storage.ask(place, 'POST', name, { query: { uploads: '' } })).said)?.[1];
        return made ? ok({ upload: made }) : refuse('The storage did not take a large file.');
      }
      if (op === 'part' && up && Number.isInteger(n) && n >= 1 && n <= PARTS) return ok({ url: linkTo(place, 'PUT', name, { partNumber: n, uploadId: up }) });
      if (op !== 'end' || !Number.isInteger(size) || size < 1) return refuse('Burgut does not know this step.');
      if (up) {
        if (!Array.isArray(tags) || !tags.length || tags.length > PARTS || !tags.every((t) => typeof t === 'string' && /^[\w"+/=-]{1,100}$/.test(t))) return refuse('The storage could not put a large file together.');
        const rows = tags.map((t, i) => `<Part><PartNumber>${i + 1}</PartNumber><ETag>${t}</ETag></Part>`).join('');
        const { said } = await storage.ask(place, 'POST', name, { query: { uploadId: up }, text: `<CompleteMultipartUpload>${rows}</CompleteMultipartUpload>`, ms: 10 * MINUTE });
        if (said.includes('<Error>')) return refuse('The storage could not put a large file together.');
      }
      if ((await storage.ask(place, 'HEAD', name)).size !== size) return refuse('The storage did not keep the whole file.');
      store.run('UPDATE backups SET sent = 1, bytes = ? WHERE id = ?', size, run.id);
      return ok();
    } catch (err) {
      return refuse(say(String(err.message), 200));
    }
  }
  /** For the list of problems of a server: the last backup or job went wrong. */
  function problems(server) {
    const out = [];
    for (const app of store.all('SELECT * FROM apps WHERE server = ?', server)) {
      const b = store.get("SELECT * FROM backups WHERE app = ? AND state <> 'running' ORDER BY at DESC, rowid DESC LIMIT 1", app.id);
      // What the server said is only for owners on the page. Emails and viewers get words of Burgut.
      if (b?.state === 'failed') out.push({ id: `${server} backup ${app.name}`, text: `The last backup of ${app.name} failed. ${open('backup', b.id, b.text).split('\n')[0]}`, plain: `The last backup of ${app.name} failed. Open Burgut to see why.`, after: 0 });
      else if (b && !b.away && b.why !== 'restore' && storage.place('x') && open('backup', b.id, b.text)) out.push({ id: `${server} away ${app.name}`, text: `The last backup of ${app.name} is only on its own server. ${open('backup', b.id, b.text).split('\n')[0]}`, plain: `The last backup of ${app.name} is only on its own server. Open Burgut to see why.`, after: 0 });
      const p = planOf(app.id), spec = apps.live(app);
      if (p && spec?.volumes.length && spec.copies) { // a paused app is not backed up
        const w = JSON.parse(p.at), next = nextAt(w, now()), most = Math.max(2 * DAY, 2 * (nextAt(w, next) - next)); // twice the time between two backups
        const since = store.get("SELECT max(at) at FROM backups WHERE app = ? AND state = 'good'", app.id).at ?? store.get('SELECT min(at) at FROM backups WHERE app = ?', app.id).at;
        if (since !== null && now() - since > most) {
          const text = `${app.name} has had no good backup for ${Math.floor((now() - since) / DAY)} days.`;
          out.push({ id: `${server} stale ${app.name}`, text, plain: text, after: 0 });
        }
      }
      for (const j of store.all('SELECT * FROM jobs WHERE app = ? AND active = 1', app.id)) {
        const r = store.get("SELECT * FROM job_runs WHERE job = ? AND state <> 'running' ORDER BY at DESC, rowid DESC LIMIT 1", j.id);
        if (r?.state === 'failed') out.push({ id: `${server} job ${app.name}/${j.name}`, text: `The job ${j.name} of ${app.name} failed. ${open('run', r.id, r.text).split('\n')[0]}`, plain: `The job ${j.name} of ${app.name} failed. Open Burgut to see why.`, after: 0 });
      }
    }
    return out;
  }

  // ---- For the page ----

  function one({ id }, s) {
    const app = apps.find(id), where = { app: id };
    if (!app) return no(404, 'gone');
    // Why a backup or run failed and the command of a job can hold secrets: for who may change them.
    const owner = s.may('backups', 'edit', where), boss = s.may('jobs', 'edit', where);
    const p = planOf(app.id);
    return ok({
      folders: apps.live(app)?.volumes.length ?? 0, plan: p ? { when: JSON.parse(p.at), keep: p.keep, next: p.next_at } : null, away: !!storage.place('x'), kept: storage.kept(),
      backups: !s.may('backups', 'read', where) ? [] : store.all('SELECT * FROM backups WHERE app = ? ORDER BY at DESC, rowid DESC LIMIT 60', app.id).map((b) => ({ id: b.id, at: b.at, state: b.state, why: b.why, bytes: b.bytes, files: b.files, size: b.size, still: b.still, away: !!b.away, looked: !!b.looked, text: owner ? open('backup', b.id, b.text) : '' })),
      jobs: !s.may('jobs', 'read', where) ? [] : store.all('SELECT * FROM jobs WHERE app = ? ORDER BY name', app.id).map((j) => ({
        id: j.id, name: j.name, when: JSON.parse(j.at), active: !!j.active, next: j.next_at, ...(boss ? JSON.parse(open('job', j.id, j.spec)) : {}),
        runs: store.all('SELECT * FROM job_runs WHERE job = ? ORDER BY at DESC, rowid DESC LIMIT ?', j.id, RUNS).map((r) => ({ id: r.id, at: r.at, doneAt: r.done_at, state: r.state, why: r.why, text: boss ? open('run', r.id, r.text) : '' })),
      })),
    });
  }
  const withApp = (run) => async (body, s) => {
    const app = apps.find(body.id);
    if (!app) return no(404, 'gone');
    try {
      return await run(app, body, s);
    } catch (err) {
      if (err instanceof Wrong) return { status: 400, body: { error: 'spec', text: err.message } };
      throw err;
    }
  };
  const routes = {
    'app/care': { who: 'all', run: one },
    'backups/plan': { who: 'all', fresh: true, run: withApp((app, { when, keep }, s) => {
      if (when === null) {
        store.run('DELETE FROM backup_plans WHERE app = ?', app.id);
        note(s.staff, `turned off the backups of ${app.name}`, app.id);
        return ok();
      }
      const w = cleanWhen(when);
      if (!w || !['day', 'week'].includes(w.every)) throw new Wrong('Choose when to make the backup.');
      if (!Number.isInteger(keep) || keep < 1 || keep > 100) throw new Wrong('Keep 1 to 100 backups.');
      store.run('INSERT INTO backup_plans (app, at, keep, next_at) VALUES (?, ?, ?, ?) ON CONFLICT(app) DO UPDATE SET at = excluded.at, keep = excluded.keep, next_at = excluded.next_at', app.id, JSON.stringify(w), keep, nextAt(w, now()));
      storage.key();
      note(s.staff, `set the backups of ${app.name}`, app.id);
      return ok();
    }) },
    'backups/now': { who: 'all', fresh: true, run: withApp(async (app, _, s) => {
      if (runningCopy(app.id)) return no(409, 'care_busy');
      note(s.staff, `backed up ${app.name}`, app.id);
      return ok({ backup: await backup(app, 'hand') });
    }) },
    /** Puts the files back as a new release, so the app goes on as it was when that does not work. */
    'backups/restore': { who: 'all', fresh: true, run: withApp(async (app, { backup: which }, s) => {
      const b = store.get("SELECT * FROM backups WHERE id = ? AND app = ? AND state = 'good'", String(which), app.id), spec = apps.live(app);
      if (!b || !spec) return no(404, 'gone');
      if (apps.busy(app.id) || runningCopy(app.id)) return no(409, 'busy');
      if (spec.copies !== 1) throw new Wrong('The app is paused. Give it one copy first, then restore.');
      const before = newCopy(app, 'restore');
      return apps.start(app, spec, s, { name: b.name, id: before, key: keyOf(app), away: !!placeOf(app) }, b.at, () => store.run('DELETE FROM backups WHERE id = ?', before));
    }) },
    'jobs/save': { who: 'all', fresh: true, run: withApp((app, { job, name, when, active, ...typed }, s) => {
      const old = job ? store.get('SELECT * FROM jobs WHERE id = ? AND app = ?', String(job), app.id) : null;
      if (job && !old) return no(404, 'gone');
      const spec = cleanJob(typed, old ? old.name : name), w = cleanWhen(when);
      if (!w) throw new Wrong('Choose when it runs.');
      if (!old && store.get('SELECT 1 x FROM jobs WHERE app = ? AND name = ?', app.id, name)) throw new Wrong(`There is already a job named ${name}.`);
      if (!old && store.get('SELECT count(*) n FROM jobs WHERE app = ?', app.id).n >= JOBS) return no(409, 'most');
      const id = old?.id ?? random(16);
      store.run('INSERT INTO jobs (id, app, name, spec, at, active, next_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET spec = excluded.spec, at = excluded.at, active = excluded.active, next_at = excluded.next_at',
        id, app.id, old?.name ?? name, seal('job', id, JSON.stringify(spec)), JSON.stringify(w), active === false ? 0 : 1, nextAt(w, now()));
      note(s.staff, `${old ? 'changed' : 'added'} the job ${old?.name ?? name} of ${app.name}`, app.id);
      return ok({ job: id });
    }) },
    'jobs/run': { who: 'all', fresh: true, run: withApp(async (app, { job }, s) => {
      const j = store.get('SELECT * FROM jobs WHERE id = ? AND app = ?', String(job), app.id);
      if (!j) return no(404, 'gone');
      if (runningJob(j.id)) return no(409, 'care_busy');
      note(s.staff, `ran the job ${j.name} of ${app.name}`, app.id);
      return ok({ run: await work(j, app, 'hand') });
    }) },
    'jobs/remove': { who: 'all', fresh: true, run: withApp((app, { job }, s) => {
      const j = store.get('SELECT * FROM jobs WHERE id = ? AND app = ?', String(job), app.id);
      if (!j) return no(404, 'gone');
      store.run('DELETE FROM jobs WHERE id = ?', j.id);
      note(s.staff, `removed the job ${j.name} of ${app.name}`, app.id);
      return ok();
    }) },
  };
  return { receive, door, problems, look, routes };
}
