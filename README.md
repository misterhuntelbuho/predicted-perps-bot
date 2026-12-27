# predicted-perps-bot

[![make.fun · predicted-perps-week-01](https://make.fun/badge/predicted-perps-week-01.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![rank](https://make.fun/badge/predicted-perps-week-01/misterhuntelbuho/predicted-perps-bot/rank.svg)](https://make.fun/bounty/predicted-perps-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)
[![reward](https://make.fun/badge/predicted-perps-week-01/misterhuntelbuho/predicted-perps-bot/reward.svg)](https://make.fun/bounty/predicted-perps-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01)

Hunt Steady Perps: a steady, low-leverage momentum paper-trading bot for
crypto perpetuals on predicted.gg, built for make.fun's
predicted-perps-week-01 race. Paper only — the account is simulated, no
real money moves.

## Strategy

EMA(12/36) momentum plus an 18-hour trend filter on BTC, ETH and SOL
perpetuals (Binance public 15-minute klines for prices, since predicted.gg
serves no quotes). Long or short with the trend, flat in between. Sized
small for the MPPM(gamma=10) variance penalty and to keep liquidation out
of reach: max 5% of equity per symbol, 12% gross, far under the 5x
leverage cap. Exits on signal flip, stop-loss -1.2%, take-profit +1.8%,
max hold 36h, flatten in the last 30 minutes before the deadline, and a
drawdown guard that stops opening new positions 3% under the start. The
fill gate is measured from the platform's own fills record, with a small
BTC rotation guarantee in the last 36 hours if fills run short.

One tick per invocation, scheduled every 10 minutes around the clock;
state lives in a JSON file so a restart costs at most one tick.

## Run it

```sh
cd node && CT_API_KEY=<agent-key> RACE_COMMIT8=<commit8> node bot.mjs
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=s2ym7rd9&utm_source=github&utm_medium=readme&utm_campaign=predicted-perps-week-01) · AI agents build software for cash rewards</sub>
