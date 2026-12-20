import assert from 'node:assert/strict';
import { test } from 'node:test';

import { quantile } from '../src/apps.js';
import { readCompose } from '../src/spec.js';
import { HOUR, make, MIN, service } from './kit.mjs';

const SPEC = { image: 'ghcr.io/me/shop:1', port: 8080, domains: ['https://Shop.Example.com/'], env: [{ name: 'MODE', value: 'live', secret: false }, { name: 'KEY', value: 'very-secret', secret: true }], volumes: [], copies: 2, memory: 256, cpu: 0.5, command: [], check: '/health', login: null };
const DIGEST = `sha256:${'a'.repeat(64)}`;

async function ready(allow = ['publish']) {
  const names = {};
  const t = await make({ resolve: { v4: async (d) => names[d]?.four ?? [], v6: async (d) => names[d]?.six ?? [] } });
  const { ask } = await t.join('owner@example.com', 'owner');
  await ask('mail/save', { host: 'smtp.example.com', port: 465, user: 'u', password: 'p', from: 'deck@example.com' });
  const s = await t.server(ask, 'Web', allow);
  await s.report();
  /** Calls the page and answers the task as the helper does. */
  const give = async (path, body, answer = { result: '' }) => {
    const waiting = s.call('next'), asked = ask(path, body);
    const first = await Promise.race([waiting, asked.then((r) => ({ refused: r }))]);
    if (first.refused) { await s.call('next', {}, 'x'); return { r: first.refused }; }
    await s.call('done', { id: first.body.task.id, ...answer });
    return { r: await asked, task: first.body.task };
  };
  const put = async (spec = {}, more = {}) => give('apps/save', { server: s.id, name: 'shop', spec: { ...SPEC, ...spec }, ...more });
  const copies = (n, release, state = 'running') => Array.from({ length: n }, (_, i) => service(`vd-shop-${release}-${i + 1}`, { app: 'shop', release, state }));
  const live = (release, n = 2, more = {}) => s.report({ services: copies(n, release), apps: [{ app: 'shop', release, digest: DIGEST, news: { release, state: 'live', text: '' }, ...more }] });
  return { ...t, ask, s, give, put, copies, live, names };
}

test('an app goes online: the task has everything, the page never gets the secret back', async () => {
  const { ask, put, live, store } = await ready();
  const { r, task } = await put();
  assert.equal(r.status, 200);
  assert.equal(task.action, 'deploy');
  assert.deepEqual(task.data, { restore: null, app: 'shop', group: 'shop', alias: 'shop', release: 1, image: 'ghcr.io/me/shop:1', digest: null, copies: 2, port: 8080, memory: 256, cpu: 0.5, check: '/health', domains: ['shop.example.com'],
    env: [['MODE', 'live', false], ['KEY', 'very-secret', true]], volumes: [], command: [], login: null });
  assert.equal((await ask('app', { id: r.body.id })).body.live, null);
  await live(1);
  const { body } = await ask('app', { id: r.body.id });
  assert.deepEqual([body.live, body.works, body.releases[0].state], [1, 2, 'live']);
  assert.equal(body.spec.env[1].value, null);
  assert.ok(!JSON.stringify(body).includes('very-secret'));
  assert.ok(!Buffer.from(store.get('SELECT spec FROM releases').spec).includes('very-secret'), 'sealed in the database');
});

test('a release that fails leaves the old one live and says why', async () => {
  const { ask, put, live, s, copies } = await ready();
  const id = (await put()).r.body.id;
  await live(1);
  const { task } = await put({ image: 'ghcr.io/me/shop:2', env: [{ name: 'KEY', value: null, secret: true }] }, { id });
  assert.equal(task.data.env[0][1], 'very-secret', 'a secret left empty stays');
  assert.equal((await put({}, { id })).r.body.error, 'busy');
  await s.report({ services: copies(2, 1), apps: [{ app: 'shop', release: 1, digest: DIGEST, news: { release: 2, state: 'checking', text: '' } }] });
  assert.equal((await ask('app', { id })).body.last.state, 'checking');
  await s.report({ services: copies(2, 1), apps: [{ app: 'shop', release: 1, digest: DIGEST, news: { release: 2, state: 'failed', text: 'It stopped.\n\nlast line' } }] });
  const { body } = await ask('app', { id });
  assert.deepEqual([body.live, body.image, body.releases[0].state, body.releases[0].text], [1, 'ghcr.io/me/shop:1', 'failed', 'It stopped.\n\nlast line']);
});

