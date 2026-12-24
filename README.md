[![make.fun · predicted-stocks-week-01](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/lhbbs314-ux/-haipi-steady-momentum-bo/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/lhbbs314-ux/-haipi-steady-momentum-bo/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-week-01)

# Haipi Steady Momentum

Steady diversified US equities momentum bot for make.fun's [Race a live US equities bot on predicted.gg for a week](https://make.fun/bounty/predicted-stocks-week-01) bounty, $100 in USDC.

## Strategy

The score rewards a smooth curve and punishes variance, so this entry is
built to stay calm rather than to swing for the fences.

- Six liquid names: SPY, QQQ, MSFT, AAPL, NVDA and AMZN.
- Target weights add up to 75 percent of equity; the rest stays in cash.
- A trend gate keeps a name out while its price sits under its recent mean.
- A position that falls 3 percent from entry, or 4 percent from its best
  print since entry, is sold outright.
- A day that is down 2 percent triggers the brake: everything is flattened
  and no new buys are placed that day.
- Long only, cash funded, no leverage, market orders with day validity.
- Small rebalances under 0.8 percent of equity are skipped to cut churn.
- Every race order is tagged `mf1.<commit8>.<sequence>` for attribution.

## Running it

The sandbox entrypoint (`main.ts`) only publishes `PREDICTED.json`, the
signed binding receipt for the predicted.gg agent. The live bot is
`node/bot.mjs`, run on the entrant's own machine during US market hours
with `CT_API_KEY`, `RACE_COMMIT8` and `POLL_INTERVAL_SEC` in the
environment. Order sequence and entry prices persist in
`node/bot-state.json` so a restart never reuses a tag.

