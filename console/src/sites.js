/** Asks each website every minute whether it answers. Only the status and the time it took are kept. */
import { lookup as dnsLookup } from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

import { no, ok } from './answers.js';
import { random } from './crypto.js';
import { rangeOf, slots, tidyHistory } from './history.js';

const MOST = 50, LONGEST_MS = 10_000, FAILS = 2;

function cleanUrl(v) {
  if (typeof v !== 'string' || !v.trim() || v.length > 300) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v.trim()) ? v.trim() : `https://${v.trim()}`);
    return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && u.hostname ? u.href : null;
  } catch {
    return null;
  }
}
const REASONS = {
  ENOTFOUND: 'there is no such address', EAI_AGAIN: 'the address could not be looked up', ECONNREFUSED: 'the server refuses the connection', ECONNRESET: 'the connection was cut off',
  INWARD: 'it leads to Burgut\'s own machine, where Burgut does not ask', CERT_HAS_EXPIRED: 'its certificate has expired', ERR_TLS_CERT_ALTNAME_INVALID: 'its certificate is for another address', DEPTH_ZERO_SELF_SIGNED_CERT: 'its certificate is not trusted',
};
/** Addresses of Burgut's own machine, and where hosting companies hand out a server's keys. A LAN stays allowed.
 * The list also knows them written as IPv6, such as ::ffff:7f00:1. */
const OWN = new BlockList();
for (const [net, bits] of [['127.0.0.0', 8], ['169.254.0.0', 16], ['0.0.0.0', 8]]) OWN.addSubnet(net, bits, 'ipv4');
for (const a of ['::1', '::']) OWN.addAddress(a, 'ipv6');
OWN.addSubnet('fe80::', 10, 'ipv6');
const nearby = (address) => { const kind = isIP(address); return kind ? OWN.check(address, kind === 6 ? 'ipv6' : 'ipv4') : true; };
const defaultLookup = (host) => dnsLookup(host, { all: true, verbatim: true });
const timedOut = (err) => err?.name === 'TimeoutError' || err?.cause?.name === 'TimeoutError';
const why = (err) => (timedOut(err) ? 'no answer in 10 seconds' : REASONS[err?.cause?.code ?? err?.code] ?? 'no connection');

/** One GET to the address that was checked, never to a new answer of the name server. The certificate is checked for the
 * name. Only the status counts: the body is not read, and a redirect is not followed. */
export function askAt(url, { address, family, headers, signal }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    // Answered on the next tick: Node's TLS breaks when a lookup answers at once.
    const pin = address && ((host, o, done) => process.nextTick(() => (o?.all ? done(null, [{ address, family }]) : done(null, address, family))));
    const req = (u.protocol === 'https:' ? https : http).request(u, { method: 'GET', headers, signal, ...(pin ? { lookup: pin } : {}) }, (res) => {
      resolve({ status: res.statusCode });
      res.destroy();
    });
    req.on('error', reject);
    req.end();
  });
}

