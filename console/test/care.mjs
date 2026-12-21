import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { COPY, lock, unlock } from '../src/storage.js';
import { openStore } from '../src/store.js';
import { cleanWhen, nextAt } from '../src/times.js';
import { DAY, HOUR, make, MIN, service } from './kit.mjs';

const ZONE = 'America/Toronto';
const NAME = (n) => `202612${String(n).padStart(2, '0')}T080000Z-${String(n).padStart(32, '0')}.bgt`;
const SPEC = { image: 'me/shop:1', port: 80, domains: [], env: [{ name: 'KEY', value: 'very-secret', secret: true }, { name: 'MODE', value: 'x', secret: false }], volumes: [{ name: 'data', path: '/data' }], copies: 1, memory: 64, cpu: 1, command: [], check: null, login: null };

async function ready({ spec = {}, askStorage } = {}) {
  const t = await make({ askStorage });
  const { ask, passkey } = await t.join('owner@example.com', 'owner');
  const s = await t.server(ask, 'Web', ['publish']);
  await s.report();
  /** Runs a step and answers the tasks that come out of it as the helper does. */
  const give = async (step, answer = { result: '' }) => {
    const waiting = s.call('next'), asked = step(), first = await Promise.race([waiting, asked.then((r) => ({ none: r ?? {} }))]);
    if (first.none) { await s.call('next', {}, 'x'); return { r: first.none }; }
    await s.call('done', { id: first.body.task.id, ...answer });
    return { r: await asked, task: first.body.task };
  };
  const id = (await give(() => ask('apps/save', { server: s.id, name: 'shop', spec: { ...SPEC, ...spec } }))).r.body.id;
  const report = (more = {}) => s.report({ services: [service('vd-shop-1-1', { app: 'shop', release: 1 })], apps: [{ app: 'shop', release: 1, digest: `sha256:${'a'.repeat(64)}` }], ...more });
  await report();
  const care = async () => (await ask('app/care', { id })).body;
  const good = (b, n, more = {}) => ({ id: b, state: 'good', text: '', name: NAME(n), bytes: 10, files: 3, size: 20, still: 0.4, away: false, ...more });
  const again = async () => ask('login', { response: passkey.use((await ask('login/start')).body.options) }); // after a long time
  return { ...t, ask, passkey, s, give, id, report, care, good, again };
}

test('the next time: each kind of repeat, on the clock of the person', () => {
  const at = (iso) => Date.parse(iso), next = (w, from) => new Date(nextAt(cleanWhen({ zone: ZONE, ...w }), at(from))).toISOString();
  assert.equal(next({ every: 'minutes', n: 15 }, '2026-12-21T15:15:00Z'), '2026-12-21T15:30:00.000Z');
  assert.equal(next({ every: 'hour', minute: 5 }, '2026-12-21T15:05:00Z'), '2026-12-21T16:05:00.000Z');
  assert.equal(next({ every: 'hour', minute: 5, zone: 'Asia/Kolkata' }, '2026-12-21T15:00:00Z'), '2026-12-21T15:35:00.000Z');
  assert.equal(next({ every: 'day', time: '03:00' }, '2026-12-21T07:59:00Z'), '2026-12-21T08:00:00.000Z');
  assert.equal(next({ every: 'day', time: '03:00' }, '2026-12-21T08:00:00Z'), '2026-12-22T08:00:00.000Z');
  assert.equal(next({ every: 'week', day: 0, time: '23:30' }, '2026-12-21T15:00:00Z'), '2026-12-28T04:30:00.000Z');
  assert.equal(next({ every: 'month', date: 1, time: '00:00' }, '2026-12-21T15:00:00Z'), '2027-01-01T05:00:00.000Z');
  // The clocks change on 2027-03-14 and 2027-11-07: the same time on the clock, another one in UTC.
  assert.equal(next({ every: 'day', time: '03:00' }, '2027-03-13T12:00:00Z'), '2027-03-14T07:00:00.000Z');
  assert.equal(next({ every: 'day', time: '03:00' }, '2027-11-06T12:00:00Z'), '2027-11-07T08:00:00.000Z');
  let t = at('2027-03-12T12:00:00Z');
  const w = cleanWhen({ every: 'day', time: '02:30', zone: ZONE }), days = []; // it does not exist on the 14th
  for (let i = 0; i < 4; i++) days.push(new Date((t = nextAt(w, t))).toISOString().slice(0, 10));
  assert.deepEqual(days, ['2027-03-13', '2027-03-14', '2027-03-15', '2027-03-16']);
  for (const bad of [null, {}, { every: 'day', time: '3:00' }, { every: 'day', time: '24:00' }, { every: 'minutes', n: 1 }, { every: 'week', day: 7, time: '03:00' }, { every: 'month', date: 31, time: '03:00' }, { every: 'day', time: '03:00', zone: 'Mars/One' }]) assert.equal(cleanWhen(bad && { zone: ZONE, ...bad }), null);
});

