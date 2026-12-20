/**
 * Every secret comes from one master secret (DECK_SECRET, kept outside the database). Emails and settings
 * are encrypted with it, and emails are found again by a keyed hash.
 */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export const random = (bytes = 32) => randomBytes(bytes).toString('base64url');
/** Only for long random values; anything a person types goes through `keyed`. */
export const hash = (text) => createHash('sha256').update(text).digest('base64url');
export const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export function createKeys(secret) {
  const master = Buffer.from(secret ?? '', 'base64');
  if (master.length !== 32) throw new Error('DECK_SECRET must be 32 bytes in base64. The installer makes one.');
  const derive = (use) => Buffer.from(hkdfSync('sha256', master, 'vuedeck', use, 32));
  const sealing = derive('seal');
  const hashing = derive('hash');

  return {
    /** `use` ties a value to its place, so a sealed email cannot be moved to another row or column. */
    seal(text, use) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', sealing, iv).setAAD(Buffer.from(use));
      const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    open(bytes, use) {
      const b = Buffer.from(bytes);
      const d = createDecipheriv('aes-256-gcm', sealing, b.subarray(0, 12), { authTagLength: 16 }).setAAD(Buffer.from(use)).setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
    },
    keyed: (use, text) => createHmac('sha256', hashing).update(`${use}\0${text}`).digest('base64url'),
  };
}