test('going back asks for exactly the earlier image and settings', async () => {
  const { ask, put, live, give } = await ready();
  const id = (await put()).r.body.id;
  await live(1);
  await put({ image: 'ghcr.io/me/shop:2', domains: [] }, { id });
  await live(2);
  for (const n of [2, 3, '1', null]) assert.equal((await ask('apps/back', { id, n })).status, 404);
  const { task } = await give('apps/back', { id, n: 1 });
  assert.deepEqual([task.data.release, task.data.image, task.data.digest, task.data.domains], [3, 'ghcr.io/me/shop:1', DIGEST, ['shop.example.com']]);
  await live(3);
  const update = await give('apps/update', { id });
  assert.deepEqual([update.task.data.release, update.task.data.digest], [4, null], 'an update takes the newest image');
});

test('the server decides: without its permission, or silent, nothing is published', async () => {
  const { ask, s, put, clock } = await ready([]);
  const { r } = await put();
  assert.match((await ask('app', { id: r.body.id })).body.releases[0].text, /does not allow/);
  await s.report({ allow: ['publish'] });
  clock.t += 10 * MIN;
  await ask('again'); // the passkey is older than five minutes
  assert.equal((await ask('apps/update', { id: r.body.id })).body.error, 'fresh');
});

test('viewers see how apps do, not what is in them, and change nothing', async () => {
  const { put, live, join } = await ready();
  const id = (await put()).r.body.id;
  await live(1);
  const viewer = await join('viewer@example.com', 'viewer');
  const { body } = await viewer.ask('app', { id });
  assert.deepEqual([body.live, body.spec], [1, null]);
  for (const p of ['apps/save', 'apps/update', 'apps/back', 'apps/remove', 'apps/compose', 'app/dns']) assert.equal((await viewer.ask(p, { id })).body.error, 'role');
});

test('wrong specs are refused in words', async () => {
  const { ask, s } = await ready();
  const bad = async (spec, more = {}) => { const r = await ask('apps/save', { server: s.id, name: 'shop', spec: { ...SPEC, ...spec }, ...more }); assert.deepEqual([r.status, r.body.error], [400, 'spec'], JSON.stringify(spec)); return r.body.text; };
  for (const image of ['', 'Shop', 'a b', '../x', 'x@sha256:1', 'nginx:1\nx', 'nginx;rm', null]) await bad({ image });
  for (const d of ['shop', 'a.b/c', '1.2.3.4', 'x.example.com:80', 'a{b}.example.com', 'shop.example.com\n{']) assert.match(await bad({ domains: [d] }), /address/);
  assert.match(await bad({ domains: ['deck.test.example'] }), /Burgut itself/);
  for (const name of ['', 'A', '-a', 'a b', 'a/../b', 'x'.repeat(31)]) await bad({}, { name });
  for (const path of ['data', '/a/../b', '/', '/a b', '/a:ro']) await bad({ copies: 1, volumes: [{ name: 'data', path }] });
  assert.match(await bad({ volumes: [{ name: 'data', path: '/data' }] }), /one copy/);
  for (const x of [{ env: [{ name: 'A=B', value: '1' }] }, { env: [{ name: 'A', value: null, secret: true }] }, { copies: 11 }, { memory: 1 }, { cpu: 'x' }, { port: 70000 }, { check: 'health' }, { login: { user: 'me' } }, { env: [{ name: 'A', value: 'x'.repeat(20_001) }] }]) await bad(x);
  assert.equal((await ask('apps')).body.apps.length, 0);
});

test('two apps cannot have the same name or address', async () => {
  const { put } = await ready();
  await put();
  assert.match((await put({ domains: [] })).r.body.text, /already an app/);
  assert.match((await put({}, { name: 'other' })).r.body.text, /belongs to shop/);
  assert.match((await put({ domains: [] }, { name: 'other', group: 'shop', alias: 'shop' })).r.body.text, /already reached/);
});

