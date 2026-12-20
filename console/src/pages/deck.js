import { appsPage, appRow } from './apps.js';
import { storageCard } from './care.js';
import { $, ago, at, banner, button, card, empty, field, h, icon, lines, many, meter, number, open, pill, ram, say, size, sure, table, tile, time } from './kit.js';
import { commandWindow } from './shell.js';

const WORDS = {
  offline: 'No connection. Try again.', passkey: 'That passkey did not work. Try again.', cancelled: 'No passkey was used.', recovery: 'That recovery code is not right, or it was used before.',
  invite: 'This invitation was used or is too old. Ask for a new one.', wait: 'Too many tries. Wait 10 minutes.', role: 'Only an owner can do this.', email: 'Check the email address.',
  gone: 'This is not there any more.', member: 'This person is already on the team.', last_passkey: 'Add another passkey first. Without one you could not sign in.',
  limit: 'Use whole numbers from 10 to 99.', search: 'Use at most 200 characters and 7 days.',
  name: 'Give it a name.', url: 'Check the address. It looks like https://example.com', url_inward: 'That address leads to the machine Burgut runs on, or to its cloud. Burgut does not ask there.', most: 'That is the most Burgut can watch.',
  silent: 'The server is silent, so it cannot do this now.', not_allowed: 'This server only allows watching. See “What Burgut may do” on this page.', slow: 'The server did not answer in time. Look at the page again in a minute.', failed: 'The server could not do it.', busy: 'A release of this app is on its way. Wait until it is done.', body: 'This is too much at once.',
  care_busy: 'This is already running.',
  storage_url: 'Check the address. It looks like https://s3.example.com', storage_bucket: 'Check the name of the bucket.', storage_region: 'Check the region. It looks like ca-central-1.', storage_secret: 'Type both keys.', storage_test: 'Burgut could not write a file there and read it back, so nothing was saved.',
  shell_off: 'This server does not allow a command window.', shell_busy: 'A command window is already open on this server.', shell_long: 'This is too long.',
  mail_host: 'Check the mail server’s name.', mail_port: 'Check the port. Usually it is 465 or 587.', mail_from: 'Check the sender’s address.', mail_password: 'Type the password.', mail_test: 'The test email could not be sent, so nothing was saved. Check the name, port, user and password.',
};
export const words = (error) => WORDS[error] ?? 'Something went wrong. Try again.';
class Refused extends Error {}

let me = null;

export async function post(path, body = {}) {
  let r;
  try {
    r = await fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new Refused('offline');
  }
  const answer = await r.json().catch(() => ({}));
  if (r.ok) return answer;
  throw new Refused(answer.error ?? 'server', { cause: answer.text });
}
/** Asks the server. Uses the passkey again when the step needs it, and goes to the sign-in page when the session ended. */
export async function api(path, body) {
  try {
    return await post(path, body);
  } catch (err) {
    if (err.message === 'fresh') {
      await post('again', { response: await usePasskey((await post('again/start')).options) });
      return post(path, body);
    }
    if (['signed_out', 'add_passkey'].includes(err.message)) { me = null; void begin(); }
    throw err;
  }
}
export const usePasskey = (options) => navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) }).then((c) => c.toJSON(), () => { throw new Refused('cancelled'); });
const newPasskey = (options) => navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) }).then((c) => c.toJSON(), () => { throw new Refused('cancelled'); });
const thisDevice = () => navigator.userAgentData?.platform || (/iPhone|iPad|Mac|Android|Linux|Windows/.exec(navigator.userAgent)?.[0] ?? 'Passkey');

/** Runs a step from a button: no double clicks, and an error in words, in `error` or at the bottom of the page. */
export async function run(button, step, error) {
  if (button) button.disabled = true;
  if (error) error.textContent = '';
  try {
    return await step();
  } catch (err) {
    if (!(err instanceof Refused)) console.error(err);
    if (err.message !== 'signed_out') (error ? (text) => (error.textContent = text) : say)(err.message === 'spec' ? err.cause : words(err.message) + (err.cause ? ` (${err.cause})` : ''));
  } finally {
    if (button) button.disabled = false;
  }
}
export const step = (work, error) => (e) => void run(e.currentTarget, work, error);

// ---- Signing in ----

const door = (title, ...rest) => $('app').replaceChildren(h('main', { class: 'door' }, h('div', { class: 'word' }, 'Burgut'), h('h1', {}, title), ...rest));
const showCodes = (codes) => open('Your recovery codes', (close) => [
  h('p', { class: 'mut' }, 'Each one lets you in once if you lose your passkeys. Print them or write them down, and keep them away from your computer. They are shown only now.'),
  h('ul', { class: 'codes' }, codes.map((c) => h('li', {}, c))),
  h('div', { class: 'btns' }, button('Print', () => print()), button('I saved them', () => close(true), 'fill')),
]);

function signInPage() {
  const error = h('p', { class: 'error', role: 'alert' });
  const code = h('input', { autocomplete: 'off', spellcheck: 'false', placeholder: 'XXXX-XXXX-XXXX-XXXX' });
  door('Sign in',
    h('p', { class: 'mut' }, 'Use your passkey: your fingerprint, face, PIN or security key.'),
    button('Sign in with a passkey', step(async () => {
      await post('login', { response: await usePasskey((await post('login/start')).options) });
      await begin();
    }, error), 'fill'), error,
    h('details', {}, h('summary', {}, 'I lost my passkeys'), h('form', { class: 'form', onsubmit: (e) => {
      e.preventDefault();
      void run(e.target.querySelector('button'), async () => { await post('recover', { code: code.value }); await begin(); }, error);
    } }, field('Recovery code', code), h('button', { class: 'btn' }, 'Use the code'), h('p', { class: 'mut small' }, 'Viewers have no codes: ask an owner for a new invitation. An owner who lost everything can run “burgut owner” on the server.'))));
}

