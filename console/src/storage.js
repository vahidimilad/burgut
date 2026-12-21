/**
 * Where backups go besides the server itself: any storage that speaks S3. Its login stays here: a server gets a link
 * for each step. And the keys they are encrypted with, and the backup of Burgut itself, which goes there every day.
 * Files have the same form as those of the helper.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import { closeSync, createReadStream, createWriteStream, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:https';
import { DatabaseSync } from 'node:sqlite';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

import { no, ok } from './answers.js';
import { random } from './crypto.js';

const DAY = 86_400_000, KEEP = 14;
export const COPY = /^\d{8}T\d{6}Z-[0-9a-f]{32}\.bgt$/;
const hash = (text) => createHash('sha256').update(text).digest('hex');
const code = (v) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** A signed address for one step with one file. Whoever has it can start that step within 15 minutes, and nothing else. */
export function linkTo(a, method, name, query = {}) {
  const at = new Date().toISOString().replace(/[-:]|\.\d+/g, ''), scope = `${at.slice(0, 8)}/${a.region}/s3/aws4_request`;
  const path = `/${a.bucket}/${a.place}${name}`.split('/').map(code).join('/');
  const all = { ...query, 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': `${a.user}/${scope}`, 'X-Amz-Date': at, 'X-Amz-Expires': '900', 'X-Amz-SignedHeaders': 'host' };
  const ask = Object.keys(all).sort().map((k) => `${code(k)}=${code(String(all[k]))}`).join('&');
  const text = `AWS4-HMAC-SHA256\n${at}\n${scope}\n${hash([method, path, ask, `host:${new URL(a.url).host}`, '', 'host', 'UNSIGNED-PAYLOAD'].join('\n'))}`;
  const key = scope.split('/').reduce((k, x) => createHmac('sha256', k).update(x).digest(), `AWS4${a.secret}`);
  return `${a.url}${path}?${ask}&X-Amz-Signature=${createHmac('sha256', key).update(text).digest('hex')}`;
}

/** One request. `file` or `text` is sent, `into` gets the answer, at most `most` bytes of it. Throws with a short reason. */
export async function askStorage(a, method, name, { file, text, into, query, most = 5_000_000, ms = 60_000 } = {}) {
  const size = file ? statSync(file).size : Buffer.byteLength(text ?? '');
  return new Promise((good, bad) => {
    const r = request(linkTo(a, method, name, query), { method, timeout: 30_000, headers: { 'Content-Length': size } }, async (res) => {
      try {
        if (res.statusCode < 300 && into) {
          let n = 0;
          await pipeline(res, async function* few(source) { for await (const b of source) { if ((n += b.length) > most) throw new Error('The storage gave back something else.'); yield b; } }, createWriteStream(into));
          return end(good, {});
        }
        let said = '';
        for await (const b of res) if (said.length < 5000) said += b;
        if (res.statusCode < 300) return end(good, { said, size: Number(res.headers['content-length']) });
        const why = /<Code>(\w{1,60})<\/Code>/.exec(said)?.[1];
        end(bad, new Error(`The storage answered ${res.statusCode}${why ? ` ${why}` : ''}.`));
      } catch (err) { end(bad, err); }
    });
    const late = setTimeout(() => { const err = new Error('The storage took too long.'); end(bad, err); r.destroy(err); }, ms); // also when it goes on sending a little
    const end = (how, what) => { clearTimeout(late); how(what); };
    r.on('timeout', () => r.destroy(new Error('The storage did not answer in time.')));
    r.on('error', (err) => end(bad, err.code ? new Error(`The storage could not be reached: ${err.code}.`) : err));
    if (file) createReadStream(file).on('error', (err) => r.destroy(err)).pipe(r); else r.end(text);
  });
}

// ---- The form of a backup: gzip, then as "openssl enc -aes-256-ctr -pbkdf2 -iter 200000 -md sha256" does it ----

const opening = (key, salt) => { const k = pbkdf2Sync(key, salt, 200_000, 48, 'sha256'); return [k.subarray(0, 32), k.subarray(32)]; };
async function sealOf(file, key) {
  const h = createHmac('sha256', `burgut backup ${key}`);
  for await (const b of createReadStream(file)) h.update(b);
  return h.digest('hex').slice(0, 32);
}
/** Encrypts a file and returns the name it must have. */
export async function lock(from, to, key, at) {
  const salt = randomBytes(8), out = createWriteStream(to, { mode: 0o600 });
  out.write(Buffer.concat([Buffer.from('Salted__'), salt]));
  await pipeline(createReadStream(from), createGzip(), createCipheriv('aes-256-ctr', ...opening(key, salt)), out);
  return `${new Date(at).toISOString().replace(/[-:]|\.\d+/g, '')}-${await sealOf(to, key)}.bgt`;
}
export async function unlock(from, to, key, name) {
  if (name && (await sealOf(from, key)) !== name.slice(-36, -4)) throw new Error('This backup is damaged, or it was made with another key.');
  const head = Buffer.alloc(16), f = openSync(from, 'r');
  readSync(f, head);
  closeSync(f);
  if (head.subarray(0, 8).toString() !== 'Salted__') throw new Error('This is not a backup of Burgut.');
  await pipeline(createReadStream(from, { start: 16 }), createDecipheriv('aes-256-ctr', ...opening(key, head.subarray(8))), createGunzip(), createWriteStream(to, { mode: 0o600 }));
}

/** A backup of Burgut holds the secret its values are sealed with, so the backup key alone is enough to come back. */
export function copyWithSecret(copy, to, secret) {
  copy(to);
  const db = new DatabaseSync(to);
  db.exec('CREATE TABLE burgut_backup (secret TEXT NOT NULL) STRICT');
  db.prepare('INSERT INTO burgut_backup (secret) VALUES (?)').run(secret);
  db.close();
}
export function takeSecret(file) {
  const db = new DatabaseSync(file);
  try {
    if (db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('The database in this backup is damaged.');
    if (!db.prepare("SELECT 1 x FROM sqlite_master WHERE name = 'burgut_backup'").get()) throw new Error('This is a backup of an app, not of Burgut.');
    const { secret } = db.prepare('SELECT secret FROM burgut_backup').get();
    db.exec('PRAGMA secure_delete = ON; DROP TABLE burgut_backup; VACUUM');
    return secret;
  } finally {
    db.close();
  }
}
/** The key of all backups. Made the first time it is needed. */
export function openKey(settings) {
  const k = settings.read('backup-key');
  if (k) return k;
  const made = { key: random(), kept: false };
  settings.write('backup-key', made);
  return made;
}

const word = (v, pattern) => (typeof v === 'string' && pattern.test(v.trim()) ? v.trim() : null);
function cleanPlace(s, old) {
  let url = null;
  try {
    const u = new URL(/^https?:\/\//i.test(String(s.url).trim()) ? String(s.url).trim() : `https://${String(s.url).trim()}`);
    if (u.protocol === 'https:' && /^[a-z0-9.-]+$/.test(u.hostname) && u.pathname === '/' && !u.search && !u.username) url = u.origin;
  } catch { /* not an address */ }
  const bucket = word(s.bucket, /^[a-zA-Z0-9][a-zA-Z0-9._-]{1,62}$/), region = word(s.region, /^[a-z0-9-]{1,40}$/), user = word(s.user, /^[\x21-\x7e]{1,200}$/);
  // A secret left empty stays, but never goes to another address.
  const secret = s.secret ? word(s.secret, /^[\x21-\x7e]{1,200}$/) : old?.url === url && old.user === user ? old.secret : null;
  return { bad: !url ? 'url' : !bucket ? 'bucket' : !region ? 'region' : !user || !secret ? 'secret' : null, url, bucket, region, user, secret };
}

/** `copy(file)` writes a whole copy of the database to a file. */
export function createStorage({ settings, now, problems, note, copy, secret, work, ask = askStorage, allow = () => true, tell = async () => {}, emailOf = () => 'an owner' }) {
  const read = () => settings.read('storage');
  const place = (folder) => { const s = read(); return s && { ...s, place: `burgut/${folder}/` }; };
  const key = () => openKey(settings);
  /** The key of one app. A server gets only those of its own apps; the one they all come from never leaves Burgut. */
  const keyOf = (folder) => createHmac('sha256', key().key).update(`burgut app ${folder}`).digest('base64url');
  const kept = () => settings.read('backup-key')?.kept ?? null;

  let busy = false;
  /** Burgut itself: its database, without which nobody can sign in and no app has its settings. */
  async function self() {
    const at = now(), state = settings.read('self-backup') ?? { names: [] };
    if (!read() || busy || (state.at && at - state.at < DAY)) return;
    busy = true;
    const plain = `${work}/self.db`, file = `${work}/self.bgt`;
    try {
      copyWithSecret(copy, plain, secret);
      const name = await lock(plain, file, key().key, at), to = place('deck');
      const ms = 30 * 60_000;
      await ask(to, 'PUT', name, { file, ms });
      await ask(to, 'GET', name, { into: plain, most: statSync(file).size, ms });
      await unlock(plain, file, key().key, name);
      const names = [name, ...state.names];
      for (const old of names.splice(KEEP)) await ask(to, 'DELETE', old).catch(() => names.push(old));
      settings.write('self-backup', { at, good: at, names });
      problems.keep('burgut', 'Burgut', []);
    } catch (err) {
      console.error(`backup of Burgut: ${err.message}`);
      settings.write('self-backup', { ...state, at: at - DAY + 60 * 60_000, text: String(err.message).slice(0, 200) }); // again in an hour
      problems.keep('burgut', 'Burgut', [{ id: 'burgut backup', text: `Burgut itself could not be backed up. ${String(err.message).slice(0, 200)}`, plain: 'Burgut itself could not be backed up. Settings shows why.', after: 0 }]);
    } finally {
      for (const f of [plain, file]) rmSync(f, { force: true });
      busy = false;
    }
  }

  let sending = 0; // when a download began; one at a time, and given up after a while if it never ended
  /**
   * An owner takes a backup of Burgut home: the same file as the daily one, encrypted with the backup key. The answer is a
   * file that server.js sends and then deletes with `done`.
   */
  async function download(_, who) {
    const at = now();
    if (sending && at - sending < 10 * 60_000) return no(409, 'care_busy');
    if (!allow(`download ${who.staff}`, 6, 60 * 60_000)) return no(429, 'wait');
    sending = at;
    const plain = `${work}/download-${random(8)}.db`, file = `${work}/download-${random(8)}.bgt`;
    let given = false;
    try {
      copyWithSecret(copy, plain, secret);
      const name = await lock(plain, file, key().key, at);
      note(who.staff, 'downloaded a backup of Burgut');
      let email = 'an owner';
      try { email = emailOf(who); } catch { /* the log has who */ }
      await tell('a backup of Burgut was downloaded', `A backup of Burgut was downloaded by ${email}. It holds everything Burgut knows, encrypted with the backup key, so nobody can open it without that key.\n\nIf nobody on your team did this, check the action log in Burgut and remove whoever should not be there.`);
      given = true;
      return { status: 200, file, name, done: () => { rmSync(file, { force: true }); sending = 0; } };
    } finally {
      rmSync(plain, { force: true });
      if (!given) { rmSync(file, { force: true }); sending = 0; }
    }
  }

  const routes = {
    storage: { who: 'all', run: () => { const s = read(), me = settings.read('self-backup'); return ok({ url: s?.url ?? null, bucket: s?.bucket, region: s?.region, user: s?.user, kept: kept(), self: me?.good ?? null, text: me?.text ?? null }); } },
    /** Kept only after a file went there, came back and was deleted. */
    'storage/save': { who: 'owner', fresh: true, run: async (body, who) => {
      const { bad, ...next } = cleanPlace(body, read());
      if (bad) return no(400, `storage_${bad}`);
      const file = `${work}/test-${random(8)}`, to = { ...next, place: 'burgut/test/' }, name = `test-${random(8)}`;
      try {
        writeFileSync(file, name);
        await ask(to, 'PUT', name, { file });
        await ask(to, 'GET', name, { into: `${file}.back` });
        await ask(to, 'DELETE', name);
        if (readFileSync(`${file}.back`, 'utf8') !== name) throw new Error('The storage gave back something else.');
      } catch (err) {
        return { status: 502, body: { error: 'storage_test', text: String(err.message).slice(0, 200) } };
      } finally {
        for (const f of [file, `${file}.back`]) rmSync(f, { force: true });
      }
      const was = read();
      settings.write('storage', next);
      if (was?.url !== next.url || was?.bucket !== next.bucket) settings.write('self-backup', null); // that storage has none yet
      key();
      note(who.staff, 'changed the storage for backups');
      void self();
      return ok({ kept: kept() });
    } },
    'storage/remove': { who: 'owner', fresh: true, run: (_, who) => {
      for (const k of ['storage', 'self-backup']) settings.write(k, null);
      problems.forget('burgut');
      note(who.staff, 'removed the storage for backups');
      return ok();
    } },
    'storage/key': { who: 'owner', fresh: true, run: (_, who) => { note(who.staff, 'looked at the backup key'); return ok({ key: key().key }); } },
    'storage/download': { who: 'owner', fresh: true, run: download },
    'storage/kept': { who: 'owner', run: () => { settings.write('backup-key', { ...key(), kept: true }); return ok(); } },
  };
  return { key: () => key().key, keyOf, ask, kept, place, look: self, routes };
}
