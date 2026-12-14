// Chain definition: every Solana/Meteora constant lives here and nowhere else.
// To point at another RPC, change RPC_URLS. They are tried in order when one refuses or fails.

export const SOLANA = Object.freeze({
  // Free endpoints that need no key and accept requests from web pages. api.mainnet-beta.solana.com
  // was removed: it answers browsers with HTTP 403 (checked 2026-12-14).
  // A change here must also be made in index.html's Content-Security-Policy (a test checks).
  RPC_URLS: ['https://solana-rpc.publicnode.com'],
  METEORA_API: 'https://dlmm.datapi.meteora.ag',
  DLMM_PROGRAM: 'LBUZKhRxPF3XUpBCjp4YzTKgLccjZhTSDM9YuVaPwxo',
  // Stablecoins by mint address (never by ticker). Used only to choose how a pair is displayed.
  STABLE_MINTS: [
    'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
    'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
  ],
});