function addPasskeyPage() {
  const error = h('p', { class: 'error', role: 'alert' });
  door('Add a new passkey', h('p', { class: 'mut' }, 'You came in with a recovery code. Make a passkey on this device to go on.'),
    button('Make a passkey', step(async () => {
      await post('keys/add', { response: await newPasskey((await post('keys/start')).options), label: thisDevice() });
      await begin();
      location.hash = 'me';
    }, error), 'fill'), error, button('Sign out', step(signOut)));
}

async function invitePage(token) {
  const error = h('p', { class: 'error', role: 'alert' });
  let invite;
  try {
    invite = await post('invite/start', { token });
  } catch (err) {
    return door('This link does not work', h('p', { class: 'mut' }, words(err.message)));
  }
  door(`Join as ${invite.role === 'owner' ? 'an owner' : 'a viewer'}`,
    h('p', { class: 'mut' }, `You are joining as ${invite.email}. There is no password: your device makes a passkey, and you open it with your fingerprint, face or PIN.`),
    button('Make a passkey and join', step(async () => {
      const { options } = await post('invite/start', { token });
      const { codes } = await post('invite', { token, response: await newPasskey(options), label: thisDevice() });
      if (codes.length) await showCodes(codes);
      await begin();
    }, error), 'fill'), error);
}

async function signOut() {
  await post('leave').catch(() => undefined);
  me = null;
  signInPage();
}

// ---- The frame ----

const PAGES = [
  ['overview', 'Overview', overviewPage], ['servers', 'Servers', serversPage], ['apps', 'Apps', appsPage], ['errors', 'Errors', errorsPage, 'owner'], ['logs', 'Logs', logsPage, 'owner'], ['sites', 'Websites', sitesPage],
  ['team', 'Team', teamPage, 'owner'], ['settings', 'Settings', settingsPage, 'owner'], ['me', 'Your sign-in', mePage],
];
const mine = () => PAGES.filter((p) => !p[3] || p[3] === me.role);
const place = () => {
  const [name, id, more] = location.hash.slice(1).split('/');
  return { page: mine().find((p) => p[0] === name) ?? PAGES[0], id, more: more && decodeURIComponent(more) };
};

/** Set by a page: what to do again every 30 seconds while it is open. */
let refresh = null;
/** Set by a page: whether something is on its way now, so that it looks every 3 seconds. */
let soon = null;
let shown = 0;

async function go() {
  if (!me) return;
  const turn = ++shown;
  refresh = soon = null;
  const { page, id, more } = place();
  for (const a of document.querySelectorAll('.side nav a')) a.toggleAttribute('aria-current', a.hash === `#${page[0]}`);
  document.title = `${page[1]} · Burgut`;
  const main = document.querySelector('main');
  try {
    const { body, again, soon: moving } = await page[2](id, more);
    if (turn !== shown) return; // another page was opened meanwhile
    main.replaceChildren(...body.flat().filter(Boolean));
    refresh = again ?? null;
    soon = moving ?? null;
  } catch (err) {
    if (!(err instanceof Refused)) console.error(err);
    if (turn === shown && me) main.replaceChildren(heading(page[1]), h('section', { class: 'card' }, empty(words(err.message))));
  }
}
/** Draws the page again after a change, in place. */
export const redraw = () => go();
export const heading = (title, ...more) => h('div', { class: 'head' }, h('h1', {}, title), ...more);

async function begin() {
  const token = /^#invite=([\w-]{43})$/.exec(location.hash)?.[1];
  if (location.hash.startsWith('#invite=')) history.replaceState(null, '', '/'); // the link must not stay in the history
  if (token) return invitePage(token);
  try {
    me = { ...(await post('me')), ...(await post('about').catch(() => ({}))) };
  } catch {
    return signInPage();
  }
  if (me.limited) { me = null; return addPasskeyPage(); }
  $('app').replaceChildren(h('div', { class: 'frame' },
    h('div', { class: 'side' }, h('div', { class: 'word' }, 'Burgut'),
      h('nav', { 'aria-label': 'Pages' }, mine().map(([id, title]) => h('a', { href: `#${id}` }, icon(id), title))),
      h('div', { class: 'who small' }, h('div', {}, me.email), h('div', { class: 'mut' }, me.role === 'owner' ? 'Owner' : 'Viewer'))),
    h('main')));
  await go();
}

setInterval(async () => {
  if (!me || document.hidden) return;
  try {
    await (refresh ?? (() => post('me', { quiet: true })))();
  } catch (err) {
    if (err.message === 'signed_out' && me) { me = null; document.querySelector('dialog')?.close(); signInPage(); say('You were signed out after 30 minutes without use.'); }
  }
}, 30_000);
setInterval(() => { if (me && !document.hidden && soon?.()) void refresh?.().catch(() => undefined); }, 3000);
addEventListener('hashchange', () => (location.hash.startsWith('#invite=') ? void begin() : void go()));

// ---- Parts of several pages ----

export const owner = () => me.role === 'owner';
const RANGES = [['hour', '1 hour'], ['day', '24 hours'], ['week', '7 days'], ['month', '30 days']];
let range = 'hour';
export const percent = (share) => `${(share * 100).toFixed(share > 0 && share < 0.1 ? 1 : 0)}%`;
export const speed = (bytes) => `${bytes < 1000 ? `${Math.round(bytes)} B` : bytes < 10_000 ? `${(bytes / 1000).toFixed(1)} KB` : size(bytes)}/s`;
/** Percent of checks that worked. Rounded down, so 100% means all of them. */
const worked = (share) => (share === null ? '–' : `${Math.floor(share * 1000) / 10}%`);
const share = (p) => (p.total ? p.used / p.total : 0);

/** The graphs of a page with one row of range buttons above them. `charts(h)` makes them from the answer. */
export function graphs(path, id, charts, also = {}) {
  const box = h('div', { class: 'cols graphs' });
  const chips = RANGES.map(([key, text]) => h('button', { class: 'chip', type: 'button', onclick: () => void run(null, () => pick(key)) }, text));
  const draw = async (ask) => {
    const now = range, answer = await ask(path, { id, range: now, ...also });
    if (now === range) box.replaceChildren(...charts(answer));
  };
  const pick = async (key) => {
    range = key;
    chips.forEach((c, i) => c.setAttribute('aria-pressed', String(RANGES[i][0] === key)));
    await draw(api);
  };
  return { parts: [h('div', { class: 'chips', role: 'group', 'aria-label': 'Time' }, chips), box], start: () => pick(range), again: () => draw((p, body) => post(p, { ...body, quiet: true })) };
}

