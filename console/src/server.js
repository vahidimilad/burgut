import { createReadStream, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { dirname } from 'node:path';

import { readAddress } from './address.js';
import { createApp } from './app.js';
import { createKeys } from './crypto.js';
import { loadPages } from './pages.js';
import { openStore } from './store.js';

const env = process.env;
let keys, origin;
try {
  keys = createKeys(env.DECK_SECRET);
  origin = readAddress(env.DECK_ADDRESS);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
const file = env.DATABASE ?? '/data/deck.db', store = openStore(file); // what is written for a moment goes next to it
const { handle, room, look, tidy, known } = createApp({ store, keys, origin, work: dirname(file), secret: env.DECK_SECRET });
const pages = loadPages(origin);

const ALL_AT_ONCE = 48_000_000; // bytes of unfinished requests; above it new ones are turned away before memory runs out
const STRANGER_AT_ONCE = 8; // unfinished requests from one address that is not signed in, nor a server with its key
let reading = 0;
const strangers = new Map(); // address → requests being read
// Behind Caddy, which writes this header itself, the last address in it is the visitor's. Without a domain there is no
// Caddy, and whoever reaches the port could write anything there.
const proxied = origin.startsWith('https://');
// Caddy also joins the networks of the apps on this server, so they can reach each other by their addresses. It says which
// of its addresses a request came in on; visitors come in on the network Burgut shares with Caddy, apps on their own.
const home = new BlockList();
for (const card of Object.values(networkInterfaces()).flat()) {
  if (card && !card.internal) home.addSubnet(card.address, Number(card.cidr.split('/')[1]), card.family === 'IPv6' ? 'ipv6' : 'ipv4');
}
const fromApp = (req) => {
  const door = req.headers['x-burgut-door'];
  if (!proxied || door === undefined) return false; // not through Caddy: the port is on this machine only
  const at = String(door).replace(/^\[|\]$/g, '').replace(/^::ffff:(?=\d+\.)/, '');
  return !isIP(at) || !home.check(at, isIP(at) === 6 ? 'ipv6' : 'ipv4');
};
const addressOf = (req) => (proxied && String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim()) || req.socket.remoteAddress;

/** The JSON object of a request, or null when it is too big or not one. */
async function readBody(req, most) {
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return null;
  const parts = [];
  let size = 0;
  try {
    for await (const p of req) {
      size += p.length;
      reading += p.length;
      if (size > most || reading > ALL_AT_ONCE) return null;
      parts.push(p);
    }
  } finally {
    reading -= size;
  }
  try {
    const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

/** A file to take home, such as a backup. `done` deletes it afterwards, also when the browser hangs up. */
function sendFile(res, { file, name, done }) {
  let ended = false;
  const end = () => { if (!ended) { ended = true; done?.(); } };
  res.on('close', end);
  if (res.destroyed) return end();
  res.writeHead(200, {
    'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${String(name).replace(/[^\w.-]/g, '_')}"`,
    'Content-Length': statSync(file).size, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  });
  createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

const server = createServer(async (req, res) => {
  const path = (req.url ?? '').split('?')[0];
  const send = (status, body, cookie) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(status === 413 ? { Connection: 'close' } : {}), ...(cookie ? { 'Set-Cookie': cookie } : {}) });
    res.end(JSON.stringify(body));
  };
  if (fromApp(req)) return send(403, { error: 'door' });
  try {
    const page = (req.method === 'GET' || req.method === 'HEAD') && pages.get(path); // Node sends no body for HEAD
    if (page) return res.writeHead(200, page.headers).end(page.body);
    const ip = addressOf(req);
    let body = {};
    if (req.method === 'POST') {
      const { most, known: who } = room({ path, auth: req.headers.authorization, cookies: req.headers.cookie });
      const n = who ? 0 : strangers.get(ip) ?? 0;
      if (n >= STRANGER_AT_ONCE) return send(429, { error: 'wait' }); // before reading: holding bodies open costs nothing else
      if (!who) strangers.set(ip, n + 1);
      try {
        body = await readBody(req, most);
      } finally {
        if (!who) { const left = (strangers.get(ip) ?? 1) - 1; if (left) strangers.set(ip, left); else strangers.delete(ip); }
      }
    }
    if (!body) return send(413, { error: 'body' });
    const answer = await handle({
      method: req.method, path, auth: req.headers.authorization, body, ip, from: req.headers.origin, cookies: req.headers.cookie,
      onGone: (call) => res.on('close', call),
    });
    if (answer.file) return sendFile(res, answer);
    if (!res.destroyed) send(answer.status, answer.body, answer.cookie);
  } catch (err) {
    if (req.destroyed && !req.complete) return; // the caller hung up: not a failure of ours
    // Only a path we know: anything else is text a stranger typed.
    console.error(`failed ${req.method} ${known(path) ? path : '(unknown path)'} ${err instanceof Error ? err.stack : 'error'}`);
    if (!res.headersSent) send(500, { error: 'server' });
  }
});
server.requestTimeout = 20_000;
server.listen(Number(env.PORT ?? 8790), () => console.log(`Burgut is ready at ${origin}`));
setInterval(() => look().catch((err) => console.error(`look failed ${err?.stack}`)), 60_000).unref();
setInterval(tidy, 3_600_000).unref();
process.on('SIGTERM', () => {
  server.close(() => { store.close(); process.exit(0); });
  server.closeAllConnections(); // helpers hold a waiting request open
});
