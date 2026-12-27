# AGENT.md — Hunt Steady Perps

Entry for make.fun `predicted-perps-week-01`: a steady, low-leverage
momentum paper-trading bot for crypto perpetuals on predicted.gg. Paper
only, no real money, no secrets in this repo.

## Layout

- `node/bot.mjs` — the live bot. One tick per invocation; a scheduler
  runs it every 10 minutes around the clock (perps never close). State
  (order sequence, entry side/price/time) lives in a JSON file outside
  the repo.
- `main.ts` — sandbox entrypoint. No network, no secrets; it only copies
  `PREDICTED.json` to the output directory for intake.
- `PREDICTED.json` — bind record for agent `hunt-steady-perps`.
- `node/bind.mjs` — helper that produced the resting bind order.

## Rules the bot follows

- Every race order is tagged `client_order_id = mf1.<commit8>.<n>`, where
  commit8 is the first 8 chars of the entered commit. The repo stays
  frozen at that commit while orders carry the tag.
- Perpetuals only: `BTC/ETH/SOL-PERP.HYPERLIQUID`, `asset_class: crypto`.
  The only spot order ever sent is the $1 resting bind limit, which
  never fills.
- Fill gate (>=10 perp fills) is measured from `GET /v1/fills`, never
  from the order-placement response.
- Sizing caps: 5% of equity per symbol, 12% gross — effective leverage
  near zero, liquidation out of reach. Stop -1.2%, take +1.8%, max hold
  36h, flatten in the final 30 minutes, no new positions below $97k
  equity (drawdown guard).
- Env: `CT_API_KEY` and `RACE_COMMIT8` come from outside the repo.