test('a backup is made when it is due, and the oldest ones go', async () => {
  const { ask, give, app, clock, id, report, care, good, again } = await ready();
  assert.equal((await ask('backups/plan', { id, when: { every: 'day', time: '03:00', zone: ZONE }, keep: 2 })).status, 200);
  const ids = [];
  for (let n = 1; n <= 3; n++) {
    clock.t = (await care()).plan.next;
    await again();
    await report();
    const { task } = await give(() => app.look());
    assert.equal(task.action, 'backup');
    assert.match(task.data.key, /^[\w-]{43}$/);
    assert.deepEqual([task.data.app, task.data.away, task.data.drop], ['shop', false, n === 3 ? [NAME(1)] : []]);
    ids.push(task.data.id);
    assert.equal((await give(() => app.look())).task, undefined, 'once');
    await report({ care: [good(task.data.id, n, { dropped: task.data.drop })], doing: [] });
  }
  const { backups } = await care();
  assert.deepEqual(backups.map((b) => [b.id, b.state, b.why, b.files]), [[ids[2], 'good', 'timer', 3], [ids[1], 'good', 'timer', 3]]);
});

test('a backup that fails, or that nobody speaks about, is told to the owner and over after a good one', async () => {
  const { ask, give, clock, id, report, care, mail, good, again } = await ready();
  await ask('mail/save', { host: 'smtp.example.com', port: 465, user: 'u', password: 'p', from: 'deck@example.com' });
  const one = (await give(() => ask('backups/now', { id }))).r.body.backup;
  assert.equal((await ask('backups/now', { id })).body.error, 'care_busy');
  await report({ care: [{ id: one, state: 'failed', text: 'The disk is full.' }], doing: [] });
  await report();
  assert.match(mail.at(-1).text, /The last backup of shop failed\. Open Burgut to see why\./);
  assert.ok(!mail.at(-1).text.includes('disk is full'), 'what a server says stays off email');
  assert.ok((await ask('overview')).body.problems.some((p) => p.text === 'The last backup of shop failed. The disk is full.'), 'an owner sees it on the page');
  const two = (await give(() => ask('backups/now', { id }))).r.body.backup;
  clock.t += 6 * MIN;
  await report({ doing: [two] });
  assert.equal((await care()).backups[0].state, 'running');
  await report({ doing: [] });
  assert.equal((await care()).backups[0].state, 'failed');
  await again();
  const three = (await give(() => ask('backups/now', { id }))).r.body.backup;
  await report({ care: [good(three, 1)], doing: [] });
  assert.match(mail.at(-1).text, /Over: The last backup of shop failed/);
});

