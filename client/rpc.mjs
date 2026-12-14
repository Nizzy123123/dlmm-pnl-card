// Solana JSON-RPC client: read-only, with retries, endpoint fail-over and bounded parallelism.
// Invariant: a request that cannot be answered THROWS. It is never treated as "no data",
// because a skipped transaction would silently produce wrong candles.

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Create a client over a list of endpoint URLs. `fetchImpl` is replaceable for tests. */
export function createRpc(urls, { fetchImpl = fetch, attempts = 8, backoffMs = 500 } = {}) {
  /** One JSON-RPC call. Moves to the next endpoint after each failure. */
  async function call(method, params) {
    let last = 'no attempt made';
    for (let i = 0; i < attempts; i += 1) {
      const url = urls[i % urls.length];
      try {
        const res = await fetchImpl(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
          signal: AbortSignal.timeout(30_000),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.json();
        if (body.error) throw new Error(body.error.message);
        // A null result (node has not got the record) is retried on the next endpoint.
        if (body.result === null || body.result === undefined) throw new Error('empty result');
        return body.result;
      } catch (error) {
        last = `${new URL(url).host}: ${error.message}`;
        await sleep(backoffMs * (i + 1));
      }
    }
    throw new Error(`Solana RPC ${method} failed (${last})`);
  }

  /** Fetch one transaction, or throw. */
  const getTransaction = (signature) =>
    call('getTransaction', [signature, { encoding: 'json', maxSupportedTransactionVersion: 1 }]);

  /** Fetch many transactions, `parallel` at a time, preserving order. */
  async function getTransactions(signatures, onProgress = () => {}, parallel = 4) {
    const out = new Array(signatures.length);
    let next = 0;
    let done = 0;
    const worker = async () => {
      while (next < signatures.length) {
        const i = next;
        next += 1;
        out[i] = await getTransaction(signatures[i]);
        done += 1;
        onProgress(done, signatures.length);
      }
    };
    await Promise.all(Array.from({ length: parallel }, worker));
    return out;
  }

  /**
   * List an address's signatures older than `before`, back to `sinceTime` (unix seconds).
   * Returns null when there are more than `max`, so the caller can choose another source.
   */
  async function signaturesSince(address, before, sinceTime, max) {
    const found = [];
    let cursor = before;
    for (;;) {
      const page = await call('getSignaturesForAddress', [address, { limit: 1000, before: cursor }]);
      found.push(...page.filter((s) => s.blockTime >= sinceTime));
      if (found.length > max) return null;
      if (page.length === 0 || page[page.length - 1].blockTime < sinceTime) return found;
      cursor = page[page.length - 1].signature;
    }
  }

  return { call, getTransaction, getTransactions, signaturesSince };
}
