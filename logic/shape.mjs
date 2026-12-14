// The liquidity shape of a position: how much was put in each price bin, and what each bin
// held at close. Pure functions. Invariant: a shape that does not add up to the amounts the
// chain reports is returned as null with a reason - it is never drawn.

/** Price of a bin in "token Y per token X", adjusted for both tokens' decimals. */
export const binPrice = (bin, binStep, decimalsX, decimalsY) =>
  (1 + binStep / 10_000) ** bin * 10 ** (decimalsX - decimalsY);

/** Price of a bin in raw units (Y base units per X base unit). */
const rawPrice = (bin, binStep) => (1 + binStep / 10_000) ** bin;

/**
 * Raw amounts per bin for a rebalance deposit, mirroring `toAmountIntoBins` in Meteora's SDK.
 * Amounts are floats used for drawing and for the totals check, never for transactions.
 */
export function depositBins({ activeBin, adds }, binStep) {
  const bins = new Map();
  const put = (bin, x, y) => {
    const b = bins.get(bin) ?? { bin, x: 0, y: 0 };
    b.x += x;
    b.y += y;
    bins.set(bin, b);
  };
  for (const p of adds) {
    const bidEnd = p.favorXInActiveBin ? -1 : 0;
    const onlyBid = p.maxDelta <= bidEnd;
    const onlyAsk = p.minDelta > bidEnd;
    for (let d = p.minDelta; d <= p.maxDelta; d += 1) {
      const bin = activeBin + d;
      const isBid = onlyBid || (!onlyAsk && d <= bidEnd);
      if (isBid) put(bin, 0, Number(p.y0 + p.deltaY * BigInt(-d)));
      else put(bin, Math.floor(Number(p.x0 + p.deltaX * BigInt(d)) / rawPrice(bin, binStep)), 0);
    }
  }
  return [...bins.values()].sort((a, b) => a.bin - b.bin);
}

/** Name the distribution from how the per-bin weight changes away from the active bin. */
export function strategyName(adds) {
  const kinds = new Set();
  for (const p of adds) {
    if (p.minDelta <= 0) kinds.add(p.deltaY > 0n ? 'BidAsk' : p.deltaY < 0n ? 'Curve' : 'Spot');
    if (p.maxDelta > 0) kinds.add(p.deltaX > 0n ? 'BidAsk' : p.deltaX < 0n ? 'Curve' : 'Spot');
  }
  return kinds.size === 1 ? [...kinds][0] : 'Custom';
}

/** True when computed totals match reported ones (allowing one unit of rounding per bin). */
function matches(computed, reported, bins) {
  return Math.abs(computed - reported) <= Math.max(bins, reported * 1e-6);
}

/**
 * Build the drawable shape.
 * @param deposit  result of rebalanceDeposit()
 * @param totals   raw amounts from Meteora history: { addX, addY, removeX, removeY }
 * @param closeBin active bin at close (null if unknown)
 * @returns { bins, note, closeNote }; bins is null when the shape cannot be trusted
 */
export function buildShape(deposit, totals, closeBin, binStep) {
  if (!deposit) return { bins: null, note: 'Shape unavailable: this opening method is not supported yet' };
  const raw = depositBins(deposit, binStep);
  const sum = (k) => raw.reduce((t, b) => t + b[k], 0);
  const valid = raw.every((b) => b.x >= 0 && b.y >= 0);
  if (!valid || !matches(sum('x'), totals.addX, raw.length) || !matches(sum('y'), totals.addY, raw.length)) {
    return { bins: null, note: 'Shape unavailable: it does not add up to the deposit' };
  }

  // Each bin's value in Y units, which fixes the bar length.
  const bins = raw.map((b) => ({ bin: b.bin, value: b.y + b.x * rawPrice(b.bin, binStep) }));

  // At close: bins below the active one hold Y, above hold X. The active bin holds a mix,
  // taken from what was withdrawn after removing all the other bins.
  let closeNote = null;
  if (closeBin === null) closeNote = 'Close shape unavailable';
  else {
    let below = 0;
    let above = 0;
    for (const b of bins) {
      if (b.bin < closeBin) below += b.value;
      else if (b.bin > closeBin) above += b.value / rawPrice(b.bin, binStep);
    }
    const active = bins.find((b) => b.bin === closeBin);
    const restY = totals.removeY - below;
    const restXValue = (totals.removeX - above) * rawPrice(closeBin, binStep);
    const activeValue = active?.value ?? 0;
    const tolerance = 0.01 * Math.max(activeValue, ...bins.map((b) => b.value));
    if (Math.abs(restY + restXValue - activeValue) > tolerance) {
      closeNote = 'Close shape unavailable: it does not add up to the withdrawal';
    } else if (active) {
      active.closeYShare = activeValue > 0 ? Math.min(1, Math.max(0, restY / activeValue)) : 0;
    }
  }
  return { bins: bins.filter((b) => b.value > 0), note: null, closeNote };
}
