// Assembles everything one card needs from a transaction signature.
// The clients are passed in, so this module does no I/O of its own and can be tested offline.

import { positionsIn, rebalanceDeposit, removalActiveBin, swapsIn } from './decode.mjs';
import { binPrice, buildShape, strategyName } from './shape.mjs';
import { buildCandles, candleWidth, checkAgainstMeteora, fillGaps } from './candles.mjs';
import { positionTimeline } from './timeline.mjs';

/** An error whose message is safe and useful to show the person as is. */
export class CardError extends Error {}

/** Above this many pool transactions, Meteora's 5-minute candles are used instead. */
const MAX_TRANSACTIONS = 15_000;

/** Turn Meteora's candle rows into the card's candle shape. */
const fromMeteora = (rows) =>
  rows.map((r) => ({ t: r.timestamp, o: r.open, h: r.high, l: r.low, c: r.close, volume: r.volume }));

/**
 * Find the position a signature belongs to and load its complete life from Meteora.
 * Only one deposit and one withdrawal are supported.
 */
async function loadPosition(signature, { rpc, meteora, chain }) {
  const tx = await rpc.getTransaction(signature);
  const positions = positionsIn(tx, chain.DLMM_PROGRAM);
  if (positions.length === 0) throw new CardError('This transaction did not open or close a Meteora DLMM position.');
  if (positions.length > 1) throw new CardError('This transaction touches several positions, which is not supported yet.');
  const position = positions[0];
  const history = await meteora.history(position);
  const adds = history.filter((e) => e.eventType === 'add');
  const removes = history.filter((e) => e.eventType === 'remove');
  if (removes.length === 0) throw new CardError('This position is still open. Open positions are not supported yet.');
  if (new Set(adds.map((e) => e.signature)).size !== 1 || new Set(removes.map((e) => e.signature)).size !== 1) {
    throw new CardError('This position was topped up, partly withdrawn or rebalanced. That is not supported yet.');
  }
  return { position, adds, removes };
}

/** Gather pool swaps between two times by reading the chain. Null if there are too many. */
async function loadSwaps(pool, before, since, { rpc, chain }, progress) {
  const list = await rpc.signaturesSince(pool, before, since, MAX_TRANSACTIONS);
  if (!list) return null;
  // Failed transactions moved no price. The list is newest first, so reverse it.
  const good = list.filter((s) => s.err === null).reverse();
  const txs = await rpc.getTransactions(good.map((s) => s.signature), (n, all) => progress(`Reading trades ${n} of ${all}`));
  // Order within a slot by the block's transaction index where the node provides it.
  return good
    .map((s, i) => ({ s, tx: txs[i], order: s.transactionIndex ?? i }))
    .sort((a, b) => a.s.slot - b.s.slot || a.order - b.order)
    .flatMap(({ s, tx }) => swapsIn(tx, chain.DLMM_PROGRAM, pool).map((w) => ({ time: s.blockTime, ...w })));
}

