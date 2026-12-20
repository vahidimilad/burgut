/** One-time values that carry their own end time and proof, so handing them out keeps nothing in memory. */
import { random, same } from './crypto.js';

export function createNonces({ keys, now, ms }) {
  const used = new Map();
  const proof = (use, text) => keys.keyed(`nonce-${use}`, text);
  return {
    make(use) {
      const text = `${random(16)}.${now() + ms}`;
      return `${text}.${proof(use, text)}`;
    },
    /** True once for each value made here for this use, until it ends. */
    take(use, nonce) {
      const [id, until, given = ''] = String(nonce).split('.');
      if (!same(proof(use, `${id}.${until}`), given) || now() > Number(until) || used.has(id)) return false;
      for (const [n, end] of used) if (now() > end) used.delete(n);
      used.set(id, Number(until));
      return true;
    },
  };
}
