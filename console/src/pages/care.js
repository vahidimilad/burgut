/** Backups and timed jobs of an app, and the storage for backups in Settings. */
import { api, apiFile, can, owner, post, run, step } from './deck.js';
import { at, banner, button, card, empty, field, h, many, number, open, pill, say, size, sure, table } from './kit.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const clock = (t) => { const [a, b] = t.split(':').map(Number); return new Date(2000, 0, 1, a, b).toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit' }); };
export const whenText = (w) => ({
  minutes: () => `Every ${w.n} minutes`, hour: () => `Every hour, ${w.minute ? `${many(w.minute, 'minute')} past` : 'on the hour'}`, day: () => `Every day at ${clock(w.time)}`,
  week: () => `Every ${DAYS[w.day]} at ${clock(w.time)}`, month: () => `On day ${w.date} of every month at ${clock(w.time)}`,
})[w.every]() + (w.zone === ZONE ? '' : ` (${w.zone})`);

/** The fields for when something repeats, and `read()`. */
function whenForm(w, kinds) {
  const NAMES = { minutes: 'Every few minutes', hour: 'Every hour', day: 'Every day', week: 'Every week', month: 'Every month' };
  const pick = (all, value) => { const s = h('select', {}, all.map(([v, t]) => h('option', { value: String(v) }, t))); s.value = String(value); return s; };
  const every = pick(kinds.map((k) => [k, NAMES[k]]), w.every), n = pick([5, 10, 15, 30].map((x) => [x, `${x} minutes`]), w.n ?? 15), minute = pick([0, 5, 10, 15, 20, 30, 40, 45, 50].concat(w.minute ?? []).filter((x, i, a) => a.indexOf(x) === i).map((x) => [x, String(x)]), w.minute ?? 0);
  const day = pick(DAYS.map((x, i) => [i, x]), w.day ?? 0), date = pick(Array.from({ length: 28 }, (_, i) => [i + 1, String(i + 1)]), w.date ?? 1), time = h('input', { type: 'time', value: w.time ?? '03:00' });
  const more = h('div', { class: 'two' }), parts = { minutes: [['Repeat every', n]], hour: [['Minutes past the hour', minute]], day: [['Time', time]], week: [['Day', day], ['Time', time]], month: [['Day of the month', date], ['Time', time]] };
  const draw = () => more.replaceChildren(...parts[every.value].map(([t, i]) => field(t, i)));
  every.addEventListener('change', draw);
  draw();
  return { parts: [field('How often', every), more], read: () => ({ every: every.value, zone: ZONE, n: Number(n.value), minute: Number(minute.value), day: Number(day.value), date: Number(date.value), time: time.value }) };
}

export async function showKey() {
  const { key } = await api('storage/key');
  const kept = await open('The key of your backups', (close) => [
    h('p', {}, 'All backups are encrypted with this key. Save it in your password manager now.'),
    h('p', { class: 'mut' }, 'If the server of Burgut is lost, this key is the only way to open a backup. Nobody can make it again. Show it to nobody.'), h('p', { class: 'link' }, key),
    h('div', { class: 'btns' }, button('Copy', async () => { await navigator.clipboard.writeText(key); say('Copied.'); }), button('Later', () => close(false)), button('I saved it', () => close(true), 'fill')),
  ]);
  if (kept) await post('storage/kept');
  return kept;
}

