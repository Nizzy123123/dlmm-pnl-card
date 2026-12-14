// PnL of the position at each candle, for the replay. Pure functions.
// Only the start and the end are Meteora's figures; everything between is an estimate:
//  - holdings follow from the bins and the price (a bin below the price holds Y, above holds X);
//  - the USD price of token Y moves evenly from its value at open to its value at close;
//  - fees arrive in proportion to the given weights.

/** Value of the position in token Y at `price`. `bins` hold their value at their own price. */
export const valueAt = (bins, price) =>
  bins.reduce((total, b) => total + (b.price <= price ? b.value : (b.value * price) / b.price), 0);

/**
 * Return the candles with pnlPct, pnlUsd and feesUsd added (the values at each candle's end).
 * Without bins the candles are returned unchanged: there is nothing honest to show.
 */
export function positionTimeline({
  candles, width, bins, openTime, closeTime, entryPrice, depositUsd, withdrawUsd, withdrawValue,
  feeWeights, feesUsd, final,
}) {
  if (!bins || !(depositUsd > 0)) return candles;
  const usdAtOpen = depositUsd / valueAt(bins, entryPrice);
  const usdAtClose = withdrawUsd / withdrawValue;
  const allWeight = feeWeights.reduce((t, f) => t + f.weight, 0);

  return candles.map((c, i) => {
    const time = Math.min(c.t + width, closeTime);
    // The last candle carries Meteora's own result.
    if (i === candles.length - 1) return { ...c, pnlPct: final.pnlPct, pnlUsd: final.pnlUsd, feesUsd };
    if (time <= openTime) return { ...c, pnlPct: 0, pnlUsd: 0, feesUsd: 0 };
    const elapsed = Math.min(1, (time - openTime) / (closeTime - openTime || 1));
    const usdPrice = usdAtOpen + (usdAtClose - usdAtOpen) * elapsed;
    const earned = feeWeights.filter((f) => f.time <= c.t + width).reduce((t, f) => t + f.weight, 0);
    const fees = feesUsd * (allWeight > 0 ? earned / allWeight : elapsed);
    const pnlUsd = valueAt(bins, c.c) * usdPrice + fees - depositUsd;
    return { ...c, pnlPct: (pnlUsd / depositUsd) * 100, pnlUsd, feesUsd: fees };
  });
}
