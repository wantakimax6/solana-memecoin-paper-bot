[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/wantakimax6/solana-memecoin-paper-bot/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/wantakimax6/solana-memecoin-paper-bot/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

# CrowdSurge — 6-Hour Solana Memecoin Paper-Trading Bot

A paper-trading bot for the [$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) bounty on make.fun. It trades 10 SOL of paper money on a 6-hour replay of Solana memecoin data; places go by **net PnL in SOL**, best first, and only a net PnL above holding cash (above 0 after every fee) takes the $2 prize.

## The idea

Most new pump.fun coins bleed out — but the coins whose opening seconds show a genuine crowd keep running a large fraction of the time. CrowdSurge buys only those, in the first ~20 seconds of a coin's life, and gets out fast:

- **Crowd filter:** at least **30 distinct buyers** and **15 SOL of net inflow** within the first 50 slots (~20 s) after a coin is created, with at least 3 SOL of real reserve behind it.
- **Never chase the top:** buys are capped at **4% slippage**, so a buy whose price jumped in the 2-slot latency is refused instead of filled at the top.
- **Fast exits:** **20% stop-loss** against cost, a **50% trailing stop** (armed at +20%) that rides the runners, and a hard **200-slot (~80 s) time limit**. No fixed take-profit — the few coins that run 5–10x pay for the many small stopped-out losers.
- **Small size:** 0.2 SOL per position, built up in chunks within the 1%-of-real-reserve cap; at most 5 positions open, so the 50% max-drawdown guardrail is never approached.
- **Guardrail pacing:** tiny 0.01 SOL probe round trips keep the run above the minimum bar (round trips on at least 20 distinct coins) if the main strategy ever lags its pace.

See [STRATEGY.md](STRATEGY.md) for the measurements behind these choices, including what was tried and rejected.

## Measured on the kit's dev window

| | |
|---|---|
| Net PnL | **+0.829 SOL** |
| Round trips | 85 (21 wins, 24.7%) |
| Distinct coins | 82 |
| Max drawdown | 7.2% |
| Net PnL at 2x fees | +0.484 SOL |
| Deterministic | identical across repeated runs |

For comparison, the kit's own pilot baselines lose money on the same window (momentum −9.39 SOL, sniper −0.49 SOL, reversion −4.02 SOL).

## Files

- `main.ts` — entrypoint: wires the strategy to the kit's `agent-fun/replay/v2` protocol shim on stdin/stdout.
- `strategy.ts` — the strategy (crowd filter, exits, sizing, guardrail probes). No clock, no randomness, no network: the two graded executions produce byte-identical action logs.
- `vendor/makefun-bot.ts` — the kit's protocol shim, copied byte-identical from `sdk/ts/makefun-bot.ts`.
- `STRATEGY.md` — design notes and backtest results.

## Run it

```sh
node main.ts   # speaks agent-fun/replay/v2 on stdin/stdout
```

Requires Node 22.18+ (the grader runs Node 22.23.4). No dependencies, nothing to install.
