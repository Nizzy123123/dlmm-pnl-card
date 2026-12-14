// Page wiring: builds a card in this browser, redraws on the tickbox, copies or saves it.
// There is no server of our own: the only requests go to the Solana RPC and Meteora, both read-only.
import { SOLANA } from './chain/solana.mjs';
import { createRpc } from './client/rpc.mjs';
import { createMeteora } from './client/meteora.mjs';
import { buildCard, CardError } from './logic/card.mjs';
import { parseSignature } from './logic/input.mjs';

const deps = { rpc: createRpc(SOLANA.RPC_URLS), meteora: createMeteora(SOLANA.METEORA_API), chain: SOLANA };
const { drawCard } = globalThis; // from card.js, loaded as a plain script before this module

const $ = (id) => document.getElementById(id);
const canvas = $('card');
const ctx = canvas.getContext('2d');
let card = null;
let animation = 0;

const options = (progress) => ({ showValues: $('values').checked, progress });
const still = () => {
  cancelAnimationFrame(animation);
  drawCard(ctx, card, options(1));
};

/** Play the replay once (10 s plus a 2 s hold). Resolves when it ends. */
function replay() {
  cancelAnimationFrame(animation);
  return new Promise((resolve) => {
    const began = performance.now();
    const frame = (time) => {
      const elapsed = time - began;
      drawCard(ctx, card, options(Math.min(1, Math.max(0, elapsed / 10_000))));
      if (elapsed < 12_000) animation = requestAnimationFrame(frame);
      else resolve();
    };
    animation = requestAnimationFrame(frame);
  });
}

/** Offer a blob as a download. */
function download(blob, extension) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${card.pair}-${card.position.slice(0, 6)}.${extension}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
}

/** Put the still card on the clipboard as a PNG. */
async function copyPng() {
  still();
  try {
    // The blob is handed over as a promise so the write starts inside the click.
    const png = new Promise((resolve) => { canvas.toBlob(resolve, 'image/png'); });
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    $('status').textContent = 'Copied.';
  } catch (error) {
    $('status').textContent = `Could not copy (${error.message}). Use Save PNG instead.`;
  }
}

/** Record one replay with the browser's own recorder: MP4 where supported, else WebM. */
async function saveVideo() {
  const type = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']
    .find((t) => globalThis.MediaRecorder?.isTypeSupported(t));
  if (!type) {
    $('status').textContent = 'This browser cannot record video.';
    return;
  }
  const extension = type.startsWith('video/mp4') ? 'mp4' : 'webm';
  const buttons = [...document.querySelectorAll('button, #values')];
  buttons.forEach((b) => { b.disabled = true; });
  $('status').textContent = `Recording ${extension.toUpperCase()}… keep this tab in front.`;
  drawCard(ctx, card, options(0));
  const chunks = [];
  const recorder = new MediaRecorder(canvas.captureStream(30), { mimeType: type, videoBitsPerSecond: 6_000_000 });
  recorder.ondataavailable = (e) => chunks.push(e.data);
  const stopped = new Promise((resolve) => { recorder.onstop = resolve; });
  recorder.start();
  await replay();
  recorder.stop();
  await stopped;
  download(new Blob(chunks, { type }), extension);
  buttons.forEach((b) => { b.disabled = false; });
  $('status').textContent = extension === 'mp4' ? 'Saved MP4.'
    : 'Saved WebM: this browser cannot record MP4, and X does not accept WebM.';
}

/** Show a finished card and its notes. */
function show(result) {
  card = result;
  canvas.hidden = false;
  $('controls').hidden = false;
  const notes = [...card.notes];
  if (card.check?.ok) {
    notes.push(`Candles checked against Meteora 5m: ${card.check.matched} of ${card.check.compared} match`
      + (card.check.full ? '.' : ' (price limits only).'));
  }
  $('notes').replaceChildren(...notes.map((n) => Object.assign(document.createElement('li'), { textContent: n })));
  $('status').textContent = '';
  still();
}

/** Build the card for what was pasted, reporting progress as it goes. */
async function load(input) {
  const signature = parseSignature(input);
  if (!signature) {
    $('status').textContent = 'That does not look like a transaction signature.';
    return;
  }
  show(await buildCard(signature, deps, (progress) => { $('status').textContent = progress; }));
}

$('form').addEventListener('submit', async (event) => {
  event.preventDefault();
  cancelAnimationFrame(animation);
  canvas.hidden = true;
  $('controls').hidden = true;
  $('notes').replaceChildren();
  $('status').textContent = 'Starting';
  $('make').disabled = true; // one card at a time
  try {
    await load($('sig').value);
  } catch (error) {
    if (!(error instanceof CardError)) console.error(error);
    $('status').textContent = error instanceof CardError ? error.message
      : `Could not make the card: ${error.message}`;
  }
  $('make').disabled = false;
});
$('values').addEventListener('change', still);
$('png').addEventListener('click', () => { still(); canvas.toBlob((blob) => download(blob, 'png')); });
$('copy').addEventListener('click', copyPng);
$('replay').addEventListener('click', () => replay());
$('video').addEventListener('click', saveVideo);
