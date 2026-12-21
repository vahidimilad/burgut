// Run ON THE SERVER, through the "burgut" command.
//   owner you@example.com   a link that makes the first owner, or lets an owner back in who lost every passkey
//   moved you@example.com   the same after the address changed: every passkey belongs to the old address, so all are removed
//   copy, back              keep the database as it is now; put that copy back
//   backup                  writes an encrypted backup of Burgut to the output
//   restore                 reads "key, new line, backup" and puts it in place; answers with the secret that belongs to it,
//                           and keeps out who was removed after the backup was made
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync } from 'node:fs';
import { pipeline } from 'node:stream/promises';

import { keepOut, makeInvite } from '../src/access.js';
import { readAddress } from '../src/address.js';
import { createKeys } from '../src/crypto.js';
import { cleanEmail } from '../src/limits.js';
import { createSettings } from '../src/settings.js';
import { COPY, copyWithSecret, lock, openKey, takeSecret, unlock } from '../src/storage.js';
import { openStore } from '../src/store.js';

const [what, typed] = process.argv.slice(2);
const FILE = process.env.DATABASE ?? '/data/deck.db', KEPT = `${FILE}.before`;
/** The database that ran until now, if there is one that opens. */
function openLive() {
  try {
    return existsSync(FILE) ? openStore(FILE) : null;
  } catch {
    return null;
  }
}
/** Puts another database in the place of ours. Burgut must not run. */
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
    // A browser may save a second download as "name (1).bgt": then only the decryption and the database check judge it.
    await unlock(locked, plain, key.trim(), COPY.test(typed ?? '') ? typed : undefined);
    const secret = takeSecret(plain); // also checks that it is a whole Burgut
    const s = openStore(plain);
    for (const table of ['staff_sessions', 'invites', 'sign_codes', 'sign_links']) s.run(`DELETE FROM ${table}`); // what was open then does not open again
    const who = keepOut(s, openLive()), keys = createKeys(secret);
    s.close();
    place(plain);
    // The secret goes to the output for the burgut command; what people should read goes to the screen.
    const emailOf = (p) => { try { return keys.open(p.email, `staff:${p.id}`); } catch { return '(unknown)'; } };
    console.error('People who can sign in now:');
    for (const p of who.staff) console.error(`  ${(p.role === 'owner' ? 'Owner' : p.role_name ?? 'No role').padEnd(12)}  ${emailOf(p)}  ${p.keys} passkey${p.keys === 1 ? '' : 's'}`);
    if (who.removed.length) console.error(`Removed after this backup was made, and kept out: ${who.removed.map(emailOf).join(', ')}`);
    console.error('Whoever joined after this backup was made must be invited again.');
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
  // Passkeys belong to the old address; passwords keep working, but links sent by email lead there.
  if (what === 'moved') for (const table of ['passkeys', 'recovery', 'staff_sessions', 'invites', 'sign_codes', 'sign_links']) store.run(`DELETE FROM ${table}`);
  store.run('INSERT INTO log (at, what) VALUES (?, ?)', now(), what === 'moved' ? 'moved Burgut to a new address' : 'made an owner invitation');
  return makeInvite({ store, keys: createKeys(process.env.DECK_SECRET), now }, { email, role: 'owner' });
});
store.close();
console.log(`Open this in a browser within 48 hours. Show it to nobody:\n${origin}/#invite=${token}`);
