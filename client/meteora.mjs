// Meteora public data API client (read-only, no key). Meteora is the authority for PnL,
// position history and the 5-minute candles that rebuilt candles are checked against.

/** Create a client for the API at `base`. */
export function createMeteora(base, { fetchImpl = fetch } = {}) {
  /** GET a JSON document, or throw with the HTTP status. */
  async function get(path) {
    const res = await fetchImpl(base + path, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`Meteora API HTTP ${res.status} for ${path.split('?')[0]}`);
    return res.json();
  }

  return {
    pool: (address) => get(`/pools/${address}`),

    /** Deposit, withdrawal and fee events of one position. */
    history: async (position) => (await get(`/positions/${position}/historical`)).events,

    /** Meteora's PnL record for one closed position, searching every result page. */
    async closedPosition(pool, user, position) {
      for (let page = 1; ; page += 1) {
        const body = await get(`/positions/${pool}/pnl?user=${user}&status=closed&page=${page}&page_size=100`);
        const hit = body.positions.find((p) => p.positionAddress === position);
        if (hit) return hit;
        if (!body.hasNext) return null;
      }
    },

    /** OHLCV candles between two unix times. `timeframe` is one Meteora accepts, e.g. "5m". */
    candles: async (pool, timeframe, start, end) =>
      (await get(`/pools/${pool}/ohlcv?timeframe=${timeframe}&start_time=${start}&end_time=${end}`)).data,
  };
}
