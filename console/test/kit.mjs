/** Shared by the tests: a whole Burgut without a network, with browsers, passkeys and servers in software. */
import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';

import { makeInvite } from '../src/access.js';
import { createApp } from '../src/app.js';
import { createKeys } from '../src/crypto.js';
import { openStore } from '../src/store.js';

export const ORIGIN = 'https://deck.test.example', MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const sha = (b) => createHash('sha256').update(b).digest();

/** Makes the same bytes a phone or security key does. */
export function createPasskey({ origin = ORIGIN, verified = true } = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const id = randomBytes(16);
  const jwk = publicKey.export({ format: 'jwk' });
  const client = (type, challenge) => Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  const data = (more, flags) => Buffer.concat([sha(new URL(origin).hostname), Buffer.from([flags | 1 | (verified ? 4 : 0)]), Buffer.alloc(4), more]);
  const text = (s) => Buffer.concat([Buffer.from([0x60 + s.length]), Buffer.from(s)]);
  return {
    id: id.toString('base64url'),
    make({ challenge }) {
      const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), Buffer.from(jwk.x, 'base64url'), Buffer.from('225820', 'hex'), Buffer.from(jwk.y, 'base64url')]);
      const auth = data(Buffer.concat([Buffer.alloc(16), Buffer.from([0, 16]), id, cose]), 0x40);
      const attestation = Buffer.concat([Buffer.from([0xa3]), text('fmt'), text('none'), text('attStmt'), Buffer.from([0xa0]), text('authData'), Buffer.from([0x58, auth.length]), auth]);
      return { id: this.id, rawId: this.id, type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: client('webauthn.create', challenge).toString('base64url'), attestationObject: attestation.toString('base64url'), transports: ['internal'] } };
    },
    use({ challenge }) {
      const auth = data(Buffer.alloc(0), 0), json = client('webauthn.get', challenge);
      return { id: this.id, rawId: this.id, type: 'public-key', clientExtensionResults: {}, response: { clientDataJSON: json.toString('base64url'), authenticatorData: auth.toString('base64url'), signature: createSign('SHA256').update(Buffer.concat([auth, sha(json)])).sign(privateKey).toString('base64url') } };
    },
  };
}

export async function make({ resolve, askStorage } = {}) {
  const clock = { t: Date.parse('2026-12-21T15:00:00Z') };
  const now = () => clock.t;
  const secret = randomBytes(32).toString('base64'), keys = createKeys(secret);
  const store = openStore(':memory:');
  const mail = [], web = { status: 200, fails: null };
  const makeTransport = (how) => ({
    sendMail: async (m) => {
      if (how.host === 'broken.example') throw Object.assign(new Error('no'), { code: 'EAUTH' });
      mail.push(m);
    },
  });
  const fetchImpl = async (url, how) => {
    web.asked = { url, how };
    if (web.fails) throw Object.assign(new TypeError('fetch failed'), { cause: { code: web.fails } });
    return { status: web.status, body: null };
  };
  const names = new Map(); // host → addresses; any other host is somewhere on the internet
  const lookup = async (host) => (names.get(host) ?? ['93.184.215.14']).map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
  const app = createApp({ store, keys, origin: ORIGIN, now, makeTransport, fetchImpl, resolve, lookup, askStorage, secret });
  /** A browser with its own cookie. */
  const browser = (ip = '2.2.2.2') => {
    let cookies = '';
    return async (path, body = {}, from = ORIGIN) => {
      const r = await app.handle({ method: 'POST', path: `/api/${path}`, body, ip, from, cookies });
      if (r.cookie) cookies = r.cookie.split(';')[0];
      return r;
    };
  };
  const join = async (email, role) => {
    const passkey = createPasskey(), ask = browser();
    const token = makeInvite({ store, keys, now }, { email, role });
    const { body } = await ask('invite/start', { token });
    const done = await ask('invite', { token, response: passkey.make(body.options), label: 'Laptop' });
    assert.equal(done.status, 200);
    return { ask, passkey, codes: done.body.codes, token };
  };
  /** A server with the helper on it. */
  const server = async (ask, name = 'Web', allow = []) => {
    const { body } = await ask('servers/add', { name });
    const code = body.command.split(' ').at(-1);
    const joined = await app.handle({ method: 'POST', path: '/helper/join', body: { code }, ip: '9.9.9.9' });
    assert.equal(joined.status, 200);
    const call = (what, more = {}, key = joined.body.key) => app.handle({ method: 'POST', path: `/helper/${what}`, body: more, ip: '9.9.9.9', auth: `Bearer ${key}` });
    const report = (more = {}) => call('report', { helper: '0', allow, cores: 2, busy: 0.2, memory: { used: 1, total: 4 }, disk: { used: 2, total: 10 }, came: 10, went: 20, docker: 'yes', services: [], ...more });
    return { id: body.id, code, call, report };
  };
  return { clock, store, keys, secret, app, mail, web, names, browser, join, server };
}
export const service = (name, more = {}) => ({ name, image: 'x', state: 'running', health: '', since: 1, keep: true, busy: 0, memory: 5, limit: 0, ...more });