test('a restore is a new release with the backup, and needs a fresh passkey', async () => {
  const { ask, give, id, report, care, clock, good } = await ready();
  const b = (await give(() => ask('backups/now', { id }))).r.body.backup;
  assert.equal((await ask('backups/restore', { id, backup: b })).status, 404, 'not while it is being made');
  await report({ care: [good(b, 5)], doing: [] });
  const { r, task } = await give(() => ask('backups/restore', { id, backup: b }));
  assert.equal(r.status, 200);
  assert.deepEqual([task.action, task.data.release, task.data.digest, task.data.restore.name], ['deploy', 2, `sha256:${'a'.repeat(64)}`, NAME(5)]);
  const before = task.data.restore.id;
  await report({ apps: [{ app: 'shop', release: 2, digest: '' }], services: [service('vd-shop-2-1', { app: 'shop', release: 2 })], care: [good(before, 6)], doing: [] });
  const now = await care();
  assert.deepEqual(now.backups.map((x) => [x.why, x.state]), [['restore', 'good'], ['hand', 'good']]);
  assert.ok((await ask('app', { id })).body.releases[0].files);
  assert.equal((await ask('backups/restore', { id, backup: 'x' })).status, 404);
  clock.t += 6 * MIN;
  assert.equal((await ask('backups/restore', { id, backup: b })).body.error, 'fresh');
});

test('a server cannot speak about the backups and jobs of another one', async () => {
  const { ask, give, id, server, care, good } = await ready();
  const b = (await give(() => ask('backups/now', { id }))).r.body.backup, other = await server(ask, 'Other', ['publish']);
  await other.report({ care: [good(b, 1)], doing: [] });
  assert.equal((await care()).backups[0].state, 'running');
});

test('jobs: they run when due, never twice at once, and say how they ended', async () => {
  const { ask, give, app, clock, id, report, care, mail, join, store, again } = await ready();
  await ask('mail/save', { host: 'smtp.example.com', port: 465, user: 'u', password: 'p', from: 'deck@example.com' });
  const save = (more) => ask('jobs/save', { id, name: 'clean-up', command: ['node', 'clean.js', '--key=topsecret'], minutes: 5, when: { every: 'minutes', n: 5, zone: ZONE }, ...more });
  for (const bad of [{ name: 'A b' }, { command: [] }, { command: 'ls' }, { minutes: 0 }, { minutes: 999 }, { when: null }]) assert.equal((await save(bad)).body.error, 'spec', JSON.stringify(bad));
  const job = (await save()).body.job;
  assert.equal((await save()).body.error, 'spec', 'the same name');
  assert.ok(!Buffer.from(store.get('SELECT spec FROM jobs').spec).includes('topsecret'));
  clock.t += 5 * MIN;
  await report();
  const { task } = await give(() => app.look());
  assert.deepEqual([task.action, task.data.job, task.data.command[1], task.data.hide], ['job', 'clean-up', 'clean.js', ['KEY']]);
  clock.t += 5 * MIN;
  await report({ doing: [task.data.id] });
  assert.equal((await give(() => app.look())).task, undefined, 'the first one still runs');
  await report({ care: [{ id: task.data.id, state: 'failed', code: 2, text: 'It ended with code 2.\n\nprivate output' }], doing: [] });
  assert.match(mail.at(-1).text, /The job clean-up of shop failed\. Open Burgut to see why\./);
  assert.ok(!mail.at(-1).text.includes('code 2') && !mail.at(-1).text.includes('private output'));
  assert.equal((await care()).jobs[0].runs[0].text, 'It ended with code 2.\n\nprivate output');
  const viewer = await join('viewer@example.com', 'viewer'), seen = JSON.stringify((await viewer.ask('app/care', { id })).body);
  assert.ok(!seen.includes('private output') && !seen.includes('topsecret'));
  for (const p of ['backups/plan', 'backups/now', 'backups/restore', 'jobs/save', 'jobs/run', 'jobs/remove', 'storage', 'storage/key', 'shell/start', 'shell/open', 'shell/read', 'shell/write']) assert.equal((await viewer.ask(p, { id })).body.error, 'role', p);
  assert.equal((await ask('jobs/remove', { id, job })).body.error, 'fresh');
  await again();
  assert.equal((await ask('jobs/remove', { id, job })).status, 200);
});

