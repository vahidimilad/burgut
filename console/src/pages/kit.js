/** Small parts the page is made of. Everything from the server goes in as text, never as HTML. */
export const $ = (id) => document.getElementById(id);

/** h('p', { class: 'mut', onclick }, 'text', child, null) */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false).map((c) => (c instanceof Node ? c : String(c))));
  return el;
}

const ICONS = {
  overview: 'M4 20V10M10 20V4M16 20v-7M22 20H2', users: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1M16 3.5a4 4 0 0 1 0 7M22 21v-1a6 6 0 0 0-4-5.6',
  errors: 'M12 8v5M12 16.500v.01M8 3h8l5 5v8l-5 5H8l-5-5V8z', logs: 'M6 3h9l4 4v14H6zM9 11h7M9 15h7M9 7h3',
  sites: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.500 2.600 3.800 5.600 3.800 9s-1.300 6.400-3.800 9c-2.500-2.600-3.800-5.600-3.800-9S9.500 5.600 12 3z', servers: 'M4 4h16v6H4zM4 14h16v6H4zM8 7h.01M8 17h.01',
  apps: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM16.500 13v7M13 16.500h7',
  settings: 'M4 7h9M17 7h3M4 17h3M11 17h9M13 4.500v5M11 14.500v5',
  team: 'M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6zM9 12l2 2 4-4', me: 'M15.500 13.500a5 5 0 1 0-4.800-3.600L3.500 17v3.500H7V18h2.500v-2.500l1.800-1.800a5 5 0 0 0 4.200-.2zM16.500 7.500h.01', ok: 'M5 12.500l4.500 4.500L19 7.500', bad: 'M6 6l12 12M18 6L6 18', warn: 'M12 8v5M12 17h.01M10.300 4L2.500 18a2 2 0 0 0 1.700 3h15.600a2 2 0 0 0 1.700-3L13.700 4a2 2 0 0 0-3.400 0z', info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01',
};
export function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'i');
  svg.setAttribute('aria-hidden', 'true');
  path.setAttribute('d', ICONS[name]);
  svg.append(path);
  return svg;
}

// ---- Words and numbers ----

const part = (options) => new Intl.DateTimeFormat('en-CA', options);
const TIME = part({ month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), CLOCK = part({ hour: 'numeric', minute: '2-digit' });
export const time = (ms) => (new Date(ms).toDateString() === new Date().toDateString() ? `Today, ${CLOCK.format(ms)}` : TIME.format(ms));
/** The same inside a sentence. */
export const at = (ms) => time(ms).replace('Today', 'today');
export const number = (n) => n.toLocaleString('en-CA');
export const size = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(1)} MB` : `${Math.ceil(bytes / 1000)} KB`);
/** Memory is counted in steps of 1024, as Docker does: a limit of 256 MB reads 256 MB. */
export const ram = (bytes) => { const mb = bytes / 1024 ** 2; return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : mb >= 10 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`; };
/** "5 minutes", "3 days" */
export function ago(ms) {
  const m = Math.max(0, Math.round((Date.now() - ms) / 60_000));
  return m < 60 ? many(m, 'minute') : m < 48 * 60 ? many(Math.round(m / 60), 'hour') : many(Math.round(m / 1440), 'day');
}
export const many = (n, one, more = `${one}s`) => `${number(n)} ${n === 1 ? one : more}`;

// ---- Parts ----

export const pill = (text, tone, ic) => h('span', { class: `pill ${tone ?? ''}` }, ic ? icon(ic) : null, text);
export const button = (text, onclick, kind = '', more = {}) => h('button', { class: `btn ${kind}`, type: 'button', onclick, ...more }, text);
export const card = (title, ...body) => h('section', { class: 'card' }, title ? h('div', { class: 'top' }, ...(Array.isArray(title) ? [h('h2', {}, title[0]), ...title.slice(1)] : [h('h2', {}, title)])) : null, ...body);
export const tile = (label, value, detail, meter) => h('div', { class: 'card tile' }, h('span', { class: 'mut small' }, label), h('b', { class: typeof value === 'number' || /^[\d$-]/.test(value) ? 'num' : 'word-value' }, typeof value === 'number' ? number(value) : value), detail ? h('span', { class: 'mut small' }, detail) : null, meter ?? null);
export const banner = (title, text, tone = '', ic = 'warn') => h('div', { class: `ban ${tone}` }, icon(ic), h('div', { class: 'm' }, h('div', { class: 't' }, title), text ? h('div', { class: 'small' }, text) : null));
export const field = (label, input) => h('label', { class: 'f' }, label, input);
export const empty = (text) => h('p', { class: 'empty' }, text);
export function meter(share, high) {
  const fill = h('i');
  fill.style.width = `${Math.round(Math.min(1, share) * 100)}%`;
  return h('div', { class: `meter ${share > high ? 'red' : ''}` }, fill);
}
export const table = (heads, rows) => h('div', { class: 'scroll' }, h('table', {}, h('thead', {}, h('tr', {}, heads.map((t) => h('th', { scope: 'col', class: t.startsWith('>') ? 'r' : null }, t.replace('>', ''))))), h('tbody', {}, rows)));