const serverPill = (s) => (!s.joined ? pill('Not connected yet', 'amb', 'warn') : s.silent ? pill('Silent', 'red', 'bad') : !s.report ? pill('Waiting for the first report') : s.problems ? pill(many(s.problems, 'problem'), 'amb', 'warn') : pill('Fine', 'grn', 'ok'));
const sitePill = (s) => (s.works === null ? pill('Not checked yet') : s.works ? pill('Works', 'grn', 'ok') : pill('Down', 'red', 'bad'));

const serverRow = (s) => h('a', { class: 'row', href: `#servers/${s.id}` },
  h('span', { class: 'm' }, h('div', { class: 't' }, s.name), h('div', { class: 'd' }, s.report && !s.silent ? `Processor ${percent(s.report.busy)} · Memory ${percent(share(s.report.memory))} · Disk ${percent(share(s.report.disk))}` : s.seenAt ? `Last seen ${at(s.seenAt)}` : 'Run the command on the server to connect it')), serverPill(s));
const siteRow = (s) => h('a', { class: 'row', href: `#sites/${s.id}` },
  h('span', { class: 'm' }, h('div', { class: 't' }, s.name), h('div', { class: 'd' }, [new URL(s.url).host, s.ms === null ? null : `${number(s.ms)} ms`, s.uptime === null ? null : `${worked(s.uptime)} in 30 days`].filter(Boolean).join(' · '))), sitePill(s));

// ---- Overview ----

async function overviewPage() {
  const draw = (o) => {
    const name = (id) => [...o.servers, ...o.sites].find((x) => x.id === id)?.name ?? '';
    const where = (id) => (id === 'burgut' ? (owner() ? '#settings' : '#overview') : o.servers.some((s) => s.id === id) ? `#servers/${id}` : `#sites/${id}`);
    return [
      o.problems.length ? o.problems.map((p) => h('a', { class: 'plain', href: where(p.about) }, banner(p.text.startsWith(name(p.about)) ? p.text : `${name(p.about)}: ${p.text}`, `Since ${at(p.since)}`)))
        : o.servers.length + o.sites.length ? banner('Everything is running', null, 'blu', 'ok') : null,
      o.errors ? h('a', { class: 'plain', href: '#errors' }, banner(`${many(o.errors, 'kind')} of errors in the logs`, 'Open the Errors page to read them, or mark them as solved.', 'blu', 'info')) : null,
      o.mail === 'none' && owner() ? banner('Burgut cannot email you yet', h('span', {}, 'Problems show only here until you ', h('a', { href: '#settings' }, 'set up email'), '.'), 'blu', 'info') : null,
      o.mail === 'failed' ? banner('The last email could not be sent', owner() ? h('a', { href: '#settings' }, 'Check the email sender') : 'Tell an owner.') : null,
      h('div', { class: 'cols' },
        card('Servers', o.servers.length ? h('div', { class: 'rows' }, o.servers.map(serverRow)) : empty(h('a', { href: '#servers' }, 'Add your first server'))),
        o.apps.length ? card('Apps', h('div', { class: 'rows' }, o.apps.map(appRow))) : null,
        card('Websites', o.sites.length ? h('div', { class: 'rows' }, o.sites.map(siteRow)) : empty(h('a', { href: '#sites' }, 'Add your first website')))),
    ].flat().filter(Boolean);
  };
  const box = h('div', { class: 'stack' }, draw(await api('overview')));
  return { body: [heading('Overview'), box], again: async () => box.replaceChildren(...draw(await post('overview', { quiet: true }))) };
}

// ---- Servers ----

const showCommand = (command, name) => open(`Connect ${name}`, (close) => [
  h('p', { class: 'mut' }, 'Sign in to that server and run this. It works once, within an hour.'), h('p', { class: 'link' }, command),
  h('p', { class: 'mut small' }, 'It installs a small helper that calls Burgut and opens no port. The helper starts with watching only.'),
  h('div', { class: 'btns' }, button('Copy', async () => { await navigator.clipboard.writeText(command); say('Copied.'); }), button('Done', () => close(true), 'fill')),
]);

const askName = (title, value, action, save) => open(title, (close) => {
  const error = h('p', { class: 'error', role: 'alert' }), name = h('input', { maxlength: '40', value, required: true });
  return h('form', { class: 'form', novalidate: true, onsubmit: (e) => { e.preventDefault(); void run(e.submitter, async () => close(await save(name.value)), error); } },
    field('Name', name), error, h('div', { class: 'btns' }, button('Cancel', () => close(null)), h('button', { class: 'btn fill' }, action)));
});

async function serversPage(id, service) {
  if (id) return service ? servicePage(id, service) : serverPage(id);
  const add = async () => {
    let called = '';
    const made = await askName('Add a server', '', 'Next', (name) => { called = name; return api('servers/add', { name }); });
    if (!made) return;
    await showCommand(made.command, called);
    await redraw();
  };
  const draw = ({ servers }) => h('section', { class: 'card' }, servers.length ? h('div', { class: 'rows' }, servers.map(serverRow)) : empty('No servers yet. A server can be any Linux machine, also the one Burgut runs on.'));
  const box = h('div', {}, draw(await api('servers')));
  return { body: [heading('Servers', owner() ? button('Add a server', () => void add(), 'fill') : null), box], again: async () => box.replaceChildren(draw(await post('servers', { quiet: true }))) };
}

