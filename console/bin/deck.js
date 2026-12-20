// Run ON THE SERVER, through the "vuedeck" command.
//   owner you@example.com   a link that makes the first owner, or lets an owner back in who lost every passkey
//   moved you@example.com   the same after the address changed: every passkey belongs to the old address, so all are removed
import { makeInvite } from '../src/access.js';
import { readAddress } from '../src/address.js';
import { createKeys } from '../src/crypto.js';
import { cleanEmail } from '../src/limits.js';
import { openStore } from '../src/store.js';

const [what, typed] = process.argv.slice(2);
const email = cleanEmail(typed);
if (!['owner', 'moved'].includes(what) || !email) {
  console.error('Use: owner <email>, or moved <email>');
  process.exit(1);
}
const origin = readAddress(process.env.DECK_ADDRESS), now = () => Date.now();
const store = openStore(process.env.DATABASE ?? '/data/deck.db');
const token = store.together(() => {
  if (what === 'moved') for (const table of ['passkeys', 'recovery', 'staff_sessions', 'invites']) store.run(`DELETE FROM ${table}`);
  store.run('INSERT INTO log (at, what) VALUES (?, ?)', now(), what === 'moved' ? 'moved VueDeck to a new address' : 'made an owner invitation');
  return makeInvite({ store, keys: createKeys(process.env.DECK_SECRET), now }, { email, role: 'owner' });
});
store.close();
console.log(`Open this in a browser within 48 hours. Show it to nobody:\n${origin}/#invite=${token}`);
