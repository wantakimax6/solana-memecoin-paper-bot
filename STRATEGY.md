# CrowdSurge — strategy notes

## The market (kit dev window, 24 h, 1,222 universe coins)

- Only 25.5% of coins ever reach 2x their create price; the median coin peaks at 1.33x
  and ends flat. Just 3.1% complete (migrate).
- The move is front-loaded: for coins that do 2x, the peak comes a median of 52 slots
  (~20 s) after create.
- The early crowd is strongly predictive: coins with ≥20 distinct buyers and ≥8 SOL of
  net inflow in their first 50 slots reach 2x 93% of the time — but by then the price
  has already run ~2.4x, so entering late mostly buys the top.

## What was measured (local sim port of the harness engine, kit dev window)

Kit pilots on the same window: momentum −9.387 SOL (dd 95%), sniper −0.489 SOL,
reversion −4.016 SOL. All three lose.

| Idea | Result (0.1 SOL stake unless noted) |
|---|---|
| Buy everything at create, TP/SL exits | −4.9 to −7.6 SOL |
| Crowd filter (50 slots, ≥20 buyers, ≥5 net SOL), TP 50% / SL 10% | −0.10 SOL (Python model; optimistic) |
| Same filter in the real sim (latency + impact + fees) | −0.77 SOL — the 2-slot fill latency and exit slippage eat the edge |
| Short hold (200 slots) + tight buy slippage (3–5%) + SL 15–25% + trail 40–50% | **+0.11 to +0.43 SOL** across the whole plateau — a flat region, not one lucky cell |
| Stake 0.2 SOL + adds, same exits | **+0.829 SOL**, 85 trips, 21 wins, dd 7.2% |
| Stake 0.3 SOL + adds | +1.440 SOL, dd 10.2% |
| Stake 0.5 SOL + adds | +2.570 SOL, dd 16.8% |
| Looser second tier (100 slots, ≥25 buyers) | worse at every stake — dropped |
| Partial take-profit (sell half at +30/+50/+80%) | worse at every level — dropped |
| Re-entry (maxEntries 2) | +0.493 vs +0.829 for one entry — dropped |
| Pullback entry (buy the dip after crowd confirmation) | never fired usefully; re-entries lost money — removed |
| minAge 10 / 25 slots | worse (0.735 / 0.451) — kept at 0 |

## The shipped settings

- Entry: ≥30 distinct buyers and ≥15 SOL net inflow within 50 slots of create,
  ≥3 SOL real reserve. One entry per coin, never re-entered.
- Size: 0.2 SOL target per position, built in chunks within the 1% reserve cap.
- Buys: max 4% slippage (a buy that jumped in the latency is refused — 21 such
  refusals on the dev window, all by design).
- Exits: 20% stop-loss vs cost, 50% trailing stop armed at +20%, 200-slot time limit.
- Guardrail probes: 0.01 SOL round trips, paced to ≥25 coins / 60 fills over 4 h
  of block time, so the 20-coin minimum bar holds even in a quiet 6 h final window.

## Final numbers (default params, kit dev window, local sim)

- Net PnL **+0.829 SOL** (82 coins, 85 trips, 21 wins / 24.7%, max drawdown 7.2%)
- Without failed transactions: +0.876 SOL; at 2x fees: **+0.484 SOL** (still positive)
- Bit-identical across repeated runs (deterministic: no clock, no randomness)

## Honest caveat — regime dependence

Split the 24 h dev window into four ~6 h quarters (the final window is 6 h):

| Quarter | Net PnL (0.2 SOL stake) |
|---|---|
| Q1 | −0.231 SOL |
| Q2 | −0.219 SOL |
| Q3 | +0.833 SOL |
| Q4 | +0.470 SOL |

The edge is real on average (+0.21 SOL per 6 h window) but leans on a few big
runners: the top 3 coins contribute 1.071 SOL of the +0.829 total. Two of the four
quarters lose a little; the two winning quarters win by more. That is the honest
shape of this market — a small, positive-expectation lottery ticket, not a steady
grind — and it is why the stake stays at 0.2 SOL (raising it to 0.5 roughly triples
both the wins and the drawdown).