const STATES = { running: ['Running', 'grn', 'ok'], restarting: ['Starting again and again', 'red', 'bad'], exited: ['Stopped', 'amb', 'warn'], gone: ['Gone', 'red', 'bad'], paused: ['Paused', 'amb', 'warn'], created: ['Not started'], dead: ['Broken', 'red', 'bad'] };
export const servicePill = (s) => (s.state === 'running' && s.health === 'unhealthy' ? pill('Not answering', 'red', 'bad') : s.state === 'running' && s.health === 'starting' ? pill('Starting') : s.state === 'exited' && !s.keep ? pill('Finished') : pill(...(STATES[s.state] ?? [s.state || 'Unknown'])));

export async function logsOf(id, service) {
  const { result } = await api('server/logs', { id, service });
  await open(`Log of ${service}`, (close) => {
    const text = h('pre', { class: 'log', tabindex: '0' }, localTimes(result) || 'The log is empty.');
    requestAnimationFrame(() => text.scrollTo(0, 1e9));
    return [text, h('div', { class: 'btns' }, button('Copy', async () => { await navigator.clipboard.writeText(result); say('Copied.'); }), button('Close', () => close(), 'fill'))];
  }, 'wide');
}
export async function restart(id, service, stopped) {
  if (!stopped && !(await sure(`Restart ${service}?`, 'It stops and starts again. People using it may notice a short break.', 'Restart', false))) return;
  say(stopped ? 'Starting…' : 'Restarting…');
  await api('server/restart', { id, service });
  say(`${service} was ${stopped ? 'started' : 'restarted'}.`);
  setTimeout(() => void refresh?.().catch(() => undefined), 3000); // the helper reports right after it
}

/** Processor, memory, network and restarts of one service or app, from its readings. */
export const serviceCharts = (a, limit) => [
  ['Processor', { value: (x) => x.busy, format: percent, least: 0.05 }], ['Memory', { value: (x) => x.memory, format: (v) => (v ? ram(v) : '0'), high: limit || undefined }],
  ['Network', { value: (x) => x.came + x.went, format: speed, least: 1000, more: (x) => `${speed(x.came)} in, ${speed(x.went)} out` }], ['Restarts', { value: (x) => x.restarts, format: (v) => (Number.isInteger(v) ? number(v) : ''), least: 2 }],
].map(([title, { value, more, ...how }]) => card(title, lines({ name: title, ...a, rows: a.rows.map((x) => ({ at: x.at, value: value(x), more: more?.(x) ?? '' })), ...how })));

async function servicePage(id, name) {
  const draw = (s) => [
    s.oomAt && Date.now() - s.oomAt < 864e5 ? banner('It ran out of memory', `Last ${at(s.oomAt)}. Linux then stops it, or a part of it. Its limit is ${ram(s.limit)}: give it more, or look for what fills it.`) : null,
    h('div', { class: 'tiles' }, tile('Processor', s.state === 'running' ? percent(s.busy) : '–', 'Of the whole server'), tile('Memory', s.state === 'running' ? ram(s.memory) : '–', s.limit ? `of ${ram(s.limit)}` : 'No limit', s.limit ? meter(s.memory / s.limit, 0.92) : null),
      tile(s.state === 'running' ? 'Runs for' : 'Stopped for', s.since ? ago(s.since) : '–'), tile('Restarts by itself', s.restarts, 'Since it was made')),
  ].filter(Boolean);
  const s = await api('service', { id, service: name }), top = h('div', { class: 'stack' }, draw(s)), may = (what) => owner() && s.allow.includes(what) && !s.silent && s.state !== 'gone';
  const g = graphs('service/history', id, (a) => serviceCharts(a, s.limit), { service: s.app ? `app:${s.app}` : name });
  await g.start();
  return {
    body: [h('p', { class: 'small' }, h('a', { href: `#servers/${id}` }, `‹ ${s.on}`)), heading(name, servicePill(s)), h('p', { class: 'under mut' }, s.image),
      h('div', { class: 'stack' }, top, g.parts, s.app ? h('p', { class: 'mut small' }, 'The graphs show all copies of this app together.') : null,
        h('div', { class: 'btns' }, may('logs') ? button('Log', step(() => logsOf(id, name))) : null, may('restart') ? button(s.state === 'exited' ? 'Start' : 'Restart', step(() => restart(id, name, s.state === 'exited'))) : null))],
    again: async () => { top.replaceChildren(...draw(await post('service', { id, service: name, quiet: true }))); await g.again(); },
  };
}

