/** The Apps pages: what is online, how it does, and putting something online. */
import { api, can, graphs, heading, logsOf, percent, post, redraw, restart, run, serviceCharts, servicePill, step } from './deck.js';
import { careOf } from './care.js';
import { ago, at, banner, button, card, empty, field, h, lines, many, meter, number, open, pill, ram, say, sure, table, tile } from './kit.js';

const STEPS = { waiting: 'Waiting for the server', pulling: 'Getting the image', starting: 'Starting', checking: 'Checking that it works' };
const ALLOW = 'sudo burgut-helper allow errors logs restart publish';
const working = (a) => Object.hasOwn(STEPS, a.last.state);
const appPill = (a) => (working(a) ? pill(STEPS[a.last.state], 'blu') : a.live === null ? pill('Not online', 'red', 'bad') : a.silent ? pill('Server is silent', 'red', 'bad') : !a.copies ? pill('Paused')
  : a.works >= a.copies ? pill('Online', 'grn', 'ok') : a.works ? pill(`${a.works} of ${a.copies} copies work`, 'amb', 'warn') : pill('Offline', 'red', 'bad'));
const failed = (v) => (v.n ? `${percent(v.bad / v.n)} failed` : null);

export const appRow = (a) => h('a', { class: 'row', href: `#apps/${a.id}` },
  h('span', { class: 'm' }, h('div', { class: 't' }, a.name), h('div', { class: 'd' }, [a.domains[0] ?? a.image, `on ${a.on}`, a.day.n ? `${many(a.day.n, 'visit')} in 24 hours` : null, a.day.bad ? failed(a.day) : null].filter(Boolean).join(' · '))), appPill(a));

const publishers = async () => (await api('servers')).servers.filter((s) => s.report?.allow.includes('publish') && !s.silent);

export async function appsPage(id, more) {
  if (id === 'new') return newPage(more);
  if (id) return more === 'change' ? changePage(id) : appPage(id);
  const draw = ({ apps }) => h('section', { class: 'card' }, apps.length ? h('div', { class: 'rows' }, apps.map(appRow)) : empty('No apps yet. An app is a website or service packed as a Docker image.'));
  const box = h('div', {}, draw(await api('apps')));
  return {
    body: [heading('Apps', ...(can('apps', 'add') ? [h('a', { class: 'btn', href: '#apps/new/compose' }, 'From a Compose file'), h('a', { class: 'btn fill', href: '#apps/new' }, 'Add an app')] : [])), box],
    again: async () => box.replaceChildren(draw(await post('apps', { quiet: true }))),
  };
}

// ---- The form ----

/** Rows a person can add and take away. `draw(values, changed)` returns { parts, read }. */
function rows(values, draw, add) {
  const all = new Set(), box = h('div', { class: 'lines' });
  const more = (v) => {
    const one = draw(v), line = h('div', { class: 'line' }, one.parts, button('Remove', () => { all.delete(one); line.remove(); }, '', { 'aria-label': 'Remove this line' }));
    all.add(one);
    box.append(line);
    return one;
  };
  values.forEach(more);
  return { part: h('div', { class: 'stack' }, box, h('div', {}, button(add, () => more(null).first?.focus()))), read: () => [...all].map((x) => x.read()).filter(Boolean) };
}
const input = (value, more = {}) => h('input', { value: value ?? '', autocomplete: 'off', spellcheck: 'false', ...more });
const setting = (e) => {
  const name = input(e?.name, { placeholder: 'NAME', 'aria-label': 'Name', maxlength: '128' }), kept = !!e?.secret && e.value === null;
  const value = input(e?.value, { placeholder: kept ? 'As before' : e?.ask ? 'Type a value' : 'Value', 'aria-label': 'Value', type: e?.secret ? 'password' : 'text', autocomplete: 'new-password' });
  const secret = h('input', { type: 'checkbox', checked: !!e?.secret, onchange: () => (value.type = secret.checked ? 'password' : 'text') });
  return { first: name, parts: [name, value, h('label', { class: 'tick' }, secret, 'Secret')], read: () => (name.value.trim() || value.value ? { name: name.value.trim(), value: kept && secret.checked && !value.value && name.value.trim() === e.name ? null : value.value, secret: secret.checked } : null) };
};
const folder = (v) => {
  const path = input(v?.path, { placeholder: '/data', 'aria-label': 'Folder in the app' }), name = input(v?.name, { placeholder: 'data', 'aria-label': 'Name', maxlength: '30' });
  return { first: path, parts: [path, name], read: () => (path.value.trim() || name.value.trim() ? { path: path.value.trim(), name: name.value.trim() || path.value.trim().split('/').at(-1).toLowerCase() } : null) };
};