export function createSites({ store, now, problems, note, fetchImpl = askAt, lookup = defaultLookup }) {
  const find = (id) => store.get('SELECT * FROM sites WHERE id = ?', String(id));
  /** True when the address leads to this machine or its cloud: Burgut does not ask there. */
  async function inward(url) {
    try {
      await target(url);
      return false;
    } catch (err) {
      return err?.code === 'INWARD';
    }
  }
  /** The address to ask: one that was checked. Refused when any address of the name leads to this machine or its cloud. */
  async function target(url) {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '');
    const inwardError = () => Object.assign(new Error('inward'), { code: 'INWARD' });
    if (isIP(host)) {
      if (nearby(host)) throw inwardError();
      return {};
    }
    let found;
    try {
      found = await lookup(host);
    } catch (err) {
      throw Object.assign(new Error('lookup'), { code: err?.code === 'EAI_AGAIN' ? 'EAI_AGAIN' : 'ENOTFOUND' });
    }
    if (!found.length) throw Object.assign(new Error('lookup'), { code: 'ENOTFOUND' });
    if (found.some((a) => nearby(a.address))) throw inwardError();
    return { address: found[0].address, family: found[0].family ?? isIP(found[0].address) };
  }

  async function check(site) {
    const start = performance.now();
    let good = false, answer;
    try {
      const to = await target(site.url);
      // A redirect is an answer too: it is not followed, so it cannot lead Burgut to a place it would not ask itself.
      const r = await fetchImpl(site.url, { ...to, headers: { 'User-Agent': 'Burgut' }, redirect: 'manual', signal: AbortSignal.timeout(LONGEST_MS) });
      void r.body?.cancel?.().catch(() => undefined);
      good = r.status < 400;
      answer = String(r.status);
    } catch (err) {
      answer = why(err);
    }
    const ms = Math.round(performance.now() - start);
    const current = find(site.id);
    if (current?.url !== site.url) return; // changed or removed while we were asking
    const fails = good ? 0 : current.fails + 1;
    store.together(() => {
      store.run('UPDATE sites SET at = ?, fails = ?, answer = ?, ms = ? WHERE id = ?', now(), fails, answer, good ? ms : null, site.id);
      for (const { step, at } of slots(now())) {
        store.run(`INSERT INTO checks (site, step, at, n, good, ms) VALUES (?, ?, ?, 1, ?, ?) ON CONFLICT DO UPDATE SET n = n + 1, good = good + excluded.good,
          ms = CASE WHEN good + excluded.good = 0 THEN 0 ELSE (ms * good + excluded.ms) / (good + excluded.good) END`, site.id, step, at, good ? 1 : 0, good ? ms : 0);
      }
    });
    problems.keep(site.id, current.name, fails >= FAILS ? [{ id: `${site.id} down`, text: `${current.name} does not work: ${/^\d+$/.test(answer) ? `it answers with error ${answer}` : answer}.`, after: 0 }] : []);
  }
  let looking = false;
  async function look() {
    if (looking) return;
    looking = true;
    try {
      const all = store.all('SELECT * FROM sites');
      for (let i = 0; i < all.length; i += 10) await Promise.all(all.slice(i, i + 10).map(check));
    } finally {
      looking = false;
    }
  }

  /** The share of good checks in 30 days, from the largest steps. */
  const uptime = (id) => {
    const r = store.get('SELECT sum(n) n, sum(good) good FROM checks WHERE site = ? AND step = ?', id, 6 * 3600);
    return r.n ? r.good / r.n : null;
  };
  const card = (s) => ({ id: s.id, name: s.name, url: s.url, at: s.at, answer: s.answer, ms: s.ms, works: s.at === null ? null : s.fails < FAILS, uptime: uptime(s.id) });
  const all = () => store.all('SELECT * FROM sites ORDER BY name COLLATE NOCASE').map(card);
  function history({ id, range }) {
    const r = rangeOf(range, now());
    if (!r || !find(id)) return no(404, 'gone');
    return ok({ ...r, rows: store.all('SELECT at, n, good, ms FROM checks WHERE site = ? AND step = ? AND at >= ? ORDER BY at', String(id), r.step, r.from) });
  }
  async function save({ id, name: typed, url: u }, s) {
    const url = cleanUrl(u), old = id ? find(id) : null;
    if (!url) return no(400, 'url');
    if (await inward(url)) return no(400, 'url_inward');
    if (id && !old) return no(404, 'gone');
    const name = (typeof typed === 'string' ? typed.replace(/\s+/g, ' ').trim().slice(0, 60) : '') || new URL(url).hostname;
    if (!old && store.get('SELECT count(*) n FROM sites').n >= MOST) return no(409, 'most');
    const key = old?.id ?? random(16);
    if (!old) store.run('INSERT INTO sites (id, name, url, added_at) VALUES (?, ?, ?, ?)', key, name, url, now());
    else {
      store.run('UPDATE sites SET name = ?, url = ? WHERE id = ?', name, url, key);
      if (old.url !== url) {
        store.run('UPDATE sites SET at = NULL, fails = 0, answer = NULL, ms = NULL WHERE id = ?', key);
        store.run('DELETE FROM checks WHERE site = ?', key);
        problems.forget(key);
      }
    }
    note(s.staff, old ? 'changed a website' : 'added a website', key);
    if (old?.url !== url) void check(find(key)).catch((err) => console.error(`check failed ${err?.name}`));
    return ok({ id: key });
  }
  function remove({ id }, s) {
    if (!store.run('DELETE FROM sites WHERE id = ?', String(id))) return no(404, 'gone');
    problems.forget(String(id));
    note(s.staff, 'removed a website', String(id));
    return ok();
  }
  return {
    look, all,
    tidy: () => tidyHistory(store, 'checks', now()),
    routes: {
      sites: { who: 'all', run: () => ok({ sites: all() }) },
      site: { who: 'all', run: ({ id }) => { const s = find(id); return s ? ok(card(s)) : no(404, 'gone'); } },
      'site/history': { who: 'all', run: history },
      'sites/save': { who: 'owner', run: save },
      'sites/remove': { who: 'owner', run: remove },
    },
  };
}