async function serverPage(id) {
  const s = await api('server', { id });
  const forget = async (service) => { await api('server/forget', { id, service }); await redraw(); };
  const again = async () => { await showCommand((await api('servers/add', { id })).command, s.name); await redraw(); };
  const rename = async () => { if (await askName('Rename', s.name, 'Save', (name) => api('servers/rename', { id, name }))) await redraw(); };
  const limits = async () => {
    const done = await open('Alarm limits', (close) => {
      const error = h('p', { class: 'error', role: 'alert' }), box = (v) => h('input', { inputmode: 'numeric', value: v, maxlength: '2' });
      const disk = box(s.limits.disk), memory = box(s.limits.memory), busy = box(s.limits.busy);
      return h('form', { class: 'form', novalidate: true, onsubmit: (e) => { e.preventDefault(); void run(e.submitter, async () => { await api('servers/limits', { id, disk: Number(disk.value), memory: Number(memory.value), busy: Number(busy.value) }); close(true); }, error); } },
        field('Disk, %', disk), field('Memory, %', memory), field('Processor, %', busy), error, h('div', { class: 'btns' }, button('Cancel', () => close(null)), h('button', { class: 'btn fill' }, 'Save')));
    });
    if (done) await redraw();
  };
  const remove = async () => {
    if (!(await sure('Remove this server?', `Burgut forgets ${s.name}, its graphs and what it knows about the apps there. Nothing on the server changes, so apps on it go on running. To also remove the helper, run there: sudo systemctl disable --now burgut-helper`, 'Remove'))) return;
    await api('servers/remove', { id });
    location.hash = 'servers';
  };

  const draw = (now) => {
    const r = now.report, may = (what) => owner() && r.allow.includes(what) && !now.silent;
    return [
      now.list.map((p) => banner(p.text, `Since ${at(p.since)}`)),
      !now.joined ? banner('Not connected yet', owner() ? 'Use “Connect again” below for a new command.' : 'An owner has to run a command on it.', 'blu', 'info') : null,
      now.joined && !r ? banner('Waiting for the first report', 'It comes within a minute.', 'blu', 'info') : null,
      r && owner() && me.helper && r.helper !== me.helper ? banner('The helper on this server is another version', h('span', {}, `It is ${r.helper}; this Burgut has ${me.helper}. Run there: `, h('b', {}, 'sudo burgut-helper update')), 'blu', 'info') : null,
      r ? h('div', { class: 'tiles' },
        tile('Processor', percent(r.busy), many(r.cores, 'core'), meter(r.busy, now.limits.busy / 100)),
        tile('Memory', percent(share(r.memory)), `${ram(r.memory.used)} of ${ram(r.memory.total)}`, meter(share(r.memory), now.limits.memory / 100)),
        tile('Disk', percent(share(r.disk)), `${size(r.disk.used)} of ${size(r.disk.total)}`, meter(share(r.disk), now.limits.disk / 100)),
        tile('On for', ago(r.upSince), r.os)) : null,
      r ? card('Services', r.services.length ? h('div', { class: 'services' }, table(['Name', 'State', '>Processor', '>Memory', ''], r.services.map((x) => h('tr', {},
        h('td', {}, h('div', { class: 't' }, x.state === 'gone' ? x.name : h('a', { href: `#servers/${id}/${encodeURIComponent(x.name)}` }, x.name)), h('div', { class: 'd' }, x.image), x.state === 'running' ? h('div', { class: 'd phone' }, `${percent(x.busy)} · ${ram(x.memory)}`) : null), h('td', {}, servicePill(x), x.since && x.state !== 'gone' ? h('div', { class: 'd' }, `for ${ago(x.since)}`) : null),
        h('td', { class: 'r' }, x.state === 'running' ? percent(x.busy) : '–'), h('td', { class: 'r' }, x.state === 'running' ? `${ram(x.memory)}${x.limit ? ` of ${ram(x.limit)}` : ''}` : '–'),
        h('td', { class: 'acts' }, x.state === 'gone' ? (owner() ? button('Take off the list', step(() => forget(x.name))) : null) : [may('logs') ? button('Log', step(() => logsOf(id, x.name))) : null, may('restart') ? button(x.state === 'exited' ? 'Start' : 'Restart', step(() => restart(id, x.name, x.state === 'exited'))) : null]))))) : empty(r.docker === 'no' ? 'There is no Docker on this server.' : r.docker === 'failed' ? 'Docker does not answer.' : 'No services in Docker yet.')) : null,
    ].flat().filter(Boolean);
  };
  const top = h('div', { class: 'stack' }, draw(s));
  const g = graphs('server/history', id, (a) => [
    ['Processor', 'busy', percent, 1], ['Memory', 'memory', percent, 1], ['Disk', 'disk', percent, 1], ['Network', (x) => x.came + x.went, speed],
  ].map(([title, key, format, high]) => card(title, lines({ name: title, ...a, rows: a.rows.map((x) => ({ at: x.at, value: typeof key === 'string' ? x[key] : key(x), more: title === 'Network' ? `${speed(x.came)} in, ${speed(x.went)} out` : '' })), format, high }))));
  if (s.report) await g.start();
  const allowed = s.report?.allow ?? [];
  return {
    body: [
      h('p', { class: 'small' }, h('a', { href: '#servers' }, '‹ Servers')), heading(s.name, serverPill(s)),
      h('div', { class: 'stack' }, top, s.report ? g.parts : null,
        owner() ? h('div', { class: 'cols' },
          s.report ? card('What Burgut may do', h('div', { class: 'pad stack' },
            h('p', {}, allowed.length ? `Watch, and: ${allowed.map((a) => ({ logs: 'read and search logs', restart: 'restart services', errors: 'receive errors from the logs', publish: 'put apps online and take care of them', shell: 'open a command window' })[a]).join(', ')}.` : 'Only watch.'),
            h('p', { class: 'mut small' }, 'Only the server itself can change this, so nobody who gets into Burgut can. Run this there, and name only what you want:'),
            h('p', { class: 'link' }, 'sudo burgut-helper allow errors logs restart publish'),
            h('p', { class: 'mut small' }, 'Add the word “shell” only if owners should be able to open a command window, which is full control of this server.'),
            h('p', { class: 'mut small' }, 'To go back to only watching: sudo burgut-helper allow nothing. When “errors” is taken away, Burgut deletes the errors it has from this server.'))) : null,
          card(['Alarm limits', button('Change', step(limits))], h('div', { class: 'pad stack' }, h('p', {}, `Email at ${s.limits.disk}% disk, ${s.limits.memory}% memory or ${s.limits.busy}% processor.`),
            h('p', { class: 'mut small' }, 'Only when it lasts: 2 minutes for the disk, 10 for memory, 15 for the processor.'))),
          card('This server', h('div', { class: 'pad stack' }, s.report ? h('p', { class: 'mut small' }, `Linux ${s.report.kernel}, helper ${s.report.helper}, last seen ${at(s.seenAt)}`) : null,
            h('div', { class: 'btns' }, allowed.includes('shell') ? button('Command window', step(() => commandWindow(id, s.name))) : null, button('Rename', step(rename)), button('Connect again', step(again)), button('Remove', step(remove), 'bad'))))) : null),
    ],
    again: async () => {
      const now = await post('server', { id, quiet: true });
      if (!s.report && now.report || String(allowed) !== String(now.report?.allow ?? [])) return redraw();
      top.replaceChildren(...draw(now));
      if (now.report) await g.again();
    },
  };
}

// ---- Errors ----

const localTimes = (log) => log.replace(/^(\d{4}-\d\d-\d\dT[\d:]{8})\.?\d*Z /gm, (_, t) => `${time(Date.parse(`${t}Z`))}  `);
let errorState = 'open';