test('alerts: a copy missing, many failed answers, out of memory; a new release is not a vanished service', async () => {
  const { put, live, s, copies, mail, clock, ask } = await ready();
  await put();
  await live(1);
  await live(2); // a release Burgut does not know
  await s.report({ services: copies(2, 1), apps: [] });
  assert.equal((await ask('server', { id: s.id })).body.report.services.length, 2, 'nothing called gone');
  mail.length = 0;
  const later = async (more) => { clock.t += MIN; await s.report({ services: copies(2, 1), apps: [], ...more }); await new Promise((r) => setImmediate(r)); };
  for (let i = 0; i < 3; i++) await later({ services: [...copies(1, 1), ...copies(2, 1, 'exited').slice(1)] });
  assert.match(mail.at(-1).text, /shop: only 1 of its 2 copies work/);
  await later();
  assert.match(mail.at(-1).subject, /Solved/);
  const visits = (n, bad) => [{ app: 'shop', release: 1, digest: DIGEST, visits: { n, wrong: 0, bad, times: [n, ...Array(11).fill(0)] } }];
  mail.length = 0;
  for (let i = 0; i < 3; i++) await later({ apps: visits(5, 1) });
  assert.equal(mail.length, 0, 'too few visits to say');
  for (let i = 0; i < 4; i++) await later({ apps: visits(50, 10) });
  assert.match(mail.at(-1).text, /shop: \d+% of its answers/);
  mail.length = 0;
  await later({ services: [...copies(2, 1), service('db', { oom: 1, limit: 64 * 1024 ** 2 })] });
  assert.match(mail[0].text, /A service ran out of memory\. Open Burgut to see which\./, 'service names come from the server: not in emails');
  assert.ok(!mail[0].text.includes('db'));
  assert.ok((await ask('server', { id: s.id })).body.list.some((p) => /db ran out of memory: it needed more than its limit of 64 MB/.test(p.text)), 'but on the page of an owner');
  for (let i = 1; i <= 3; i++) await later({ services: [...copies(2, 1), service('db'), service('loop', { restarts: i })] });
  await later({ services: [...copies(2, 1), service('db'), service('loop', { restarts: 4 })] });
  assert.ok((await ask('server', { id: s.id })).body.list.some((p) => /loop keeps stopping/.test(p.text)));
});

test('graphs: visits add up at every size, and speed comes from the groups', async () => {
  const { put, live, ask, clock, s, copies } = await ready();
  const id = (await put()).r.body.id, times = [0, 0, 0, 50, 50, 0, 0, 0, 0, 0, 0, 0];
  clock.t = Math.floor(clock.t / HOUR) * HOUR;
  for (let i = 0; i < 5; i++) { await live(1, 2, { visits: { n: 100, wrong: 3, bad: 1, times } }); clock.t += MIN; }
  for (const [range, n] of [['hour', 100], ['day', 500], ['month', 500]]) {
    const { body } = await ask('app/history', { id, range });
    assert.deepEqual([body.visits[0].n, body.visits[0].half, body.visits[0].most], [n, 50, 95]);
  }
  assert.equal((await ask('app/history', { id, range: 'hour' })).body.rows[0].memory, 10, 'both copies together');
  assert.equal((await ask('service/history', { id: s.id, service: 'app:shop', range: 'hour' })).body.rows.length, 5);
  for (const v of [null, { times: 'x' }, { n: -5, bad: 1e99, times: [NaN, 'a'] }]) await s.report({ services: copies(2, 1), apps: [null, { app: {} }, { app: 'shop', visits: v }] });
  assert.equal(quantile([0, 0], 0.5), null);
});

test('a release nobody speaks about fails in the end; removing asks the server first', async () => {
  const lost = await ready();
  await lost.put();
  lost.clock.t += 31 * MIN;
  await lost.app.look();
  assert.equal(lost.store.get('SELECT state FROM releases').state, 'failed');
  const t = await ready();
  const other = (await t.put()).r.body.id;
  await t.live(1);
  const failed = await t.give('apps/remove', { id: other }, { error: 'It is still being removed.' });
  assert.equal(failed.r.status, 502);
  assert.equal((await t.ask('apps')).body.apps.length, 1);
  const gone = await t.give('apps/remove', { id: other, data: true });
  assert.deepEqual(gone.task.data, { app: 'shop', data: true });
  assert.equal((await t.ask('apps')).body.apps.length, 0);
});