test('a backup opens again only with its key and when nothing was changed', async () => {
  const dir = mkdtempSync(`${tmpdir()}/vd-`), key = 'k'.repeat(43);
  try {
    writeFileSync(`${dir}/a`, 'hello '.repeat(10_000));
    const name = await lock(`${dir}/a`, `${dir}/b`, key, 0);
    await unlock(`${dir}/b`, `${dir}/c`, key, name);
    assert.equal(readFileSync(`${dir}/c`, 'utf8'), 'hello '.repeat(10_000));
    await assert.rejects(unlock(`${dir}/b`, `${dir}/c`, 'x'.repeat(43), name), /another key/);
    const bytes = readFileSync(`${dir}/b`);
    bytes[40] ^= 1;
    writeFileSync(`${dir}/b`, bytes);
    await assert.rejects(unlock(`${dir}/b`, `${dir}/c`, key, name), /damaged/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('the storage is tried before it is kept, its secret never comes out, and Burgut saves itself there every day', async () => {
  const files = new Map(), broken = { on: false };
  const askStorage = async (a, method, name, { file, into, query } = {}) => {
    if (broken.on) throw new Error('The storage answered 403 AccessDenied.');
    const path = `${a.url}/${a.bucket}/${a.place}${name}`;
    if (query) return { said: '<UploadId>up1</UploadId>' };
    if (method === 'HEAD') return { said: '', size: files.get(path)?.length };
    if (method === 'PUT') files.set(path, readFileSync(file));
    else if (method === 'GET') writeFileSync(into, files.get(path));
    else files.delete(path);
  };
  const { ask, app, clock, give, id, report, again, s, care, good, server } = await ready({ askStorage });
  const place = { url: 's3.example.com', bucket: 'mine', region: 'ca-east', user: 'AK', secret: 's3-secret' };
  for (const bad of [{ url: 'http://s3.example.com' }, { url: 'https://s3.example.com/x' }, { bucket: '../x' }, { region: 'a b' }, { secret: '' }]) assert.equal((await ask('storage/save', { ...place, ...bad })).status, 400, JSON.stringify(bad));
  broken.on = true;
  assert.match((await ask('storage/save', place)).body.text, /403/);
  assert.equal((await ask('storage')).body.url, null);
  broken.on = false;
  assert.equal((await ask('storage/save', place)).status, 200);
  assert.ok(!JSON.stringify((await ask('storage')).body).includes('s3-secret'));
  assert.equal((await ask('storage/save', { ...place, url: 'other.example.com', secret: '' })).body.error, 'storage_secret', 'an old secret never goes to another address');
  for (let i = 0; i < 100 && !(await ask('storage')).body.self; i++) await new Promise((r) => setTimeout(r, 30)); // it goes on after the answer
  assert.equal(files.size, 1);
  clock.t += 25 * HOUR;
  await app.look();
  assert.equal(files.size, 2);
  assert.ok([...files.keys()].every((k) => /\/mine\/burgut\/deck\/\d{8}T\d{6}Z-[0-9a-f]{32}\.bgt$/.test(k)));
  broken.on = true;
  clock.t += 25 * HOUR;
  await app.look();
  await again();
  assert.match((await ask('overview')).body.problems.map((p) => p.text).join(), /Burgut itself could not be backed up.*403/);
  clock.t += 2 * HOUR;
  broken.on = false;
  await app.look();
  await again();
  assert.ok(!(await ask('overview')).body.problems.some((p) => p.about === 'burgut'));
  await report();
  const { task } = await give(() => ask('backups/now', { id }));
  assert.equal(task.data.look, true, 'the first copy there is fetched again');
  assert.equal(task.data.away, true);
  const master = (await ask('storage/key')).body.key, sent = JSON.stringify(task);
  assert.ok(!sent.includes('s3-secret') && !sent.includes(master), 'a server gets neither the login nor the key of all');

  // The server asks for each step. The link is for one file of its own app.
  const door = async (more, who = s) => (await who.call('storage', { app: 'shop', name: NAME(1), ...more })).body, folder = `https://s3.example.com/mine/burgut/${s.id}/shop/`;
  const { url } = await door({ op: 'put' });
  assert.ok(url.startsWith(`${folder}${NAME(1)}?X-Amz-`) && url.includes('X-Amz-Expires=900') && !url.includes('s3-secret'));
  assert.deepEqual(await door({ op: 'parts' }), { upload: 'up1' });
  assert.match((await door({ op: 'part', upload: 'up1', n: 2 })).url, /partNumber=2&uploadId=up1/);
  files.set(`${folder}${NAME(1)}`, Buffer.from('0123456789'));
  assert.deepEqual([await door({ op: 'end', size: 10 }), (await door({ op: 'end', size: 11 })).error], [{ ok: true }, 'The storage did not keep the whole file.']);
  const other = await server(ask, 'Other', ['publish']);
  for (const bad of [{ app: 'other' }, { name: '../deck/x' }, { name: `../${NAME(1)}` }, { op: 'delete' }, { op: 'part', upload: 'up1', n: 1001 }, { op: 'part', upload: 'a b', n: 1 }, { op: 'end', size: 10, upload: 'up1', tags: ['</ETag>'] }]) assert.ok((await door({ op: 'put', ...bad })).error, JSON.stringify(bad));
  assert.ok((await door({ op: 'get' }, other)).error, 'not the app of another server');
  await s.report({ docker: 'failed', care: [good(task.data.id, 1, { away: true })], doing: [] });
  assert.equal((await care()).backups[0].state, 'good', 'also when Docker did not answer');
  assert.equal((await door({ op: 'get' })).bytes, 10);
  for (const op of ['put', 'parts', 'end', 'stop']) assert.ok((await door({ op, upload: 'up1', size: 10 })).error, 'a finished backup is only read');

  // Old ones go from the storage by the hand of Burgut, and only those beyond the number to keep.
  await ask('backups/plan', { id, when: { every: 'day', time: '03:00', zone: ZONE }, keep: 1 });
  await report();
  const two = (await give(() => ask('backups/now', { id }))).task.data;
  await report({ care: [good(two.id, 2, { away: true, dropped: [NAME(1), NAME(2)] })], doing: [] });
  assert.deepEqual((await care()).backups.map((b) => b.id), [two.id]);
  broken.on = true;
  await app.look();
  assert.ok(files.has(`${folder}${NAME(1)}`));
  broken.on = false;
  await app.look();
  assert.ok(!files.has(`${folder}${NAME(1)}`), 'again a minute later');
  clock.t += 6 * MIN;
  assert.equal((await ask('backups/plan', { id, when: { every: 'day', time: '03:00', zone: ZONE }, keep: 1 })).body.error, 'fresh');
});

test('the command window: a passkey each time, only where the server allows it, one owner, and it closes by itself', async () => {
  const t = await make(), { ask, passkey } = await t.join('owner@example.com', 'owner');
  await ask('mail/save', { host: 'smtp.example.com', port: 465, user: 'u', password: 'p', from: 'deck@example.com' });
  const s = await t.server(ask, 'Web', ['logs']), open = async (by = ask, key = passkey) => by('shell/open', { id: s.id, response: key.use((await by('shell/start', { id: s.id })).body.options) });
  await s.report();
  assert.equal((await open()).body.error, 'shell_off');
  await s.report({ allow: ['shell'] });
  assert.equal((await ask('shell/open', { id: s.id })).body.error, 'passkey', 'not even right after another passkey');
  const other = await t.server(ask, 'Other', ['shell']);
  await other.report();
  assert.equal((await ask('shell/open', { id: s.id, response: passkey.use((await ask('shell/start', { id: other.id })).body.options) })).body.error, 'passkey', 'a passkey for another server');
  const waiting = s.call('next'), opened = open(), { body: { task } } = await waiting;
  assert.equal(task.action, 'shell');
  await s.call('done', { id: task.id, result: '' });
  const { window } = (await opened).body;
  assert.equal(window, task.data.id);
  assert.match(t.mail.at(-1).text, /owner@example\.com opened a command window on Web/);
  assert.equal((await open()).body.error, 'shell_busy');

  const typed = s.call('shell/in', { id: window });
  await ask('shell/write', { window, text: 'ls\n' });
  assert.equal((await typed).body.text, 'ls\n');
  const read = ask('shell/read', { window });
  await s.call('shell/out', { id: window, text: 'a b\n' });
  assert.deepEqual((await read).body, { text: 'a b\n', ended: null });

  const second = await t.join('two@example.com', 'owner');
  for (const p of ['shell/read', 'shell/write']) assert.equal((await second.ask(p, { window, text: 'x' })).status, 404, 'the window of somebody else');
  assert.deepEqual((await other.call('shell/out', { id: window, text: 'x' })).body, { close: true }, 'another server');

  for (let i = 0; i < 10; i++) { t.clock.t += 50_000; await s.call('shell/out', { id: window, text: '.' }); await ask('shell/read', { window }); } // the page is there, nobody types
  t.clock.t += 50_000;
  const now = ask('shell/read', { window });
  await s.call('shell/out', { id: window, text: '.' });
  assert.equal((await now).body.ended, null);
  for (let i = 0; i < 13; i++) { t.clock.t += 50_000; const r = ask('shell/read', { window }); if (i === 12) assert.match((await r).body.ended, /nobody used it/); }
  assert.deepEqual((await s.call('shell/in', { id: window })).body, { text: '', close: true });
  assert.equal((await ask('shell/write', { window, text: 'x' })).status, 404);
  const log = (await ask('team')).body.log.map((l) => l.what);
  assert.ok(log.includes('opened a command window') && log.some((l) => l.startsWith('closed the command window after')));
});

test('a server cannot keep a backup open for links, nor read what is not a good backup', async () => {
  const gone = [], files = new Map();
  const askStorage = async (a, method, name, { file, into, query } = {}) => {
    if (query) return { said: '<UploadId>up1</UploadId>' };
    if (method === 'HEAD') return { said: '', size: files.get(name)?.length };
    if (method === 'PUT') files.set(name, readFileSync(file));
    else if (method === 'GET') writeFileSync(into, files.get(name));
    else if (method === 'DELETE') { gone.push(name); files.delete(name); }
    return { said: '' };
  };
  const { ask, app, clock, give, id, report, s, care, store, again, good } = await ready({ askStorage });
  assert.equal((await ask('storage/save', { url: 's3.example.com', bucket: 'mine', region: 'ca-east', user: 'AK', secret: 's3-secret' })).status, 200);
  await report();
  const b = (await give(() => ask('backups/now', { id }))).task.data.id;
  const door = async (more) => (await s.call('storage', { app: 'shop', name: NAME(1), ...more })).body;
  assert.ok((await door({ op: 'put' })).url);
  assert.ok((await door({ op: 'put', name: NAME(2) })).error, 'only the file it began with');
  assert.ok((await door({ op: 'get' })).error, 'not before it is all there');
  files.set(NAME(1), Buffer.alloc(10));
  assert.ok(!(await door({ op: 'end', size: 10 })).error);
  assert.ok((await door({ op: 'get' })).url, 'once it is all there, it may be read back before it counts as good');
  assert.ok((await door({ op: 'get', name: NAME(3) })).error, 'but nothing else');
  store.run('UPDATE backups SET links = 2000 WHERE id = ?', b);
  assert.match((await door({ op: 'part', upload: 'up1', n: 1 })).error, /too many links/);
  clock.t += 24 * HOUR + MIN;
  await report({ doing: [b] }); // it says it is still at it
  await app.look();
  await again();
  assert.equal((await care()).backups[0].state, 'failed');
  assert.match((await care()).backups[0].text, /more than 24 hours/);
  assert.ok((await door({ op: 'put' })).error, 'over');
  assert.ok(!(await door({ op: 'stop', upload: 'up1' })).error, 'unfinished parts can still be thrown away');
  assert.ok((await door({ op: 'stop', upload: 'up1', name: NAME(4) })).error, 'only of its own backup');
  assert.ok(gone.includes(NAME(1)), 'what it sent leaves the storage');

  // An app removed with its files: its backups leave the storage too.
  store.run("INSERT INTO backups (id, app, at, state, why, text, name, away) VALUES ('bx', ?, ?, 'good', 'hand', x'00', ?, 1)", id, clock.t, NAME(5));
  await report({ doing: [] });
  assert.equal((await give(() => ask('apps/remove', { id, data: true }))).r.status, 200);
  assert.ok(store.get('SELECT 1 x FROM storage_drops WHERE folder = ? AND name = ?', `${s.id}/shop`, NAME(5)));
  void good;
});

test('old good backups stay a week apart, so new ones cannot push all of them out', async () => {
  const { ask, give, clock, id, report, care, good, again } = await ready();
  assert.equal((await ask('backups/plan', { id, when: { every: 'day', time: '03:00', zone: ZONE }, keep: 2 })).status, 200);
  const made = []; // [id, at], oldest first
  for (let n = 1; n <= 20; n++) {
    clock.t += DAY;
    await again();
    await report();
    const { task } = await give(() => ask('backups/now', { id }));
    made.push([task.data.id, clock.t]);
    await report({ care: [good(task.data.id, n, { dropped: task.data.drop })], doing: [] });
  }
  const week = (at) => Math.floor(at / (7 * DAY)), newest = [...made].reverse(), stay = new Set(newest.slice(0, 2).map(([b]) => b));
  for (let w = 0; w < 4; w++) { const b = newest.find(([, at]) => week(at) === week(clock.t) - w); if (b) stay.add(b[0]); }
  assert.deepEqual((await care()).backups.map((b) => b.id), newest.filter(([b]) => stay.has(b)).map(([b]) => b), 'the 2 newest, and the newest of each of the weeks before');
  assert.ok(stay.size >= 4);
});

test('no good backup for longer than the plan allows is a problem', async () => {
  const { ask, give, clock, id, report, again } = await ready();
  assert.equal((await ask('backups/plan', { id, when: { every: 'day', time: '03:00', zone: ZONE }, keep: 2 })).status, 200);
  const b = (await give(() => ask('backups/now', { id }))).task.data.id;
  await report({ care: [{ id: b, state: 'good', text: '', name: NAME(1), bytes: 1, files: 1, size: 1, still: 0, away: false }], doing: [] });
  clock.t += 2 * DAY + HOUR;
  await report();
  await again();
  assert.ok((await ask('overview')).body.problems.some((p) => p.text === 'shop has had no good backup for 2 days.'));
});

test('the time without a good backup follows the plan: two days for a daily one, two weeks for a weekly one', async () => {
  for (const [when, quiet, late] of [[{ every: 'day', time: '03:00' }, DAY + 20 * HOUR, 2 * DAY + HOUR], [{ every: 'week', day: 1, time: '03:00' }, 10 * DAY, 15 * DAY]]) {
    const { ask, give, clock, id, report, again } = await ready();
    assert.equal((await ask('backups/plan', { id, when: { ...when, zone: ZONE }, keep: 2 })).status, 200);
    const b = (await give(() => ask('backups/now', { id }))).task.data.id;
    await report({ care: [{ id: b, state: 'good', text: '', name: NAME(1), bytes: 1, files: 1, size: 1, still: 0, away: false }], doing: [] });
    const stale = async () => (await ask('overview')).body.problems.some((p) => /no good backup/.test(p.text));
    clock.t += quiet;
    await report();
    await again();
    assert.equal(await stale(), false, `${when.every}: not yet`);
    clock.t += late - quiet;
    await report();
    await again();
    assert.equal(await stale(), true, `${when.every}: now`);
  }
});

test('an owner takes a backup of Burgut home: a fresh check, one at a time, logged, told, and it comes back with burgut restore', async () => {
  const t = await make();
  const { ask, passkey } = await t.join('owner@example.com', 'owner');
  await ask('mail/save', { host: 'smtp.example.com', port: 465, user: 'u', password: 'p', from: 'deck@example.com' });
  const viewer = await t.join('viewer@example.com', 'viewer');
  assert.equal((await viewer.ask('storage/download')).body.error, 'role', 'not for roles, not even one that sees Settings');
  const again = async () => ask('again', { response: passkey.use((await ask('again/start')).body.options) });

  const r = await ask('storage/download');
  assert.equal(r.status, 200);
  assert.match(r.name, COPY);
  assert.ok(existsSync(r.file));
  assert.equal((await ask('storage/download')).body.error, 'care_busy', 'one at a time');
  assert.match(t.store.get('SELECT what FROM log ORDER BY id DESC LIMIT 1').what, /downloaded a backup of Burgut/);
  const told = t.mail.at(-1);
  assert.match(told.subject, /a backup of Burgut was downloaded/);
  assert.match(told.text, /by owner@example\.com/);

  // The file is what "sudo burgut restore" takes: the key, a new line, the backup.
  const key = (await ask('storage/key')).body.key, dir = mkdtempSync(join(tmpdir(), 'burgut-restore-')), db = join(dir, 'deck.db');
  try {
    const out = spawnSync(process.execPath, ['--no-warnings', 'bin/deck.js', 'restore', r.name], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, DATABASE: db }, input: Buffer.concat([Buffer.from(`${key}\n`), readFileSync(r.file)]),
    });
    assert.equal(out.status, 0, String(out.stderr));
    assert.equal(String(out.stdout).trim(), t.secret);
    assert.match(String(out.stderr), /Owner\s+owner@example\.com/);
    const back = openStore(db);
    assert.equal(back.get("SELECT count(*) n FROM staff WHERE role = 'owner'").n, 1);
    assert.equal(back.get('SELECT count(*) n FROM staff_sessions').n, 0, 'sessions of then do not open again');
    back.close();
    const renamed = spawnSync(process.execPath, ['--no-warnings', 'bin/deck.js', 'restore', r.name.replace('.bgt', ' (1).bgt')], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, DATABASE: join(dir, 'renamed.db') }, input: Buffer.concat([Buffer.from(`${key}\n`), readFileSync(r.file)]),
    });
    assert.equal(renamed.status, 0, `a browser may rename a second download: ${renamed.stderr}`);
    const wrong = spawnSync(process.execPath, ['--no-warnings', 'bin/deck.js', 'restore', r.name], {
      cwd: new URL('..', import.meta.url), env: { ...process.env, DATABASE: join(dir, 'other.db') }, input: Buffer.concat([Buffer.from('not-the-key\n'), readFileSync(r.file)]),
    });
    assert.equal(wrong.status, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  r.done();
  assert.ok(!existsSync(r.file), 'deleted after it was sent');

  t.clock.t += 6 * MIN;
  assert.equal((await ask('storage/download')).body.error, 'fresh', 'an old check is not enough');
  await again();
  for (let n = 2; n <= 6; n++) { const x = await ask('storage/download'); assert.equal(x.status, 200, `download ${n}`); x.done(); }
  assert.equal((await ask('storage/download')).body.error, 'wait', 'six an hour');
});
