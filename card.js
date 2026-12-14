// Draws one card on a canvas. A pure view: it takes the card model and draws it.
// Classic script (no build step): exposes `drawCard`, used by app.js.
// Colours: the first token of the pair (base) is blue, the second (quote) is gold.
'use strict';

const CARD = { width: 440, height: 440, scale: 2.5 };
const COLORS = {
  // Card background (navy to gold) and the text on it.
  from: '#000B33', mid: '#0A1C52', to: '#8F6A0C', text: '#FFFFFF',
  // Chart panel: light, with dark ink.
  panel: '#FBFBF9', ink: '#211D33', muted: '#6B6880', grid: '#DEDDE6', range: '#8C89A6',
  quote: '#D9A406', base: '#0B1F5C', up: '#1FBF63', down: '#EF4444',
};

/** "7m 22s", "3h 05m", "2d 4h". */
function duration(seconds) {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m ${String(seconds % 60).padStart(2, '0')}s`;
}

/** Signed percentage, e.g. "+13.71%". */
function percent(value, digits) {
  const text = value.toFixed(digits);
  return `${Number(text) > 0 ? '+' : ''}${text}%`;
}

/** A price with four significant figures, without exponent notation where it is readable. */
function price(value) {
  if (value >= 1) return value.toFixed(value >= 100 ? 2 : 4);
  const zeros = Math.floor(-Math.log10(value));
  if (zeros < 4) return value.toFixed(zeros + 4);
  // Very small numbers: 0.0{5}1914 means five zeros after the point.
  return `0.0{${zeros}}${Math.round(value * 10 ** (zeros + 4))}`;
}

const money = (v) => `${v < 0 ? '-' : '+'}$${Math.abs(v).toFixed(2)}`;

/**
 * @param ctx      a 2d canvas context
 * @param card     the card model from the server
 * @param options  { showValues, progress } - progress 0..1 while replaying, 1 for the still
 */
// For drawing only: open each candle at the previous close, so the graph has no holes.
// The card's own data keeps Meteora's convention (open = price after the first swap).
function connectCandles(candles) {
  return candles.map((c, i) => {
    const o = i ? candles[i - 1].c : c.o;
    return { ...c, o, h: Math.max(c.h, o), l: Math.min(c.l, o) };
  });
}

function drawCard(ctx, card, { showValues = false, progress = 1 } = {}) {
  const W = CARD.width;
  const H = CARD.height;
  const done = progress >= 1;
  // Where the replay is: candle `index`, `part` of the way through it.
  const count = card.candles.length;
  const at = Math.min(count - 1e-9, Math.max(0, progress) * count);
  const index = done ? count - 1 : Math.floor(at);
  const part = done ? 1 : at - index;
  const current = card.candles[index];
  const before = card.candles[index - 1] ?? current;
  const lerp = (a, b) => a + (b - a) * part;
  // Price and PnL glide from the previous candle's close to this one's, so they move together.
  const priceNow = lerp(index ? before.c : current.o, current.c);
  const known = current.pnlPct !== undefined;
  const pnlPct = done ? card.pnlPct : known ? lerp(index ? before.pnlPct : 0, current.pnlPct) : null;
  const pnlUsd = done ? card.pnlUsd : known ? lerp(index ? before.pnlUsd : 0, current.pnlUsd) : null;
  const fees = done ? card.feesUsd : known ? lerp(index ? before.feesUsd : 0, current.feesUsd) : null;
  ctx.setTransform(CARD.scale, 0, 0, CARD.scale, 0, 0);

  // ---- background ----
  const bg = ctx.createLinearGradient(0, 0, W * 0.45, H);
  bg.addColorStop(0, COLORS.from);
  bg.addColorStop(0.5, COLORS.mid);
  bg.addColorStop(1, COLORS.to);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const text = (value, x, y, size = 11, align = 'left', weight = 400, color = COLORS.text) => {
    ctx.font = `${weight} ${size}px system-ui, sans-serif`;
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(value, x, y);
  };
  const line = (x1, y1, x2, y2, color, alpha = 1, dash = []) => {
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.setLineDash(dash);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  };
  const rect = (x, y, w, h, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
  };

  // ---- header ----
  text(card.pair, 14, 28, 18, 'left', 600);
  const kind = card.strategy ? `${card.strategy}, ` : '';
  text(`${kind}${card.binCount} bins · ${duration(card.closeTime - card.openTime)}`, 14, 46, 12);
  text(pnlPct === null ? '···' : percent(pnlPct, 2), W - 14, 32, 26, 'right', 600);
  if (pnlUsd !== null && showValues) text(`${money(pnlUsd)} · fees $${fees.toFixed(2)}`, W - 14, 50, 12, 'right');

  // ---- chart panel ----
  const panel = { x: 8, y: 62, w: W - 16, h: 332 };
  ctx.fillStyle = COLORS.panel;
  ctx.beginPath();
  ctx.roundRect(panel.x, panel.y, panel.w, panel.h, 10);
  ctx.fill();

  // Candle-size chip and the replay clock.
  line(20, 76, 20, 86, COLORS.up);
  rect(18.5, 78, 3, 6, COLORS.up);
  line(26, 74, 26, 84, COLORS.down);
  rect(24.5, 76, 3, 6, COLORS.down);
  const size = card.candleSeconds < 60 ? `${card.candleSeconds}s`
    : card.candleSeconds < 3600 ? `${card.candleSeconds / 60}m` : `${card.candleSeconds / 3600}h`;
  text(`${size} candles`, 33, 84, 11, 'left', 600, COLORS.ink);

  // ---- price scale (logarithmic, fixed to the position's range so the bins stay whole) ----
  const prices = [...card.rangePrices, card.entryPrice, card.exitPrice,
    ...card.candles.flatMap((c) => [c.h, c.l]), ...(card.bins ?? []).map((b) => b.price)];
  const lo = Math.log(Math.min(...prices)) - 0.012;
  const hi = Math.log(Math.max(...prices)) + 0.012;
  const top = 98;
  const bottom = 366;
  const Y = (p) => bottom - ((Math.log(p) - lo) / (hi - lo || 1)) * (bottom - top);

  // ---- layout: candles | bin shape | price labels ----
  const hasShape = Boolean(card.bins);
  const left = 18;
  const right = hasShape ? 296 : 362;
  const edge = 366; // where gridlines end and labels begin
  const start = card.candles[0].t;
  const elapsed = done ? count : index + part;
  // Candles start wide on the left and the view zooms out as more arrive.
  const visible = Math.max(14, elapsed + 2);
  const slot = (right - left) / visible;
  const body = Math.max(1.2, Math.min(11, slot * 0.7));
  const X = (t) => left + Math.max(0, (t - start) / card.candleSeconds) * slot;
  const now = start + elapsed * card.candleSeconds;
  const clockText = `${new Date(Math.min(now, card.closeTime) * 1000).toISOString().slice(11, 19)} UTC`;
  text(clockText, W - 20, 84, 11, 'right', 600, COLORS.muted);

  // ---- gridlines and price labels ----
  const label = (p) => (showValues ? price(p) : percent((p / card.entryPrice - 1) * 100, 1));
  const taken = [];
  // Skip a label that would sit on top of one already drawn.
  const axis = (p, color) => {
    const y = Y(p) + 3.5;
    if (y < top || y > bottom + 6 || taken.some((other) => Math.abs(other - y) < 12)) return;
    taken.push(y);
    text(label(p), W - 14, y, 10, 'right', 600, color);
  };
  for (const p of card.rangePrices) line(left, Y(p), edge, Y(p), COLORS.range, 1, [4, 3]);
  axis(card.entryPrice, COLORS.ink);
  card.rangePrices.forEach((p) => axis(p, COLORS.ink));
  // Round percentages from entry, about five of them.
  const span = (Math.exp(hi - lo) - 1) * 100;
  const gap = [1, 2, 5, 10, 20, 25, 50, 100, 250, 500].find((g) => span / g <= 6) ?? 1000;
  for (let k = -20; k <= 40; k += 1) {
    const p = card.entryPrice * (1 + (k * gap) / 100);
    if (p <= 0 || Math.log(p) < lo || Math.log(p) > hi) continue;
    line(left, Y(p), edge, Y(p), COLORS.grid, 1, [2, 3]);
    axis(p, COLORS.muted);
  }

  // ---- time labels along the bottom ----
  const shownSeconds = visible * card.candleSeconds;
  const every = [15, 30, 60, 120, 300, 600, 1800, 3600, 7200, 14400, 43200, 86400]
    .find((v) => shownSeconds / v <= 4) ?? 172800;
  for (let t = Math.ceil(start / every) * every; X(t) <= right - 14; t += every) {
    const stamp = new Date(t * 1000).toISOString();
    if (X(t) >= left + 14) {
      text(every < 60 ? stamp.slice(11, 19) : every < 86400 ? stamp.slice(11, 16) : stamp.slice(5, 10),
        X(t), 384, 10, 'center', 600, COLORS.muted);
    }
  }

  // ---- candles (the one in progress grows from its open) ----
  connectCandles(card.candles).slice(0, index + 1).forEach((c, i) => {
    const grow = i === index ? part : 1;
    const to = (v) => c.o + (v - c.o) * grow;
    const color = c.c >= c.o ? COLORS.up : COLORS.down;
    const x = X(c.t + card.candleSeconds / 2);
    // No movement: one unbroken stroke across the whole slot.
    if (c.h === c.l) {
      rect(x - slot / 2, Y(c.c) - 1, slot + 0.3, 2, color);
      return;
    }
    line(x, Y(to(c.h)), x, Y(to(c.l)), color);
    const y = Y(Math.max(c.o, to(c.c)));
    rect(x - body / 2, y, body, Math.max(1.2, Y(Math.min(c.o, to(c.c))) - y), color);
  });

  // ---- current price: dashed line and dot ----
  const tip = X(current.t + card.candleSeconds / 2) + body / 2 + 5;
  line(tip, Y(priceNow), edge, Y(priceNow), COLORS.muted, 0.7, [3, 3]);
  const dot = (x, y, radius, filled) => {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = filled ? COLORS.base : COLORS.panel;
    ctx.fill();
    ctx.strokeStyle = COLORS.base;
    ctx.lineWidth = 1.5;
    ctx.stroke();
  };
  if (!done) dot(tip, Y(priceNow), 3, true); // the exit marker takes its place

  // ---- entry and exit markers ----
  // A marker's label, on a patch of panel colour so lines do not run through it.
  const tag = (value, x, y) => {
    rect(x - 15, y - 9, 30, 12, COLORS.panel);
    text(value, x, y, 10, 'center', 600, COLORS.ink);
  };
  if (now >= card.openTime) {
    const x = X(card.openTime);
    const y = Y(card.entryPrice);
    // Put the label on the side the price did not go first.
    const moved = card.candles.find((c) => c.c !== card.entryPrice);
    dot(x, y, 4, false);
    tag('entry', Math.max(x, left + 9), moved && moved.c < card.entryPrice ? y - 9 : y + 17);
  }
  if (done) {
    const x = X(card.closeTime);
    dot(x, Y(card.exitPrice), 4, false);
    tag('exit', x - 14, Y(card.exitPrice) - 9);
  }

  // ---- bin shape: one bar per bin, filled with what the bin holds right now ----
  if (hasShape) {
    const longest = Math.max(...card.bins.map((b) => b.value));
    const spacing = card.binCount > 1
      ? Math.abs(Y(card.rangePrices[1]) - Y(card.rangePrices[0])) / (card.binCount - 1) : 8;
    const thick = Math.max(0.8, spacing * 0.82);
    const binLog = Math.log(1 + card.binStep / 10_000);
    for (const bin of card.bins) {
      // Below the price a bin holds the quote token, above it the base token.
      let quoteShare = Math.min(1, Math.max(0, 0.5 + (Math.log(priceNow) - Math.log(bin.price)) / binLog));
      // In the last candle the active bin settles on what was actually withdrawn.
      if (bin.closeMix !== null && index === count - 1) quoteShare += (bin.closeMix - quoteShare) * part;
      const w = (bin.value / longest) * 58;
      const x = 362 - w;
      const y = Y(bin.price) - thick / 2;
      rect(x, y, w * quoteShare, thick, COLORS.quote);
      rect(x + w * quoteShare, y, w * (1 - quoteShare), thick, COLORS.base);
    }
    text('Bins', 362, 100, 10, 'right', 600, COLORS.muted);
  }

  // ---- footer ----
  if (hasShape) {
    // White edge keeps the navy swatch visible on the navy background.
    rect(13, 399, 10, 10, COLORS.text);
    rect(14, 400, 8, 8, COLORS.quote);
    text(card.quoteSymbol, 28, 408);
    rect(79, 399, 10, 10, COLORS.text);
    rect(80, 400, 8, 8, COLORS.base);
    text(card.baseSymbol, 94, 408);
  }
  text(showValues ? `${card.quoteSymbol} per ${card.baseSymbol}` : '% from entry price', W - 14, 408, 11, 'right');
  line(14, 417, W - 14, 417, COLORS.text, 0.4);
  text('Powered by Meteora', 14, 431);
  text('Not affiliated with Meteora', W - 14, 431, 11, 'right');
}

globalThis.drawCard = drawCard;