async function errorsPage(id) {
  if (id) return errorPage(id);
  const NAMES = { open: 'Open', solved: 'Solved', ignored: 'Ignored' };
  const box = h('div', { class: 'stack' });
  const draw = (a) => box.replaceChildren(
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Which errors' }, Object.entries(NAMES).map(([key, name]) => h('button', { class: 'chip', type: 'button', 'aria-pressed': String(key === errorState), onclick: () => void run(null, async () => { errorState = key; draw(await api('errors', { state: key })); }) }, `${name} ${a.counts[key]}`))),
    h('section', { class: 'card' }, a.errors.length ? h('div', { class: 'rows' }, a.errors.map((e) => h('a', { class: 'row', href: `#errors/${e.id}` },
      h('span', { class: 'm' }, h('div', { class: 'code' }, e.text), h('div', { class: 'd' }, `${e.service} on ${e.on} · ${many(e.day, 'time')} in 24 hours · last ${at(e.lastAt)}`)),
      e.back ? pill('Came back', 'red', 'bad') : Date.now() - e.firstAt < 864e5 && e.state === 'open' ? pill('New', 'amb', 'warn') : null)))
      : empty(errorState !== 'open' ? 'None.' : a.allowed ? 'No errors found.' : 'No server sends errors yet. Run this on a server to allow it: sudo burgut-helper allow errors')),
    h('p', { class: 'mut small' }, 'Burgut looks for errors in the logs every minute and puts the same ones together. The server hides emails, keys, long numbers and network addresses before sending them. It cannot recognise names. They are deleted after 30 quiet days.'));
  draw(await api('errors', { state: errorState }));
  return { body: [heading('Errors'), box], again: async () => { const was = errorState, a = await post('errors', { state: was, quiet: true }); if (was === errorState) draw(a); } };
}

async function errorPage(id) {
  const e = await api('error', { id });
  const set = (state, text) => step(async () => { await api('error/set', { id, state }); say(text); location.hash = 'errors'; });
  const around = async () => {
    const { result } = await api('logs/search', { id: e.server, service: e.service, word: '', from: e.lastAt - 60_000, to: e.lastAt + 60_000 });
    await open(`Log of ${e.service} around the last time`, (close) => [h('pre', { class: 'log', tabindex: '0' }, localTimes(result) || 'The log no longer goes back that far.'), h('div', { class: 'btns' }, button('Close', () => close(), 'fill'))], 'wide');
  };
  const count = (v) => (Number.isInteger(v) ? number(v) : '');
  return { body: [
    h('p', { class: 'small' }, h('a', { href: '#errors' }, '‹ Errors')), heading(`Error in ${e.service}`, e.state === 'solved' ? pill('Solved', 'grn', 'ok') : e.state === 'ignored' ? pill('Ignored') : e.back ? pill('Came back', 'red', 'bad') : pill('Open', 'amb', 'warn')),
    h('div', { class: 'stack' },
      card('What it says', h('div', { class: 'pad stack' }, h('pre', { class: 'log short', tabindex: '0' }, [e.text, ...e.more].join('\n')),
        h('div', { class: 'btns' }, e.state === 'open' ? [button('Solved', set('solved', 'Marked as solved. You get an email if it comes back.'), 'fill'), button('Ignore', set('ignored', 'Ignored. It sends no more emails.'))] : button('Open again', set('open', 'Open again.')), e.logs ? button('Show the log around it', step(around)) : null))),
      h('div', { class: 'tiles' }, tile('In 24 hours', e.day), tile('All together', e.n), tile('First', at(e.firstAt)), tile('Last', at(e.lastAt), h('a', { href: `#servers/${e.server}` }, e.on))),
      card('Each hour, 7 days', lines({ name: 'Errors', rows: e.rows.map((r) => ({ at: r.at, value: r.n })), step: e.step, from: e.from, to: e.to, format: count }))),
  ] };
}

// ---- Logs ----

async function logsPage() {
  const servers = (await api('servers')).servers.filter((s) => s.report?.allow.includes('logs') && !s.silent);
  if (!servers.length) return { body: [heading('Logs'), h('section', { class: 'card' }, empty('No server lets Burgut read its logs now. Run this on a server to allow it: sudo burgut-helper allow logs'))] };
  const error = h('p', { class: 'error', role: 'alert' }), out = h('div', { class: 'stack' });
  const word = h('input', { maxlength: '200', autocomplete: 'off', spellcheck: 'false', placeholder: 'Any word; empty shows everything' });
  const service = h('select', {}), server = h('select', { onchange: () => fill() }, servers.map((s) => h('option', { value: s.id }, s.name)));
  const span = h('select', {}, [['1', 'Last hour'], ['24', 'Last 24 hours'], ['168', 'Last 7 days']].map(([v, t]) => h('option', { value: v }, t)));
  const fill = () => service.replaceChildren(h('option', { value: '' }, 'All services'), ...servers.find((s) => s.id === server.value).report.services.filter((x) => x.state !== 'gone').map((x) => h('option', { value: x.name }, x.name)));
  fill();
  const look = async () => {
    out.replaceChildren(h('p', { class: 'mut', role: 'status' }, 'Searching…'));
    let a;
    try {
      a = await api('logs/search', { id: server.value, service: service.value, word: word.value, from: Date.now() - Number(span.value) * 3_600_000, to: Date.now() });
    } catch (err) {
      out.replaceChildren();
      throw err;
    }
    const n = a.result ? a.result.split('\n').length : 0, text = h('pre', { class: 'log', tabindex: '0' }, localTimes(a.result));
    out.replaceChildren(...[
      a.early ? banner('Not everything was searched', 'There is too much in this time. Choose one service or a shorter time.') : null,
      h('p', { class: 'mut small', role: 'status' }, !n ? 'Nothing found.' : a.more ? `The newest ${number(n)} lines. There are more.` : many(n, 'line')), n ? text : null].filter(Boolean));
    text.scrollTo(0, 1e9);
  };
  return { body: [heading('Logs'), h('div', { class: 'stack' },
    h('section', { class: 'card' }, h('form', { class: 'pad', onsubmit: (e) => { e.preventDefault(); void run(e.submitter, look, error); } },
      h('div', { class: 'finder' }, field('Search for', word), field('Server', server), field('Service', service), field('Time', span), h('button', { class: 'btn fill' }, 'Search')), error,
      h('p', { class: 'mut small under-form' }, 'The server searches its own logs; Burgut keeps nothing of them. How far back they go depends on the server, and updating a service usually starts a new log.'))), out)] };
}

