// Run ON THE SERVER, through the "vuedeck" command.
//   owner you@example.com   a link that makes the first owner, or lets an owner back in who lost every passkey
//   moved you@example.com   the same after the address changed: every passkey belongs to the old address, so all are removed
//   copy, back              keep the database as it is now; put that copy back
//   backup                  writes an encrypted backup of VueDeck to the output
//   restore                 reads "key, new line, backup" and puts it in place; answers with the secret that belongs to it
import { createReadStream, createWriteStream, renameSync, rmSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';

import { makeInvite } from '../src/access.js';
import { readAddress } from '../src/address.js';
import { createKeys } from '../src/crypto.js';
import { cleanEmail } from '../src/limits.js';
import { createSettings } from '../src/settings.js';
import { copyWithSecret, lock, openKey, takeSecret, unlock } from '../src/storage.js';
import { openStore } from '../src/store.js';

const [what, typed] = process.argv.slice(2);
const FILE = process.env.DATABASE ?? '/data/deck.db', KEPT = `${FILE}.before`;
/** Puts another database in the place of ours. VueDeck must not run. */
function place(from) {
  for (const x of ['', '-wal', '-shm']) rmSync(FILE + x, { force: true });
  renameSync(from, FILE);
}
if (what === 'copy') {
  const s = openStore(FILE);
  s.copy(KEPT);
  s.close();
  process.exit(0);
}
if (what === 'back') {
  place(KEPT);
  process.exit(0);
}
if (what === 'backup') {
  const s = openStore(FILE), keys = createKeys(process.env.DECK_SECRET), plain = `${FILE}.plain`, locked = `${FILE}.locked`;
  try {
    const { key } = openKey(createSettings({ store: s, keys }));
    copyWithSecret(s.copy, plain, process.env.DECK_SECRET);
    const name = await lock(plain, locked, key, Date.now());
    console.error(name);
    await pipeline(createReadStream(locked), process.stdout, { end: false });
  } finally {
    for (const f of [plain, locked]) rmSync(f, { force: true });
    s.close();
  }
  process.exit(0);
}
if (what === 'restore') {
  const plain = `${FILE}.plain`, locked = `${FILE}.locked`;
  try {
    let key = '', found = false;
    const out = createWriteStream(locked, { mode: 0o600 });
    for await (const b of process.stdin) {
      const at = found ? -1 : b.indexOf(10);
      if (!found) key += b.subarray(0, at < 0 ? b.length : at).toString();
      if (found) out.write(b); else if (at >= 0) { found = true; out.write(b.subarray(at + 1)); }
    }
    await new Promise((r) => out.end(r));
    await unlock(locked, plain, key.trim(), typed);
    const secret = takeSecret(plain); // also checks that it is a whole VueDeck
    const s = openStore(plain);
    for (const table of ['staff_sessions', 'invites']) s.run(`DELETE FROM ${table}`); // what was open then does not open again
    s.close();
    place(plain);
    console.log(secret);
  } catch (err) {
    console.error(`This did not work: ${/gzip|header|not a database|unexpected end|incorrect/i.test(err.message) ? 'the key is wrong, or the file is damaged.' : err.message}`);
    process.exitCode = 1;
  } finally {
    for (const f of [plain, locked]) rmSync(f, { force: true });
  }
  process.exit();
}
const email = cleanEmail(typed);
if (!['owner', 'moved'].includes(what) || !email) {
  console.error('Use: owner <email>, or moved <email>');
  process.exit(1);
}
const origin = readAddress(process.env.DECK_ADDRESS), now = () => Date.now();
const store = openStore(FILE);
const token = store.together(() => {
  if (what === 'moved') for (const table of ['passkeys', 'recovery', 'staff_sessions', 'invites']) store.run(`DELETE FROM ${table}`);
  store.run('INSERT INTO log (at, what) VALUES (?, ?)', now(), what === 'moved' ? 'moved VueDeck to a new address' : 'made an owner invitation');
  return makeInvite({ store, keys: createKeys(process.env.DECK_SECRET), now }, { email, role: 'owner' });
});
store.close();
console.log(`Open this in a browser within 48 hours. Show it to nobody:\n${origin}/#invite=${token}`);