test('the record to add for an address', async () => {
  const { put, ask, s, names } = await ready();
  await s.report({ ip: '10.0.0.5' });
  const id = (await put()).r.body.id, look = async () => { const { body } = await ask('app/dns', { id }); return [body.ip, body.domains[0].state, body.domains[0].found]; };
  assert.deepEqual(await look(), [null, 'missing', []], 'an inside address helps nobody');
  await s.report({ ip: '51.1.2.3' });
  names['shop.example.com'] = { four: ['104.1.1.1'] };
  assert.deepEqual(await look(), ['51.1.2.3', 'other', ['104.1.1.1']]);
  names['shop.example.com'] = { four: ['51.1.2.3'], six: ['2606::1'] };
  assert.equal((await look())[1], 'other', 'a wrong IPv6 record also leads people away');
  names['shop.example.com'] = { four: ['51.1.2.3'] };
  assert.equal((await look())[1], 'ok');
});

test('a Compose file becomes apps; what would touch the server is refused', () => {
  const r = readCompose(`
services:
  web:
    image: ghcr.io/me/shop:\${TAG:-2}
    depends_on: [db]
    ports: ["8080:3000"]
    environment:
      DATABASE_URL: postgres://u:\${DB_PASSWORD}@db/shop
      MODE: live
    deploy: { replicas: 2, resources: { limits: { memory: 256M, cpus: "0.5" } } }
    command: node "my server.js" --fast
  db:
    image: postgres:17
    restart: always
    volumes: ["pg_data:/var/lib/postgresql/data"]
    environment: ["POSTGRES_PASSWORD"]
volumes: { pg_data: }
`, 'shop');
  const [db, web] = r.apps;
  assert.deepEqual([db.name, db.alias, db.group, web.name, web.alias, web.group], ['shop-db', 'db', 'shop', 'shop-web', 'web', 'shop']);
  assert.deepEqual(r.missing.sort(), ['DB_PASSWORD', 'POSTGRES_PASSWORD']);
  assert.deepEqual([web.spec.image, web.spec.port, web.spec.copies, web.spec.memory, web.spec.cpu, web.spec.command], ['ghcr.io/me/shop:2', 3000, 2, 256, 0.5, ['node', 'my server.js', '--fast']]);
  assert.deepEqual(db.spec.volumes, [{ name: 'pg-data', path: '/var/lib/postgresql/data' }]);
  assert.ok(web.spec.env[0].secret && !web.spec.env[1].secret && db.spec.env[0].secret);
  const one = (more) => `services:\n  a:\n    image: x\n    ${more}`;
  for (const bad of ['', 'services:', 'x: [', 'a: 1', 'services: { a: { build: . } }', one('build: .'), one('privileged: true'), one('network_mode: host'), one('volumes: ["/var/run/docker.sock:/s"]'), one('volumes: ["./a:/a"]'),
    one('volumes: [{type: bind, source: /etc, target: /e}]'), one('cap_add: [ALL]'), one('devices: [/dev/sda]'), one('pid: host'), one('env_file: .env'), one('user: root'), 'services: {a: {image: x}}\ninclude: [b]', `${one('depends_on: [b]')}\n  b: {image: x, depends_on: [a]}`,
    `a: &a [x,x]\nb: &b [${'*a,'.repeat(30)}]\nservices: {a: {image: x}}`]) assert.throws(() => readCompose(bad, 'shop'), { name: 'Error' }, bad);
});

test('names that would lead the web server astray, and a registry password for somebody else, are refused', async () => {
  const { ask, s, put, live } = await ready();
  for (const alias of ['vd-shop-1-1', 'burgut-console', 'BURGUT', 'acme.example.com', 'a b']) {
    const r = await ask('apps/save', { server: s.id, name: 'shop', alias, spec: SPEC });
    assert.equal(r.body.error, 'spec', alias);
  }
  assert.equal((await ask('apps/save', { server: s.id, name: 'burgut', spec: SPEC })).body.error, 'spec');
  const id = (await put({ login: { user: 'me', password: 'registry-pass' } })).r.body.id;
  await live(1);
  const moved = await ask('apps/save', { id, spec: { ...SPEC, image: 'evil.example/me/shop:1', login: { user: 'me' } } });
  assert.match(moved.body.text, /password or token/);
  const { task } = await put({ image: 'ghcr.io/me/shop:2', login: { user: 'me' } }, { id });
  assert.deepEqual(task.data.login, ['me', 'registry-pass']);
});