// ---- Websites ----

const editSite = (s) => open(s ? 'Change the website' : 'Add a website', (close) => {
  const error = h('p', { class: 'error', role: 'alert' });
  const url = h('input', { value: s?.url ?? '', placeholder: 'https://example.com', inputmode: 'url', required: true }), name = h('input', { value: s?.name ?? '', maxlength: '60', placeholder: 'example.com' });
  return h('form', { class: 'form', novalidate: true, onsubmit: (e) => { e.preventDefault(); void run(e.submitter, async () => close((await api('sites/save', { id: s?.id, url: url.value, name: name.value })).id), error); } },
    field('Address', url), field('Name (may stay empty)', name), error, h('div', { class: 'btns' }, button('Cancel', () => close(null)), h('button', { class: 'btn fill' }, 'Save')));
});

async function sitesPage(id) {
  if (id) return sitePage(id);
  const add = async () => { if (await editSite()) { await new Promise((r) => setTimeout(r, 700)); await redraw(); } };
  const draw = ({ sites }) => h('section', { class: 'card' }, sites.length ? h('div', { class: 'rows' }, sites.map(siteRow)) : empty('No websites yet. Burgut asks each one every minute whether it answers.'));
  const box = h('div', {}, draw(await api('sites')));
  return { body: [heading('Websites', owner() ? button('Add a website', step(add), 'fill') : null), box], again: async () => box.replaceChildren(draw(await post('sites', { quiet: true }))) };
}

async function sitePage(id) {
  const s = await api('site', { id });
  const draw = (now) => [
    now.works === false ? banner('This website does not work', /^\d+$/.test(now.answer) ? `It answers with error ${now.answer}.` : `Reason: ${now.answer}.`) : null,
    h('div', { class: 'tiles' }, tile('Last answer', now.answer ?? '–', now.at ? time(now.at) : 'Not checked yet'), tile('Took', now.ms === null ? '–' : `${number(now.ms)} ms`), tile('Worked in 30 days', worked(now.uptime), 'Of one check a minute')),
  ].filter(Boolean);
  const top = h('div', { class: 'stack' }, draw(s));
  const g = graphs('site/history', id, (a) => [
    card('Time to answer', lines({ name: 'Time to answer', ...a, rows: a.rows.filter((x) => x.good).map((x) => ({ at: x.at, value: x.ms })), format: (v) => `${number(Math.round(v))} ms` })),
    card('Checks that worked', lines({ name: 'Checks that worked', ...a, rows: a.rows.map((x) => ({ at: x.at, value: x.good / x.n, more: x.good < x.n ? `${many(x.n - x.good, 'check')} failed` : '' })), format: worked, high: 1 })),
  ]);
  await g.start();
  const remove = async () => {
    if (!(await sure('Remove this website?', `Burgut stops checking ${s.name} and forgets its graphs. The website itself does not change.`, 'Remove'))) return;
    await api('sites/remove', { id });
    location.hash = 'sites';
  };
  return {
    body: [
      h('p', { class: 'small' }, h('a', { href: '#sites' }, '‹ Websites')), heading(s.name, sitePill(s)),
      h('p', { class: 'under' }, h('a', { href: s.url, target: '_blank', rel: 'noreferrer' }, s.url)),
      h('div', { class: 'stack' }, top, g.parts, owner() ? h('div', { class: 'btns' }, button('Change', step(async () => { if (await editSite(s)) await redraw(); })), button('Remove', step(remove), 'bad')) : null),
    ],
    again: async () => { top.replaceChildren(...draw(await post('site', { id, quiet: true }))); await g.again(); },
  };
}

// ---- Settings ----

async function settingsPage() {
  const [m, storage] = await Promise.all([api('mail'), storageCard(redraw)]);
  const error = h('p', { class: 'error', role: 'alert' });
  const host = h('input', { value: m.host ?? '', placeholder: 'smtp.example.com', autocomplete: 'off' }), port = h('input', { value: m.port ?? 465, inputmode: 'numeric', autocomplete: 'off' });
  const user = h('input', { value: m.user ?? '', autocomplete: 'off' }), password = h('input', { type: 'password', autocomplete: 'new-password', placeholder: m.user ? 'As before' : '' }), from = h('input', { value: m.from ?? '', type: 'email', placeholder: 'deck@example.com', autocomplete: 'off' });
  const save = async () => {
    await api('mail/save', { host: host.value, port: Number(port.value), user: user.value, password: password.value, from: from.value });
    say('Saved. A test email is on its way to you.');
    await redraw();
  };
  const stop = async () => {
    if (!(await sure('Stop sending email?', 'Problems then show only on the Overview page.', 'Stop'))) return;
    await api('mail/remove');
    await redraw();
  };
  return { body: [
    heading('Settings'),
    h('div', { class: 'stack narrow' },
      m.failed ? banner('The last email could not be sent', 'Check the sender below.') : null,
      card('Email', h('form', { class: 'pad form', novalidate: true, onsubmit: (e) => { e.preventDefault(); void run(e.submitter, save, error); } },
        h('p', { class: 'mut' }, 'Burgut writes to every owner when something breaks and when it works again. Use the mail server of your email provider.'),
        h('div', { class: 'two' }, field('Mail server', host), field('Port', port)), h('div', { class: 'two' }, field('User', user), field('Password', password)), field('Sender’s address', from), error,
        h('div', { class: 'btns' }, h('button', { class: 'btn fill' }, 'Save and send a test'), m.host ? button('Stop sending email', step(stop), 'bad') : null))),
      storage,
      card('Address', h('div', { class: 'pad stack' }, h('p', {}, location.origin),
        h('p', { class: 'mut small' }, 'To move Burgut to another address, run this on its server. Passkeys belong to one address, so everyone makes a new one after that. On each server you watch, then run: sudo burgut-helper url https://new.example.com'), h('p', { class: 'link' }, 'sudo burgut address new.example.com you@example.com'))),
      card('Version', h('div', { class: 'pad stack' }, h('p', {}, `Burgut ${me.version ?? ''}`),
        h('p', { class: 'mut small' }, 'To update, copy the new Burgut to a folder on its server and run this. It makes a copy of the data first. If the new version does not start, the old one comes back with its data.'), h('p', { class: 'link' }, 'sudo burgut update new-folder')))),
  ] };
}

