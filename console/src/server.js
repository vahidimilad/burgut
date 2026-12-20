import { createServer } from 'node:http';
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
let reading = 0;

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

const server = createServer(async (req, res) => {
  const path = (req.url ?? '').split('?')[0];
  const send = (status, body, cookie) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(status === 413 ? { Connection: 'close' } : {}), ...(cookie ? { 'Set-Cookie': cookie } : {}) });
    res.end(JSON.stringify(body));
  };
  try {
    const page = req.method === 'GET' && pages.get(path);
    if (page) return res.writeHead(200, page.headers).end(page.body);
    const body = req.method === 'POST' ? await readBody(req, room({ path, auth: req.headers.authorization, cookies: req.headers.cookie })) : {};
    if (!body) return send(413, { error: 'body' });
    // Caddy writes this header itself. Without Caddy only this machine can reach us.
    const ip = String(req.headers['x-forwarded-for'] ?? '').split(',').pop().trim() || req.socket.remoteAddress;
    const answer = await handle({
      method: req.method, path, auth: req.headers.authorization, body, ip, from: req.headers.origin, cookies: req.headers.cookie,
      onGone: (call) => res.on('close', call),
    });
    if (!res.destroyed) send(answer.status, answer.body, answer.cookie);
  } catch (err) {
    if (req.destroyed && !req.complete) return; // the caller hung up: not a failure of ours
    // Only a path we know: anything else is text a stranger typed.
    console.error(`failed ${req.method} ${known(path) ? path : '(unknown path)'} ${err instanceof Error ? err.stack : 'error'}`);
    if (!res.headersSent) send(500, { error: 'server' });
  }
});
server.requestTimeout = 20_000;
server.listen(Number(env.PORT ?? 8790), () => console.log(`VueDeck is ready at ${origin}`));
setInterval(() => look().catch((err) => console.error(`look failed ${err?.stack}`)), 60_000).unref();
setInterval(tidy, 3_600_000).unref();
process.on('SIGTERM', () => {
  server.close(() => { store.close(); process.exit(0); });
  server.closeAllConnections(); // helpers hold a waiting request open
});
