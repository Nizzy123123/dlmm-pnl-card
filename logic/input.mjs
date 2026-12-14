// What the person pasted, turned into a transaction signature. Pure; no network.

const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{80,90}$/;

/** Accept a bare signature or an explorer link to one. Returns null for anything else. */
export function parseSignature(text) {
  const bare = text.trim().replace(/^.*\/tx\//, '').replace(/[?#/].*$/, '');
  return SIGNATURE.test(bare) ? bare : null;
}