// ---- Team ----

async function teamPage() {
  const t = await api('team');
  const invite = () => open('Invite someone', (close) => {
    const error = h('p', { class: 'error', role: 'alert' });
    const email = h('input', { type: 'email', required: true });
    const role = h('select', {}, h('option', { value: 'viewer' }, 'Viewer: sees servers and websites, changes nothing'), h('option', { value: 'owner' }, 'Owner: everything, also this team'));
    return h('form', { class: 'form', novalidate: true, onsubmit: (e) => { e.preventDefault(); void run(e.submitter, async () => close((await api('team/invite', { email: email.value, role: role.value })).link), error); } },
      field('Email', email), field('Role', role), error, h('div', { class: 'btns' }, button('Cancel', () => close(null)), h('button', { class: 'btn fill' }, 'Make a link')));
  }).then(async (link) => {
    if (!link) return;
    await open('Send them this link', (close) => [
      h('p', { class: 'mut' }, 'It works once, for 48 hours. Whoever opens it joins the team, so send it only to that person.'), h('p', { class: 'link' }, link),
      h('div', { class: 'btns' }, button('Copy', async () => { await navigator.clipboard.writeText(link); say('Copied.'); }), button('Done', () => close(true), 'fill')),
    ]);
    await redraw();
  });
  const remove = (s) => step(async () => {
    if (!(await sure('Remove from the team?', `${s.email} is signed out now and cannot come back without a new invitation.`, 'Remove'))) return;
    await api('team/remove', { id: s.id });
    await redraw();
  });
  const alone = t.staff.filter((s) => s.role === 'owner').length === 1;
  return { body: [
    heading('Team', button('Invite someone', () => void invite(), 'fill')),
    h('div', { class: 'stack' },
      card('People', h('div', { class: 'rows' }, t.staff.map((s) => h('div', { class: 'row' }, h('span', { class: 'm' }, h('div', { class: 't' }, s.email), h('div', { class: 'd' }, `${many(s.passkeys, 'passkey')}, since ${at(s.addedAt)}`)), pill(s.role === 'owner' ? 'Owner' : 'Viewer', s.role === 'owner' ? 'blu' : ''), s.email === me.email ? pill('You') : button('Remove', remove(s), 'bad'))),
        t.invites.map((i) => h('div', { class: 'row' }, h('span', { class: 'm' }, h('div', { class: 't' }, i.email), h('div', { class: 'd' }, `Invited as ${i.role === 'owner' ? 'an owner' : 'a viewer'}, until ${at(i.until)}`)), button('Take back', step(async () => { await api('team/uninvite', { id: i.id }); await redraw(); })))))),
      alone ? h('p', { class: 'mut small' }, 'You are the only owner. Keep a second passkey and your recovery codes safe.') : null,
      card('Who did what', t.log.length ? table(['When', 'Who', 'What'], t.log.map((l) => h('tr', {}, h('td', {}, time(l.at)), h('td', {}, l.who), h('td', {}, l.what, l.where ? h('div', { class: 'd' }, l.where) : null)))) : empty('Nothing yet.')),
      h('p', { class: 'mut small' }, 'The last 100 actions. They are kept for 12 months.')),
  ] };
}

// ---- One's own sign-in ----

async function mePage() {
  const k = await api('keys');
  const add = async () => {
    const { options } = await api('keys/start');
    await api('keys/add', { response: await newPasskey(options), label: thisDevice() });
    say('Passkey added.');
    await redraw();
  };
  const drop = (p) => step(async () => {
    if (!(await sure('Remove this passkey?', `“${p.label}” no longer opens Burgut.`, 'Remove'))) return;
    await api('keys/remove', { id: p.id });
    await redraw();
  });
  return { body: [
    heading('Your sign-in'),
    h('div', { class: 'stack' },
      k.passkeys.length < 2 ? banner('You have one passkey', 'Add a second one, on your phone or a security key, so losing this device does not lock you out.') : null,
      card(['Passkeys', button('Add a passkey', step(add))], h('div', { class: 'rows' }, k.passkeys.map((p) => h('div', { class: 'row' }, h('span', { class: 'm' }, h('div', { class: 't' }, p.label), h('div', { class: 'd' }, `Added ${at(p.addedAt)}, last used ${at(p.usedAt)}`)), k.passkeys.length > 1 ? button('Remove', drop(p), 'bad') : null)))),
      k.role === 'owner' ? card(['Recovery codes', button('Make new codes', step(async () => {
        if (!(await sure('Make new recovery codes?', 'The old ones stop working.', 'Make new codes', false))) return;
        await showCodes((await api('codes')).codes);
        await redraw();
      }))], h('p', { class: 'pad mut' }, `${k.codes} of 8 left. Each one lets you in once if you lose your passkeys.`)) : null,
      h('div', { class: 'btns' }, button('Sign out', step(signOut)), button('Sign out everywhere', step(async () => { await api('leave-all'); me = null; signInPage(); })))),
  ] };
}

if (window.PublicKeyCredential?.parseCreationOptionsFromJSON) void begin();
else door('This browser is too old', h('p', { class: 'mut' }, 'Burgut needs passkeys. Use a current version of Chrome, Edge, Firefox or Safari.'));
