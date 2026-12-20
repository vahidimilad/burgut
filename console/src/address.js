/** The one address VueDeck is opened at, such as https://deck.example.com. Passkeys belong to it. */
export function readAddress(text) {
  let u;
  try {
    u = new URL(text);
  } catch {
    throw new Error('DECK_ADDRESS must be an address such as https://deck.example.com');
  }
  if (u.protocol !== 'https:' && !(u.hostname === 'localhost' && u.protocol === 'http:')) throw new Error('DECK_ADDRESS must start with https:// (only http://localhost works without it)');
  if (/^[\d.]+$/.test(u.hostname) || u.hostname.startsWith('[')) throw new Error('DECK_ADDRESS must be a name, not numbers: passkeys do not work on an IP address');
  if (!/^[a-z0-9.-]+$/.test(u.hostname) || u.pathname !== '/' || u.search || u.hash || u.username) throw new Error('DECK_ADDRESS must be only an address, without a path');
  return u.origin;
}