const output = (title, text) => open(title, (close) => [h('pre', { class: 'log', tabindex: '0' }, text || 'It said nothing.'), h('div', { class: 'btns' }, button('Close', () => close(), 'fill'))], 'wide');
const quoted = (parts) => parts.map((p) => (/^[^\s"']+$/.test(p) ? p : p.includes('"') ? `'${p}'` : `"${p}"`)).join(' ');
const split = (line) => [...line.matchAll(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)].map(([w]) => w.replace(/"([^"]*)"|'([^']*)'/g, (_, a, b) => a ?? b));
const took = (ms) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : many(Math.round(ms / 60_000), 'minute'));

/** Both cards of an app: { part, again, busy }. `may` says whether the owner can act on the server now. */
export async function careOf(app, may, changed) {
  let c = await api('app/care', { id: app.id });
  const box = h('div', { class: 'stack' });
  const busy = () => c.backups.some((b) => b.state === 'running') || c.jobs.some((j) => j.runs.some((r) => r.state === 'running'));
  const load = async (ask = api) => { c = await ask('app/care', { id: app.id, quiet: true }); draw(); };
  const act = (path, body, text) => step(async () => { await api(path, { id: app.id, ...body }); if (text) say(text); await load(); });

  const plan = step(async () => {
    const done = await open('Backups', (close) => {
      const error = h('p', { class: 'error', role: 'alert' }), when = whenForm(c.plan?.when ?? { every: 'day', time: '03:00' }, ['day', 'week']), keep = h('input', { inputmode: 'numeric', maxlength: '3', value: c.plan?.keep ?? 14 });
      return h('form', { class: 'form', novalidate: true, onsubmit: (e) => { e.preventDefault(); void run(e.submitter, async () => { await api('backups/plan', { id: app.id, when: when.read(), keep: Number(keep.value) }); close('on'); }, error); } },
        when.parts, field('How many to keep', keep), h('p', { class: 'mut small' }, 'The app stands still while its files are read: usually a second or two, longer with many gigabytes. A database is copied as it is at one moment.'), error,
        h('div', { class: 'btns' }, c.plan ? button('Turn off', step(async () => { await api('backups/plan', { id: app.id, when: null }); close('off'); }, error), 'bad') : null, button('Cancel', () => close(null)), h('button', { class: 'btn fill' }, 'Save')));
    });
    if (!done) return;
    await load();
    if (done === 'on' && !c.kept) { await showKey(); await load(); }
  });
  const restore = (b) => step(async () => {
    const go = await sure('Put this backup back?', `The files of ${app.name} become again what they were ${at(b.at)}. What is there now is backed up first, so you can undo this. The app is away while the files are copied. If it does not start with them, it goes on with the files it has now.`, 'Put back', false);
    if (!go) return;
    await api('backups/restore', { id: app.id, backup: b.id });
    await changed();
  });
  const WHY = { timer: '', hand: 'Made by hand', restore: 'Made before a restore' };
  function backups() {
    if (!c.folders && !c.backups.length) return null;
    const rows = c.backups.map((b) => h('tr', {},
      h('td', {}, h('div', { class: 't' }, at(b.at)), WHY[b.why] ? h('div', { class: 'd' }, WHY[b.why]) : null),
      h('td', {}, b.state === 'running' ? pill('On its way', 'blu') : b.state === 'failed' ? pill('Failed', 'red', 'bad') : b.away ? pill('Here and in the storage', 'grn', 'ok') : pill('Only on this server', 'amb', 'warn'),
        b.state === 'good' ? h('div', { class: 'd' }, `${many(b.files, 'entry', 'entries')}, ${size(b.bytes)}${b.still ? `, stood still ${b.still} s` : ''}${b.looked ? ', fetched back and read' : ''}`) : null),
      h('td', { class: 'acts' }, b.text ? button('Why', step(() => output('Backup', b.text))) : null, b.state === 'good' && may() && can('backups', 'edit') && !app.busy() ? button('Put back', restore(b)) : null)));
    return card(['Backups', can('backups', 'add') ? button('Back up now', act('backups/now', {}, 'The backup is on its way.'), '', { disabled: !may() }) : null, can('backups', 'edit') ? button(c.plan ? 'Change' : 'Turn on', plan, c.plan ? '' : 'fill') : null],
      h('div', { class: 'pad stack' },
        c.plan ? h('p', {}, `${whenText(c.plan.when)} · the last ${number(c.plan.keep)} are kept · next ${at(c.plan.next)}`) : banner('The files of this app are not backed up', 'They are only on one disk. Turn on backups to keep copies.'),
        c.kept === false && owner() ? banner('Save the key of your backups', h('span', {}, 'Without it nobody can open them if Burgut is lost. ', button('Show the key', step(async () => { await showKey(); await load(); })))) : null,
        (c.plan || c.backups.length) && !c.away ? banner('The backups are only on the same server', owner() ? h('span', {}, 'If its disk breaks, they are gone too. ', h('a', { href: '#settings' }, 'Add a storage'), ' in another place.') : 'If its disk breaks, they are gone too.', 'blu', 'info') : null),
      rows.length ? h('div', { class: 'tall' }, table(['Made', 'State', ''], rows)) : null);
  }

  const edit = (j) => step(async () => {
    const done = await open(j ? `Change ${j.name}` : 'Add a timed job', (close) => {
      const error = h('p', { class: 'error', role: 'alert' }), name = h('input', { maxlength: '30', placeholder: 'clean-up', value: j?.name ?? '', autocomplete: 'off' }), command = h('input', { placeholder: 'node clean.js', value: j ? quoted(j.command) : '', autocomplete: 'off', spellcheck: 'false' });
      const minutes = h('input', { inputmode: 'numeric', maxlength: '3', value: j?.minutes ?? 30 }), when = whenForm(j?.when ?? { every: 'day', time: '04:00' }, ['minutes', 'hour', 'day', 'week', 'month']), active = h('input', { type: 'checkbox', checked: j?.active ?? true });
      return h('form', { class: 'form', novalidate: true, onsubmit: (e) => { e.preventDefault(); void run(e.submitter, async () => {
        await api('jobs/save', { id: app.id, job: j?.id, name: name.value.trim(), command: split(command.value), minutes: Number(minutes.value), when: when.read(), active: active.checked });
        close(true);
      }, error); } },
      j ? null : field('Name', name), field('Command', command), when.parts, field('Stop it after, minutes', minutes), j ? h('label', { class: 'tick' }, active, 'It runs at its times') : null,
      h('p', { class: 'mut small' }, 'It starts in a new container with the image, settings and folders of this app, and may use as much memory as one copy of it. You get an email when it fails.'), error,
      h('div', { class: 'btns' }, button('Cancel', () => close(null)), h('button', { class: 'btn fill' }, 'Save')));
    });
    if (done) await load();
  });
  const runs = (j) => step(() => open(`Runs of ${j.name}`, (close) => [
    h('div', { class: 'stack' }, j.runs.map((r) => h('details', { open: r === j.runs[0] }, h('summary', {}, `${at(r.at)}: ${r.state === 'good' ? `worked, ${took(r.doneAt - r.at)}` : r.state === 'failed' ? 'failed' : 'running now'}${r.why === 'hand' ? ', by hand' : ''}`), h('pre', { class: 'log short', tabindex: '0' }, r.text || 'It said nothing.')))),
    h('div', { class: 'btns' }, button('Close', () => close(), 'fill'))], 'wide'));
  const drop = (j) => step(async () => { if (await sure(`Remove ${j.name}?`, 'It runs no more, and what its last runs said is deleted.', 'Remove')) { await api('jobs/remove', { id: app.id, job: j.id }); await load(); } });
  const jobs = () => card(['Timed jobs', can('jobs', 'add') ? button('Add a job', edit(null)) : null], c.jobs.length ? h('div', { class: 'rows' }, c.jobs.map((j) => {
    const last = j.runs[0];
    return h('div', { class: 'row' }, h('span', { class: 'm' }, h('div', { class: 't' }, j.name), j.command ? h('div', { class: 'code' }, quoted(j.command)) : null,
      h('div', { class: 'd' }, `${whenText(j.when)}${j.active ? ` · next ${at(j.next)}` : ''}${last ? ` · last ${at(last.at)}` : ''}`)),
    !j.active ? pill('Paused') : last?.state === 'running' ? pill('Running', 'blu') : last?.state === 'failed' ? pill('Failed', 'red', 'bad') : last ? pill('Worked', 'grn', 'ok') : null,
    h('div', { class: 'btns' }, last ? button('Runs', runs(j)) : null, can('jobs', 'edit') && may() && last?.state !== 'running' ? button('Run now', act('jobs/run', { job: j.id }, 'It starts now.')) : null, can('jobs', 'edit') ? button('Change', edit(j)) : null, can('jobs', 'delete') ? button('Remove', drop(j), 'bad') : null));
  })) : empty('No jobs. A job is a command of this app that runs at set times, such as a clean-up every night.'));

  const draw = () => box.replaceChildren(...[can('backups') ? backups() : null, can('jobs') ? jobs() : null].filter(Boolean));
  draw();
  return { part: box, busy, again: async () => { await load(post); } };
}

/** The card in Settings. */
export async function storageCard(redraw) {
  const s = await api('storage'), error = h('p', { class: 'error', role: 'alert' });
  const url = h('input', { value: s.url ?? '', placeholder: 'https://s3.ca-central-1.amazonaws.com', inputmode: 'url', autocomplete: 'off' }), bucket = h('input', { value: s.bucket ?? '', autocomplete: 'off' }), region = h('input', { value: s.region ?? '', placeholder: 'ca-central-1', autocomplete: 'off' });
  const user = h('input', { value: s.user ?? '', autocomplete: 'off', spellcheck: 'false' }), secret = h('input', { type: 'password', autocomplete: 'new-password', placeholder: s.url ? 'As before' : '' });
  const save = async () => {
    const { kept } = await api('storage/save', { url: url.value, bucket: bucket.value, region: region.value, user: user.value, secret: secret.value });
    say('Saved. Burgut wrote a file there, read it back and deleted it.');
    if (!kept) await showKey();
    await redraw();
  };
  const remove = async () => {
    if (!(await sure('Stop using this storage?', 'New backups then stay only on their own servers. The files that are in the storage stay there, and Burgut cannot fetch them any more.', 'Stop'))) return;
    await api('storage/remove');
    await redraw();
  };
  return card('Storage for backups', h('form', { class: 'pad form', novalidate: true, onsubmit: (e) => { e.preventDefault(); void run(e.submitter, save, error); } },
    h('p', { class: 'mut' }, 'A copy of every backup goes there, so nothing is lost when a server breaks. Use any storage that speaks S3, best at another company or in another city. Everything is encrypted before it leaves the server.'),
    s.url ? (s.text ? banner('Burgut itself could not be backed up', s.text) : h('p', {}, s.self ? `Burgut itself is saved there every day. Last time: ${at(s.self)}` : 'Burgut itself is saved there every day. The first time is on its way.')) : null,
    field('Address', url), h('div', { class: 'two' }, field('Bucket', bucket), field('Region', region)), h('div', { class: 'two' }, field('Access key', user), field('Secret key', secret)), error,
    owner() ? h('div', { class: 'btns' }, h('button', { class: 'btn fill' }, 'Save and try it'), s.url ? button('Stop using it', step(remove), 'bad') : null) : h('p', { class: 'mut small' }, 'Only owners can change this.'),
    s.kept !== null && owner() ? h('div', { class: 'stack' }, s.kept ? null : banner('Save the key of your backups', 'Without it nobody can open them if Burgut is lost.'), h('div', {}, button('Show the backup key', step(async () => { if (await showKey()) await redraw(); })))) : null,
    h('p', { class: 'mut small' }, 'The access key stays in Burgut: your servers never get it, and they cannot delete what is in the storage. Give it only this one bucket. If the storage can keep old versions or lock files, turn that on: then nobody who gets into Burgut can delete your backups either.')));
}

/** The card in Settings where an owner takes a backup of Burgut home. */
export function downloadCard() {
  const error = h('p', { class: 'error', role: 'alert' });
  const take = async () => {
    const name = await apiFile('storage/download');
    say(`Saved as ${name}. Keep it on another computer or drive.`);
    if (!(await api('storage')).kept) await showKey();
  };
  return card('Download a backup of Burgut', h('div', { class: 'pad stack' },
    h('p', { class: 'mut' }, 'One encrypted file with everything Burgut knows: people, roles, settings, servers, apps and history. Keep it somewhere other than this server. Every owner gets an email each time one is taken.'),
    h('p', { class: 'mut small' }, 'To open it you need the backup key: save that in your password manager. To put it back, copy the file to the server of Burgut and run: sudo burgut restore file.bgt'),
    error, h('div', { class: 'btns' }, button('Download a backup', step(take, error), 'fill'), button('Show the backup key', step(showKey)))));
}