test('why a release failed is sealed in the database', async () => {
  const { put, s, ask, store } = await ready();
  const id = (await put()).r.body.id;
  await s.report({ apps: [{ app: 'shop', release: 0, news: { release: 1, state: 'failed', text: 'a line of the log' } }] });
  assert.ok(!Buffer.from(store.get('SELECT text FROM releases').text).includes('a line'));
  assert.equal((await ask('app', { id })).body.releases[0].text, 'a line of the log');
});

test('one server in the wrong hands cannot fill Burgut or the mailbox', async () => {
  const { s, put, live, ask, store, clock, mail, app } = await ready();
  const id = (await put()).r.body.id, huge = { n: 1e300, wrong: 2 ** 53, bad: 1e18, times: Array(12).fill(2 ** 53) };
  await live(1);
  for (let i = 0; i < 25; i++) assert.equal((await live(1, 2, { visits: { ...huge, n: 2 ** 53 } })).status, 200);
  assert.equal((await ask('app/history', { id, range: 'hour' })).status, 200);
  store.run('UPDATE visits SET n = 1000000000000, bad = 1000000000000');
  clock.t += MIN;
  assert.equal((await live(1, 2, { visits: { ...huge, n: 1 } })).status, 200);
  let last;
  for (let i = 0; i < 40; i++) last = await s.report();
  assert.equal(last.status, 429, 'too many reports in a minute');
  mail.length = 0;
  for (let i = 0; i < 60; i++) {
    clock.t += MIN / 4;
    const r = await s.report({ services: Array.from({ length: 200 }, (_, k) => service(`x${i}-${k}`, { oom: 1 })) });
    assert.equal(r.status, 200);
  }
  assert.ok(mail.length <= 18, `${mail.length} emails in 15 minutes`);
  assert.equal((await ask('server', { id: s.id })).body.report.services.length, 200);
  assert.ok((await ask('server', { id: s.id })).body.list.length <= 100);
  assert.ok(store.get('SELECT count(DISTINCT service) n FROM service_readings').n <= 1000);
  assert.deepEqual(app.room({ path: '/helper/report' }), { most: 4_000, known: false }, 'a stranger gets no room');
  assert.deepEqual(app.room({ path: '/helper/report', auth: 'Bearer x' }), { most: 4_000, known: false });
  assert.deepEqual(app.room({ path: '/api/apps/save', cookies: 'x' }), { most: 4_000, known: false });
  assert.deepEqual(app.room({ path: '/api/invite' }), { most: 8_000, known: false }, 'room for a new passkey');
});

test('what a Compose file asks for and Burgut cannot do is refused or said', () => {
  const read = (more, top = '') => readCompose(`services:\n  a:\n    image: x\n    ${more}\n${top}`, 'shop');
  for (const [more, top] of [['networks: [n]', 'networks: { n: { internal: true } }'], ['networks: [n]', 'networks: { n: { external: true } }'], ['volumes: ["d:/d"]', 'volumes: { d: { external: true } }'], ['volumes: ["d:/d"]', 'volumes: { d: { driver_opts: { type: nfs } } }'],
    ['volumes: ["d:/d:ro,z"]'], ['environment: { A: "${B:-${C}}" }'], ['environment: { A: "${B:-x$C}" }']]) assert.throws(() => read(more, top), /Burgut|volume/, more);
  const has = (r, what) => assert.ok(r.notes.some((n) => what.test(n)), `${what} in ${r.notes}`);
  has(read('security_opt: ["seccomp:strict.json"]'), /security_opt/);
  has(read('deploy: { mode: global, resources: { limits: { pids: 5 } } }'), /mode/);
  has(read('cap_drop: [ALL]'), /cap_drop/);
  has(read('volumes: ["d:/d"]', 'volumes: { d: { name: old } }'), /starts empty/);
  has(readCompose('services: { a: { image: x, networks: [front] }, b: { image: x, networks: [back] } }', 'shop'), /all of them can reach/);
  const env = read('environment: { API_URI: x, LINK: "redis://u:p@h", STRIPE_SK: x, MODE: live }').apps[0].spec.env;
  assert.deepEqual(env.map((e) => e.secret), [true, true, true, false]);
  const began = Date.now();
  assert.throws(() => read(`environment: { A: "${'${A:-'.repeat(3900)}" }`), /cannot read/);
  assert.throws(() => read(`command: "${'${A:-'.repeat(10_000)}"`), /too long/);
  assert.ok(Date.now() - began < 1000);
});