/** Build the card model for a signature. */
export async function buildCard(signature, deps, progress = () => {}) {
  const { rpc, meteora, chain } = deps;
  progress('Finding the position');
  const { position, adds, removes } = await loadPosition(signature, deps);
  const add = adds[0];
  const remove = removes[0];
  const pool = add.poolAddress;
  const [info, record, openTx, closeTx] = await Promise.all([
    meteora.pool(pool),
    meteora.closedPosition(pool, add.userAddress, position),
    rpc.getTransaction(add.signature),
    rpc.getTransaction(remove.signature),
  ]);
  if (!record) throw new CardError("Meteora has no PnL record for this position yet. Try again shortly.");

  const { token_x: x, token_y: y } = info;
  const binStep = info.pool_config.bin_step;
  const priceOf = (bin) => binPrice(bin, binStep, x.decimals, y.decimals);
  const openTime = openTx.blockTime;
  const closeTime = closeTx.blockTime;
  const duration = closeTime - openTime;

  // ---- candles ----
  let width = candleWidth(duration);
  const notes = [];
  let candles = null;
  let check = null;
  let trades = null;
  if (width.source === 'trades') {
    // Start on a 5-minute boundary so at least the first Meteora bucket is complete.
    const since = Math.floor((openTime - width.seconds) / 300) * 300;
    const swaps = await loadSwaps(pool, remove.signature, since, deps, progress);
    if (swaps === null) notes.push('Too many trades to read, so Meteora 5m candles are shown');
    else {
      const priced = swaps.map((s) => ({ time: s.time, price: priceOf(s.endBin) }));
      trades = swaps;
      progress('Checking candles against Meteora');
      check = checkAgainstMeteora(priced, await meteora.candles(pool, '5m', since, closeTime), closeTime);
      if (check.ok) {
        const from = Math.floor((openTime - 2 * width.seconds) / width.seconds) * width.seconds;
        candles = fillGaps(buildCandles(priced.filter((p) => p.time >= from), width.seconds), width.seconds, closeTime + 1);
      } else notes.push('Rebuilt candles differ from Meteora, so Meteora 5m candles are shown');
    }
    if (!candles) width = { seconds: 300, source: 'meteora', timeframe: '5m' };
  }
  if (!candles) {
    candles = fromMeteora(await meteora.candles(pool, width.timeframe, openTime - width.seconds, closeTime));
  }
  if (candles.length === 0) throw new CardError('No price data was found for this position.');

  // ---- shape ----
  const raw = (rows, field, decimals) =>
    Math.round(rows.reduce((t, e) => t + Number(e[field]), 0) * 10 ** decimals);
  const totals = {
    addX: raw(adds, 'amountX', x.decimals),
    addY: raw(adds, 'amountY', y.decimals),
    removeX: raw(removes, 'amountX', x.decimals),
    removeY: raw(removes, 'amountY', y.decimals),
  };
  const deposit = rebalanceDeposit(openTx, chain.DLMM_PROGRAM);
  const closeBin = removalActiveBin(closeTx, chain.DLMM_PROGRAM);
  const shape = buildShape(deposit, totals, closeBin, binStep);
  const openBin = deposit?.activeBin ?? null;
  for (const note of [shape.note, shape.closeNote]) if (note) notes.push(note);

  // ---- PnL at each candle ----
  // Fees are spread over the position's life by the swap fees paid while the price was in range
  // (from Meteora candle volume when trades were not read). Only the total is Meteora's.
  const fromTrades = width.source === 'trades' && trades;
  const lower = record.lowerBinId;
  const upper = record.upperBinId;
  const feeWeights = fromTrades
    ? trades
      .filter((s) => s.time >= openTime && Math.max(s.startBin, s.endBin) >= lower && Math.min(s.startBin, s.endBin) <= upper)
      .map((s) => ({ time: s.time, weight: Number(s.fee) * (s.feeIsX ? (1 + binStep / 10_000) ** s.endBin : 1) }))
    : candles
      .filter((c) => c.h >= priceOf(lower) && c.l <= priceOf(upper))
      .map((c) => ({ time: c.t + width.seconds, weight: c.volume ?? 0 }));
  const usd = (rows) => rows.reduce((t, e) => t + Number(e.totalUsd), 0);
  candles = positionTimeline({
    candles,
    width: width.seconds,
    // Values are in raw token Y units, the same as the shape.
    bins: shape.bins?.map((b) => ({ price: priceOf(b.bin), value: b.value / 10 ** y.decimals })) ?? null,
    openTime,
    closeTime,
    entryPrice: openBin !== null ? priceOf(openBin) : candles[0].o,
    depositUsd: usd(adds),
    withdrawUsd: usd(removes),
    withdrawValue: totals.removeY / 10 ** y.decimals
      + (totals.removeX / 10 ** x.decimals) * (closeBin !== null ? priceOf(closeBin) : candles[candles.length - 1].c),
    feeWeights,
    feesUsd: Number(record.allTimeFees.total.usd),
    final: { pnlPct: Number(record.pnlPctChange), pnlUsd: Number(record.pnlUsd) },
  });

  // ---- display orientation: the stablecoin always goes second ----
  const stable = (t) => chain.STABLE_MINTS.includes(t.address);
  const inverted = stable(x) && !stable(y);
  const show = (p) => (inverted ? 1 / p : p);
  const flip = (c) => (inverted ? { ...c, o: 1 / c.o, h: 1 / c.l, l: 1 / c.h, c: 1 / c.c } : c);
  const [base, quote] = inverted ? [y, x] : [x, y];

  // The open and close price: the pool's active bin, or the nearest candle when unknown.
  const entry = openBin !== null ? priceOf(openBin) : candles[0].o;
  const exit = closeBin !== null ? priceOf(closeBin) : candles[candles.length - 1].c;

  return {
    version: 2,
    position,
    pair: `${base.symbol}-${quote.symbol}`,
    baseSymbol: base.symbol,
    quoteSymbol: quote.symbol,
    strategy: deposit ? strategyName(deposit.adds) : null,
    binCount: record.upperBinId - record.lowerBinId + 1,
    openTime,
    closeTime,
    candleSeconds: width.seconds,
    candles: candles.map(flip),
    entryPrice: show(entry),
    exitPrice: show(exit),
    rangePrices: [show(priceOf(record.lowerBinId)), show(priceOf(record.upperBinId))],
    pnlPct: Number(record.pnlPctChange),
    pnlUsd: Number(record.pnlUsd),
    feesUsd: Number(record.allTimeFees.total.usd),
    binStep,
    // closeMix is the share of the active bin held as the quote (second) token at close.
    bins: shape.bins?.map((b) => ({
      price: show(priceOf(b.bin)),
      value: b.value,
      closeMix: b.closeYShare === undefined ? null : (inverted ? 1 - b.closeYShare : b.closeYShare),
    })) ?? null,
    check,
    notes,
  };
}
