// Decoding of Meteora DLMM instructions and events from a `getTransaction` (json encoding) result.
// Pure functions: no network, no files. Layouts follow github.com/MeteoraAg/dlmm-sdk (idls/dlmm.json).
// On-chain amounts stay BigInt. Runs in the browser and in Node: do not reintroduce Buffer or
// `node:` imports here.

// ---- base58 and anchor discriminators ----

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

// ---- bytes ----

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (text) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
/** True when `bytes` begins with the bytes written as `prefix` in hex. */
const startsWith = (bytes, prefix) => hex(bytes.subarray(0, prefix.length / 2)) === prefix;
/** Little-endian reads at an offset. A short input throws. */
const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const u8 = (b, o) => view(b).getUint8(o);
const u32 = (b, o) => view(b).getUint32(o, true);
const i32 = (b, o) => view(b).getInt32(o, true);
const u64 = (b, o) => view(b).getBigUint64(o, true);

/** Decode a base58 string to bytes. */
export function fromBase58(text) {
  let n = 0n;
  for (const c of text) {
    const v = ALPHABET.indexOf(c);
    if (v < 0) throw new Error('not base58');
    n = n * 58n + BigInt(v);
  }
  let digits = n === 0n ? '' : n.toString(16);
  if (digits.length % 2) digits = `0${digits}`;
  const zeros = text.length - text.replace(/^1+/, '').length;
  return fromHex('00'.repeat(zeros) + digits);
}

/** Encode bytes as base58. */
export function toBase58(bytes) {
  let n = BigInt(`0x${hex(bytes) || '0'}`);
  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % 58n)] + out;
    n /= 58n;
  }
  for (const b of bytes) {
    if (b !== 0) break;
    out = `1${out}`;
  }
  return out;
}

// Anchor's type tags: the first 8 bytes of sha256("<namespace>:<name>"), written out because the
// browser's hashing is asynchronous. A test recomputes every one of them.
export const TAGS = Object.freeze({
  'global:rebalance_liquidity': '5c04b0c177b95309',
  'event:Swap': '516ce3becdd00ac4',
  'event:PositionCreate': '908efc549d352579',
  'event:Rebalancing': '006d75b33d5bc7c8',
  'event:AddLiquidity': '1f5e7d5ae3343dba',
  'event:RemoveLiquidity': '74f461e8671f983a',
  'event:ClaimFee2': 'e8abf2613a4d232d',
});
/** Marks an instruction that only carries an event. */
const EVENT_CPI = 'e445a52e51cb9a1d';
const EVENTS = new Map(Object.entries(TAGS)
  .filter(([name]) => name.startsWith('event:'))
  .map(([name, value]) => [value, name.slice('event:'.length)]));

// ---- transaction walking ----

/** Every instruction (outer and inner) that the given program executed in a transaction. */
export function programInstructions(tx, programId) {
  const loaded = tx.meta.loadedAddresses ?? {};
  const keys = [...tx.transaction.message.accountKeys, ...(loaded.writable ?? []), ...(loaded.readonly ?? [])];
  const inner = (tx.meta.innerInstructions ?? []).flatMap((g) => g.instructions);
  return [...tx.transaction.message.instructions, ...inner]
    .filter((ix) => keys[ix.programIdIndex] === programId)
    .map((ix) => fromBase58(ix.data));
}

/** The program's known events in a transaction, as { name, body }. */
export function events(tx, programId) {
  return programInstructions(tx, programId)
    .filter((d) => startsWith(d, EVENT_CPI))
    .map((d) => ({ name: EVENTS.get(hex(d.subarray(8, 16))), body: d.subarray(16) }))
    .filter((e) => e.name);
}

const key = (body, offset) => toBase58(body.subarray(offset, offset + 32));

/** Position addresses a transaction touched, read from its events. */
export function positionsIn(tx, programId) {
  // Byte offset of the position address inside each event body.
  const at = { PositionCreate: 32, Rebalancing: 32, ClaimFee2: 32, AddLiquidity: 64, RemoveLiquidity: 64 };
  const found = events(tx, programId)
    .filter((e) => e.name in at)
    .map((e) => key(e.body, at[e.name]));
  return [...new Set(found)];
}

/** Swaps against one pool: the active bin before and after each, and the fee paid. */
export function swapsIn(tx, programId, pool) {
  return events(tx, programId)
    .filter((e) => e.name === 'Swap' && key(e.body, 0) === pool)
    .map((e) => ({
      startBin: i32(e.body, 64),
      endBin: i32(e.body, 68),
      // The fee is charged in the token going in: X when swapping X for Y.
      feeIsX: u8(e.body, 88) === 1,
      fee: u64(e.body, 89),
    }));
}

/** The pool's active bin when liquidity was removed, or null if the event is absent. */
export function removalActiveBin(tx, programId) {
  const e = events(tx, programId).find((x) => x.name === 'RemoveLiquidity');
  return e ? i32(e.body, 112) : null;
}

/**
 * The deposit parameters of a `rebalance_liquidity` instruction plus the active bin it ran at.
 * Returns null when the transaction did not deposit this way.
 */
export function rebalanceDeposit(tx, programId) {
  const ix = programInstructions(tx, programId).find((d) => startsWith(d, TAGS['global:rebalance_liquidity']));
  const event = events(tx, programId).find((e) => e.name === 'Rebalancing');
  if (!ix || !event) return null;
  const a = ix.subarray(8);
  // Skip active_id, slippage, two claim flags, four u64 limits, shrink mode and padding.
  let o = 4 + 2 + 2 + 32 + 32;
  const removes = u32(a, o);
  o += 4;
  if (removes !== 0) return null; // a true rebalance, not a plain deposit
  const count = u32(a, o);
  o += 4;
  const adds = [];
  for (let i = 0; i < count; i += 1) {
    const flag = u8(a, o + 40);
    // The sign of each parameter is carried in bit_flag.
    const signed = (offset, bit) => (flag & bit ? -u64(a, offset) : u64(a, offset));
    adds.push({
      minDelta: i32(a, o),
      maxDelta: i32(a, o + 4),
      x0: signed(o + 8, 1),
      y0: signed(o + 16, 2),
      deltaX: signed(o + 24, 4),
      deltaY: signed(o + 32, 8),
      favorXInActiveBin: u8(a, o + 41) === 1,
    });
    o += 4 + 4 + 32 + 2 + 16;
  }
  return { activeBin: i32(event.body, 96), adds };
}
