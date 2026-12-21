/**
 * Passwords, for who prefers them to a passkey. Kept only as scrypt hashes, each with its own salt. A password alone
 * never lets anyone in: a code sent by email comes after it.
 */
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

// 32 MB of memory for each hash: strong enough, and still fine on a small server. At most two at a time.
const N = 2 ** 15, R = 8, P = 3, LENGTH = 32, MAXMEM = 64 * 1024 * 1024;
export const SHORTEST = 12, LONGEST = 200;

let running = 0;
const waiting = [];
async function turn(work) {
  if (running >= 2) await new Promise((go) => waiting.push(go));
  running += 1;
  try {
    return await work();
  } finally {
    running -= 1;
    waiting.shift()?.();
  }
}
const derive = (password, salt, n = N, r = R, p = P) => turn(() => new Promise((done, fail) => {
  scrypt(password.normalize('NFKC'), salt, LENGTH, { N: n, r, p, maxmem: MAXMEM }, (err, key) => (err ? fail(err) : done(key)));
}));

/** "scrypt$15$8$3$salt$hash" */
export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await derive(password, salt);
  return ['scrypt', Math.log2(N), R, P, salt.toString('base64url'), key.toString('base64url')].join('$');
}

let dummy = null;
/** Whether the password fits the hash. Without a hash it takes as long, so the answer does not tell who has an account. */
export async function checkPassword(password, stored) {
  if (typeof password !== 'string' || !password || password.length > LONGEST) return false;
  dummy ??= await hashPassword(randomBytes(16).toString('base64url'));
  const real = typeof stored === 'string' && stored.startsWith('scrypt$');
  const [, logN, r, p, salt, key] = (real ? stored : dummy).split('$');
  const want = Buffer.from(key, 'base64url');
  const got = await derive(password, Buffer.from(salt, 'base64url'), 2 ** Number(logN), Number(r), Number(p));
  return real && got.length === want.length && timingSafeEqual(got, want);
}

// Words that most guessed passwords are made of. With only numbers or signs around them, a password is too easy.
const WORDS = new Set(`password passw0rd passwort motdepasse contrasena qwerty qwertz azerty asdf zxcv letmein welcome admin administrator
  root login master secret iloveyou love dragon monkey football baseball soccer hockey basketball sunshine princess shadow
  superman batman starwars pokemon trustno freedom whatever summer winter spring autumn hello changeme default burgut
  computer internet server google facebook microsoft apple samsung canada toronto montreal london america test guest user
  access killer ninja mustang charlie michael jennifer jordan hunter ranger buster thomas robert daniel family`.split(/\s+/).filter(Boolean));
const ROWS = ['qwertyuiopasdfghjklzxcvbnm', 'abcdefghijklmnopqrstuvwxyz', 'qwertzuiopasdfghjklyxcvbnm', 'azertyuiopqsdfghjklmwxcvbn', '1234567890', '0987654321'];
const LEET = { 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i' };

/** Why a new password is not good enough, as an error code, or null. */
export function weakness(password, email = '') {
  if (typeof password !== 'string' || password.length < SHORTEST) return 'password_short';
  if (password.length > LONGEST) return 'password_long';
  const lower = password.normalize('NFKC').toLowerCase();
  if (new Set(lower).size < 5) return 'password_common';
  // The letters, read once as typed and once with numbers as letters (p4ssw0rd).
  const cores = [lower.replace(/[^a-z]/g, ''), [...lower].map((c) => LEET[c] ?? c).join('').replace(/[^a-z]/g, '')];
  if (!cores[0]) return 'password_common'; // only numbers and signs
  const easy = (core) => !core || /^(.{1,6})\1+$/.test(core)
    || WORDS.has(core) || [...WORDS].some((w) => core === w + w || (core.length <= w.length + 3 && core.startsWith(w)))
    || (core.length >= 4 && ROWS.some((r) => r.includes(core)));
  if (/^(.{1,6})\1+$/.test(lower) || ROWS.some((r) => r.includes(lower)) || cores.some(easy)) return 'password_common';
  const whole = String(email).toLowerCase(), [name, host = ''] = whole.split('@');
  const site = host.split('.')[0] ?? '';
  if ((whole && lower.includes(whole)) || (name.length >= 4 && lower.includes(name)) || (site.length >= 4 && cores.includes(site))) return 'password_email';
  return null;
}