let toastTimer;
export function say(text) {
  $('toast').textContent = text;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($('toast').textContent = ''), 4500);
}

/** A window over the page. `build(close)` returns what is in it. Resolves with what `close` was given. */
export function open(title, build, kind = '') {
  return new Promise((resolve) => {
    const box = h('dialog', { class: kind, 'aria-label': title });
    let answer = null;
    box.append(h('div', { class: 'form' }, h('h2', {}, title), build((value) => { answer = value; box.close(); })));
    box.addEventListener('close', () => { box.remove(); resolve(answer); });
    document.body.append(box);
    box.showModal();
  });
}
export const sure = (title, text, action, bad = true) => open(title, (close) => [
  h('p', { class: 'mut' }, text),
  h('div', { class: 'btns' }, button('Cancel', () => close(false)), button(action, () => close(true), `fill ${bad ? 'bad' : ''}`)),
]);

/**
 * One line over time. rows: [{ at, value, more }], `at` in seconds; a missing step leaves a gap. `high` fixes the top,
 * else it follows the values, but is not under `least`. The mouse, a finger or the arrow keys move the same readout.
 */
export function lines({ name, rows, step, from, to, format, high, least = 0 }) {
  if (!rows.length) return empty('Nothing in this time yet.');
  const most = Math.max(...rows.map((r) => r.value), least);
  const unit = 10 ** Math.floor(Math.log10(most || 1));
  const top = high ?? ([1, 2, 5, 10].find((n) => n * unit >= most) ?? 10) * unit;
  const x = (at) => ((at - from) / Math.max(to - from, 1)) * 100, y = (v) => 100 - (Math.min(v, top) / top) * 100;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const runs = [];
  for (const r of rows) (runs.length && r.at - runs.at(-1).at(-1).at <= step * 1.5 ? runs.at(-1) : runs[runs.push([]) - 1]).push(r);
  for (const part of runs) {
    const path = document.createElementNS(NS, 'path');
    const points = part.map((r) => `${x(r.at).toFixed(2)} ${y(r.value).toFixed(2)}`);
    if (part.length === 1) path.setAttribute('class', 'one');
    path.setAttribute('d', `M${points.join('L')}${part.length === 1 ? 'h.01' : ''}`); // a single reading shows as a dot
    svg.append(path);
  }
  const tip = h('div', { class: 'tip', hidden: true, role: 'status' }), cross = h('div', { class: 'cross', hidden: true }), dot = h('i', { class: 'dot', hidden: true });
  let shown = -1;
  const label = (at) => time(at * 1000);
  const show = (i) => {
    shown = i;
    for (const el of [tip, cross, dot]) el.hidden = i < 0;
    if (i < 0) return;
    const r = rows[i];
    cross.style.left = dot.style.left = `${x(r.at)}%`;
    dot.style.top = `${y(r.value)}%`;
    tip.replaceChildren(h('b', { class: 'num' }, format(r.value)), r.more ? ` ${r.more}` : '', h('br'), label(r.at));
    const half = tip.offsetWidth / 2, room = plot.offsetWidth;
    tip.style.left = `${Math.min(room - half, Math.max(half, (x(r.at) / 100) * room))}px`;
    tip.style.top = `${Math.max(tip.offsetHeight - 14, (y(r.value) / 100) * plot.offsetHeight - 10)}px`;
  };
  const nearest = (e) => {
    const box = plot.getBoundingClientRect(), at = from + ((e.clientX - box.left) / box.width) * (to - from);
    return rows.reduce((best, r, i) => (Math.abs(r.at - at) < Math.abs(rows[best].at - at) ? i : best), 0);
  };
  const grid = [0, 0.5, 1].map((part) => {
    const line = h('div', { class: 'grid' }, h('span', {}, format(top * part)));
    line.style.bottom = `${part * 100}%`;
    return line;
  });
  const plot = h('div', {
    class: 'plot', tabindex: '0', role: 'group', 'aria-label': `${name}. Use the left and right arrow keys, or the table below.`,
    onpointermove: (e) => show(nearest(e)), onpointerdown: (e) => show(nearest(e)), onpointerleave: () => show(-1), onblur: () => show(-1),
    onfocus: () => plot.matches(':focus-visible') && show(rows.length - 1),
    onkeydown: (e) => {
      const move = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (move) { e.preventDefault(); show(Math.min(rows.length - 1, Math.max(0, shown + move))); }
    },
  }, grid, svg, cross, dot, tip);
  const asTable = h('details', { class: 'pad', ontoggle: () => {
    if (asTable.open && asTable.children.length === 1) asTable.append(h('div', { class: 'tall' }, table(['When', `>${name}`], [...rows].reverse().map((r) => h('tr', {}, h('td', {}, label(r.at)), h('td', { class: 'r' }, format(r.value)))))));
  } }, h('summary', {}, 'Show as a table'));
  return h('div', {}, h('div', { class: 'chart' }, plot, h('div', { class: 'days' }, h('span', {}, label(from)), h('span', {}, 'Now'))), asTable);
}
