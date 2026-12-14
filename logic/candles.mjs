// Candle building and the check against Meteora. Pure functions.
// Meteora's convention, confirmed against its API: every candle price is a pool price
// AFTER a swap (so a candle's open is the price after its first swap).

/**
 * @param swaps  chronological [{ time, price }] where price is after the swap
 * @param width  candle width in seconds
 */
export function buildCandles(swaps, width) {
  const out = [];
  for (const { time, price } of swaps) {
    const t = Math.floor(time / width) * width;
    const last = out[out.length - 1];
    if (!last || last.t !== t) out.push({ t, o: price, h: price, l: price, c: price });
    else {
      last.h = Math.max(last.h, price);
      last.l = Math.min(last.l, price);
      last.c = price;
    }
  }
  return out;
}

/** Candle width for a position lasting `seconds`. Above two hours Meteora's own candles are used. */
export function candleWidth(seconds) {
  if (seconds <= 900) return { seconds: 5, source: 'trades' };
  if (seconds <= 1800) return { seconds: 15, source: 'trades' };
  if (seconds <= 7200) return { seconds: 60, source: 'trades' };
  const widths = [[300, '5m'], [1800, '30m'], [3600, '1h'], [7200, '2h'], [14400, '4h'], [43200, '12h'], [86400, '24h']];
  const [w, name] = widths.find(([w_]) => seconds / w_ <= 120) ?? widths[widths.length - 1];
  return { seconds: w, source: 'meteora', timeframe: name };
}

/**
 * Give every time slot a candle. A slot without swaps is flat at the previous close, which is
 * what the pool price did: it only moves when someone swaps.
 */
export function fillGaps(candles, width, until) {
  const out = [];
  for (let i = 0; i < candles.length; i += 1) {
    const c = candles[i];
    out.push(c);
    const next = i + 1 < candles.length ? candles[i + 1].t : until;
    for (let t = c.t + width; t < next; t += width) out.push({ t, o: c.c, h: c.c, l: c.c, c: c.c });
  }
  return out;
}

const close = (a, b) => Math.abs(a - b) <= Math.abs(b) * 1e-6;

/**
 * Compare rebuilt 5-minute candles with Meteora's. Only buckets that ended before `until`
 * are compared in full; when there is none, the rebuilt prices must lie within Meteora's.
 */
export function checkAgainstMeteora(swaps, reference, until) {
  const mine = buildCandles(swaps, 300);
  const byTime = new Map(reference.map((r) => [r.timestamp, r]));
  const full = mine.filter((c) => c.t + 300 <= until);
  const pool = full.length ? full : mine;
  let matched = 0;
  for (const c of pool) {
    const r = byTime.get(c.t);
    if (!r) continue;
    const ok = full.length
      ? close(c.o, r.open) && close(c.h, r.high) && close(c.l, r.low) && close(c.c, r.close)
      : close(c.o, r.open) && c.h <= r.high * (1 + 1e-6) && c.l >= r.low * (1 - 1e-6);
    if (ok) matched += 1;
  }
  return { compared: pool.length, matched, full: full.length > 0, ok: pool.length > 0 && matched === pool.length };
}