const EMPTY = { image: '', port: 0, domains: [], env: [], volumes: [], copies: 1, memory: 512, cpu: 1, command: [], check: null, login: null };
const quoted = (parts) => parts.map((p) => (/^[^\s"']+$/.test(p) ? p : p.includes('"') ? `'${p}'` : `"${p}"`)).join(' ');
const split = (line) => [...line.matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)].map(([w]) => w.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));

/** The fields of one spec, and `read()` for what is in them. */
function specForm(s) {
  const image = input(s.image, { placeholder: 'ghcr.io/you/shop:1.2', required: true }), domains = input(s.domains.join(', '), { placeholder: 'shop.example.com', inputmode: 'url' });
  const port = input(s.port || '', { inputmode: 'numeric', placeholder: 'From the image', maxlength: '5' }), check = input(s.check, { placeholder: '/health' });
  const copies = input(s.copies, { inputmode: 'numeric', maxlength: '2' }), memory = input(s.memory, { inputmode: 'numeric', maxlength: '7' }), cpu = input(s.cpu, { inputmode: 'decimal', maxlength: '5' });
  const command = input(quoted(s.command), { placeholder: 'From the image' }), user = input(s.login?.user), password = input('', { type: 'password', autocomplete: 'new-password', placeholder: s.login ? 'As before' : '' });
  const env = rows(s.env, setting, 'Add a setting'), volumes = rows(s.volumes, folder, 'Add a folder');
  return {
    parts: [
      field('Image', image),
      field('Web address. Several with a comma. Empty: only the other apps of its group reach it.', domains),
      h('h3', {}, 'Settings the app reads (environment)'), env.part,
      h('h3', {}, 'Folders to keep'), h('p', { class: 'mut small' }, 'Everything else an app writes is gone after an update. An app with a kept folder has one copy and is away for some seconds during an update.'), volumes.part,
      h('h3', {}, 'Copies and limits'),
      h('div', { class: 'three' }, field('Copies (0 pauses it)', copies), field('Memory for each, MB', memory), field('Processor cores for each', cpu)),
      h('details', { open: !!(s.check || s.command.length || s.login || s.port) }, h('summary', {}, 'More'), h('div', { class: 'form inner' },
        h('div', { class: 'two' }, field('Port the app listens on', port), field('Page that must answer before it goes online', check)), field('Command', command),
        h('p', { class: 'mut small' }, 'Only for an image that is not public:'), h('div', { class: 'two' }, field('Registry user', user), field('Password or token', password)))),
    ],
    read: () => ({
      image: image.value, domains: domains.value.split(/[\s,]+/).filter(Boolean), port: port.value.trim(), check: check.value, copies: copies.value.trim(), memory: memory.value.trim(), cpu: cpu.value.trim().replace(',', '.'),
      command: split(command.value), env: env.read(), volumes: volumes.read(), login: user.value.trim() ? { user: user.value.trim(), password: password.value } : null,
    }),
  };
}
const back = (href, text) => h('p', { class: 'small' }, h('a', { href }, `‹ ${text}`));
const form = (save, ...parts) => h('form', { class: 'pad form', novalidate: true, onsubmit: (e) => { e.preventDefault(); void save(e.submitter); } }, parts);
const servers = (all) => h('select', {}, all.map((s) => h('option', { value: s.id }, s.name)));

async function newPage(kind) {
  const all = await publishers();
  if (!all.length) return { body: [back('#apps', 'Apps'), heading('Add an app'), h('section', { class: 'card' }, h('div', { class: 'pad stack' }, h('p', {}, 'No server lets Burgut put apps online yet. Run this on the server that should run them, and wait a minute:'), h('p', { class: 'link' }, ALLOW), h('p', { class: 'mut small' }, 'If it says the word “publish” is unknown, update the helper first: open the server’s page and use “Connect again”.')))] };
  if (kind === 'compose') return composePage(all);
  const error = h('p', { class: 'error', role: 'alert' }), name = input('', { maxlength: '30', placeholder: 'shop' }), server = servers(all), spec = specForm(EMPTY);
  const save = (b) => run(b, async () => { location.hash = `apps/${(await api('apps/save', { server: server.value, name: name.value.trim(), spec: spec.read() })).id}`; }, error);
  return { body: [back('#apps', 'Apps'), heading('Add an app'), h('section', { class: 'card narrow' }, form(save, h('div', { class: 'two' }, field('Name', name), field('Server', server)), spec.parts, error, h('div', { class: 'btns' }, h('button', { class: 'btn fill' }, 'Put online'))))] };
}

async function changePage(id) {
  const a = await api('app', { id }), error = h('p', { class: 'error', role: 'alert' }), spec = specForm(a.spec);
  const save = (b) => run(b, async () => { await api('apps/save', { id, spec: spec.read() }); location.hash = `apps/${id}`; }, error);
  return { body: [back(`#apps/${id}`, a.name), heading(`Change ${a.name}`), h('section', { class: 'card narrow' }, form(save, spec.parts, error, h('p', { class: 'mut small' }, 'This makes a new release. The one that runs now stays until the new one works.'), h('div', { class: 'btns' }, h('button', { class: 'btn fill' }, 'Save and put online'))))] };
}

async function composePage(all) {
  const error = h('p', { class: 'error', role: 'alert' }), name = input('', { maxlength: '30', placeholder: 'shop' }), server = servers(all), file = h('textarea', { rows: '14', spellcheck: 'false', class: 'code', placeholder: 'services:\n  web:\n    image: ghcr.io/you/shop:1.2\n    ports: ["8080"]' });
  const second = h('div', { class: 'stack narrow' });
  const look = (b) => run(b, async () => {
    second.replaceChildren();
    const r = await api('apps/compose', { text: file.value, name: name.value.trim() }), forms = r.apps.map((a) => ({ ...a, form: specForm(a.spec), done: null }));
    const wrong = h('p', { class: 'error', role: 'alert' }), on = server.value;
    const go = step(async () => {
      for (const f of forms) {
        if (f.done) continue; // worked the first time; only the rest is tried again
        say(`Putting ${f.name} online…`);
        f.done = (await api('apps/save', { server: on, name: f.name, group: f.group, alias: f.alias, spec: f.form.read() }).catch((err) => { f.box.scrollIntoView({ block: 'center' }); throw err; })).id;
        f.box.replaceChildren(h('p', { class: 'pad' }, `${f.name} is on its way.`));
      }
      location.hash = 'apps';
    }, wrong);
    second.replaceChildren(...[
      r.missing.length ? banner('Some values are missing', `Type them below: ${r.missing.join(', ')}.`) : null,
      r.notes.length ? banner('Good to know', h('ul', {}, r.notes.map((n) => h('li', {}, n))), 'blu', 'info') : null,
      ...forms.map((f) => (f.box = h('section', { class: 'card narrow' }, h('div', { class: 'pad form' }, h('h2', {}, f.name), h('p', { class: 'mut small' }, `The other services reach it as ${f.alias}.`), f.form.parts)))),
      wrong, h('div', { class: 'btns' }, button(forms.length === 1 ? 'Put it online' : `Put all ${forms.length} online`, go, 'fill')),
    ].filter(Boolean));
    second.scrollIntoView({ behavior: 'smooth' });
  }, error);
  return { body: [back('#apps', 'Apps'), heading('From a Compose file'), h('div', { class: 'stack' }, h('section', { class: 'card narrow' }, form(look,
    h('p', { class: 'mut' }, 'Each service becomes an app. They can reach each other under their names, as before. You see everything before it starts.'),
    h('div', { class: 'two' }, field('Name for all of it', name), field('Server', server)), field('Compose file', file), error, h('div', { class: 'btns' }, h('button', { class: 'btn fill' }, 'Read it')))), second)] };
}

// ---- One app ----

async function appPage(id) {
  let a = await api('app', { id }), dns = null;
  const may = (what) => can('apps', 'edit') && a.may.includes(what) && !a.silent;
  const act = (path, body, text) => step(async () => { await api(path, { id, ...body }); if (text) say(text); await redraw(); });
  const goBack = (r) => step(async () => {
    if (!(await sure(`Go back to release ${r.n}?`, `The app becomes again exactly what it was then: image, addresses and settings. Files in its kept folders do not change.`, 'Go back', false))) return;
    await api('apps/back', { id, n: r.n });
    await redraw();
  });
  const remove = step(async () => {
    const data = h('input', { type: 'checkbox' }), error = h('p', { class: 'error', role: 'alert' }), folders = a.spec.volumes.length > 0;
    const done = await open(`Remove ${a.name}?`, (close) => [
      h('p', { class: 'mut' }, 'It goes offline and its releases and graphs are deleted.'), folders ? h('label', { class: 'tick' }, data, 'Also delete the files in its kept folders and its backups on this server. Copies in your storage stay there.') : null, error,
      h('div', { class: 'btns' }, button('Cancel', () => close(null)), a.silent || !a.may.includes('publish') ? button('Only take it off this list', step(async () => { await api('apps/remove', { id, here: true }); close(true); }, error), 'bad') : button('Remove', step(async () => { await api('apps/remove', { id, data: data.checked }); close(true); }, error), 'fill bad')),
    ].filter(Boolean));
    if (done) location.hash = 'apps';
  });
  const watch = (d) => step(async () => { await api('sites/save', { url: `https://${d}` }); say('Burgut now asks it every minute. See Websites.'); });

  const top = h('div', { class: 'stack' }), head = h('div', {}), list = h('div', {});
  const draw = () => {
    const [last, before] = a.releases, limit = a.running.reduce((n, c) => n + c.limit, 0), memory = a.running.reduce((n, c) => n + c.memory, 0), busy = working(a);
    head.replaceChildren(heading(a.name, appPill(a)), h('p', { class: 'under mut' }, a.image, ' on ', can('servers') ? h('a', { href: `#servers/${a.server}` }, a.on) : a.on));
    top.replaceChildren(...[
      busy ? banner(`Release ${last.n}: ${STEPS[last.state]}…`, before ? 'The release before stays online until this one works.' : null, 'blu', 'info') : null,
      last.state === 'failed' ? h('div', { class: 'ban' }, h('div', { class: 'm stack' }, h('div', { class: 't' }, `Release ${last.n} did not work${a.live === null ? '' : `. Release ${a.live} is still the one that runs`}`),
        last.text ? h('pre', { class: 'log short', tabindex: '0' }, last.text) : null)) : null,
      a.live !== null && a.copies && a.works < a.copies && !busy && !a.silent ? banner(a.works ? `Only ${a.works} of ${a.copies} copies work` : 'It is offline', a.may.includes('logs') ? 'Look at its log below.' : null) : null,
      h('div', { class: 'tiles' }, tile('Visits in 24 hours', a.day.n), tile('Failed in 24 hours', a.day.n ? percent(a.day.bad / a.day.n) : '–', many(a.day.bad, 'answer')),
        tile('Copies that work', `${a.works} of ${a.copies}`), tile('Memory', memory ? ram(memory) : '–', limit ? `of ${ram(limit)}` : null, limit ? meter(memory / limit, 0.92) : null)),
      a.running.length ? card('Copies', h('div', { class: 'rows' }, a.running.map((c) => h('div', { class: 'row' }, h('span', { class: 'm' }, h('div', { class: 't' }, can('servers') ? h('a', { href: `#servers/${a.server}/${encodeURIComponent(c.name)}` }, c.name) : c.name), h('div', { class: 'd' }, c.state === 'running' ? `Processor ${percent(c.busy)} · ${ram(c.memory)} · for ${ago(c.since)}${c.restarts ? ` · ${many(c.restarts, 'restart')}` : ''}` : `for ${ago(c.since)}`)), servicePill(c),
        may('logs') && can('logs') ? button('Log', step(() => logsOf(a.server, c.name))) : null, may('restart') && can('servers', 'edit') ? button(c.state === 'exited' ? 'Start' : 'Restart', step(() => restart(a.server, c.name, c.state === 'exited'))) : null)))) : null,
    ].filter(Boolean));
    list.replaceChildren(card('Releases', table(['Release', 'State', 'When', ''], a.releases.map((r) => h('tr', {}, h('td', {}, h('div', { class: 't' }, `${r.n}${r.back ? `, the same as ${r.back}` : r.files ? `, files of ${at(r.files)}` : ''}`), h('div', { class: 'd' }, r.image)),
      h('td', {}, r.state === 'live' ? pill('Runs now', 'grn', 'ok') : r.state === 'failed' ? pill('Did not work', 'red', 'bad') : r.state === 'old' ? pill('Earlier') : pill(STEPS[r.state], 'blu')), h('td', {}, at(r.at)),
      h('td', { class: 'acts' }, r.state === 'old' && may('publish') && !busy ? button('Go back to this', goBack(r)) : r.state === 'failed' && r.text && r !== last ? button('Why', step(() => open(`Release ${r.n}`, (close) => [h('pre', { class: 'log' }, r.text), h('div', { class: 'btns' }, button('Close', () => close(), 'fill'))], 'wide'))) : null))))));
  };
  draw();

  const places = h('div', { class: 'stack' });
  const drawDns = () => {
    if (!a.spec?.domains.length) return;
    const bad = dns?.domains.filter((d) => d.state !== 'ok') ?? [];
    places.replaceChildren(card(['Web address', button('Check again', step(checkDns))], h('div', { class: 'rows' }, a.spec.domains.map((d) => {
      const x = dns?.domains.find((y) => y.name === d);
      return h('div', { class: 'row' }, h('span', { class: 'm' }, h('a', { class: 't', href: `https://${d}`, target: '_blank', rel: 'noreferrer' }, d), x && x.state !== 'ok' ? h('div', { class: 'd' }, x.state === 'missing' ? 'This address does not exist yet.' : `It leads to ${x.found.join(', ')}${dns.ip ? ', not only to this server' : ''}.`) : null),
        !x ? pill('Looking…') : x.state === 'ok' ? pill('Leads here', 'grn', 'ok') : pill('Does not lead here', 'amb', 'warn'), x?.state === 'ok' ? button('Ask it every minute', watch(d)) : null);
    })), bad.length ? h('div', { class: 'pad stack' }, h('p', {}, 'Where you bought the domain, or where its DNS is, add this record. It can take some minutes until everybody sees it.'),
      table(['Type', 'Name', 'Value'], bad.map((d) => h('tr', {}, h('td', {}, 'A'), h('td', {}, d.name), h('td', {}, dns.ip ?? 'the public IP address of this server')))),
      h('p', { class: 'mut small' }, 'Remove other A and AAAA records with the same name. At Cloudflare choose “DNS only” (the grey cloud). HTTPS comes by itself as soon as the address leads here; ports 80 and 443 of the server must be open.')) : null));
  };
  const checkDns = async () => { dns = await api('app/dns', { id }); drawDns(); };
  if (can('apps', 'edit')) { drawDns(); if (a.spec.domains.length) void checkDns().catch(() => undefined); }

  const whole = (v) => (Number.isInteger(v) ? number(v) : v < 10 ? v.toFixed(1) : number(Math.round(v))), ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v < 10 ? Number(v.toFixed(1)) : number(Math.round(v))} ms`);
  const g = graphs('app/history', id, (x) => {
    const some = x.visits.filter((v) => v.n), web = a.domains.length || some.length;
    return [...(web ? [
      card('Visits a minute', lines({ name: 'Visits a minute', ...x, rows: x.visits.map((v) => ({ at: v.at, value: v.perMinute, more: `${many(v.n, 'visit')} in all` })), format: whole, least: 2 })),
      card('Failed answers', lines({ name: 'Failed answers', ...x, rows: some.map((v) => ({ at: v.at, value: v.bad / v.n, more: `${number(v.bad)} of ${number(v.n)}${v.wrong ? `, and ${number(v.wrong)} asked for what is not there` : ''}` })), format: percent, least: 0.1 })),
      card('Time to answer', lines({ name: 'Time to answer', ...x, rows: some.map((v) => ({ at: v.at, value: v.most, more: `or less for 95 of 100; half under ${ms(v.half)}` })), format: ms })),
    ] : []), ...serviceCharts(x, a.running.reduce((n, c) => n + c.limit, 0))];
  });
  await g.start();
  const care = can('backups') || can('jobs') ? await careOf({ id, name: a.name, busy: () => working(a) }, () => a.may.includes('publish') && !a.silent && a.live !== null, redraw) : { part: null, busy: () => false, again: async () => undefined };

  return {
    body: [back('#apps', 'Apps'), head,
      h('div', { class: 'stack' },
        h('div', { class: 'btns' }, may('publish') ? [h('a', { class: 'btn fill', href: `#apps/${id}/change` }, 'Change'), button('Update to the newest image', act('apps/update', {}))] : null, can('apps', 'delete') ? button('Remove', remove, 'bad') : null),
        can('apps', 'edit') && !a.silent && !a.may.includes('publish') ? banner('This server no longer lets Burgut change apps', `Run on it: ${ALLOW}`, 'blu', 'info') : null,
        top, places, care.part, list, g.parts, h('p', { class: 'mut small' }, 'Visits are only counted. Nobody writes down who came or what they opened.'),
        a.near.length ? h('p', { class: 'mut small' }, `It can reach ${a.near.map((n) => `${n.name} as “${n.alias}”`).join(', ')}, and they reach it as “${a.alias}”.`) : null)],
    again: async () => { a = { ...a, ...(await post('app', { id, quiet: true })) }; draw(); await care.again(); await g.again(); },
    soon: () => working(a) || care.busy(),
  };
}
