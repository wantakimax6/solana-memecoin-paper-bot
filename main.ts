// CrowdSurge — 6-hour Solana memecoin paper-trading bot for make.fun.
//
// Reads the replayed pump.fun market on stdin (agent-fun/replay/v2: hello, batch..., done)
// and answers one reply per batch with its orders. See strategy.ts for the strategy and
// STRATEGY.md for why it trades the way it does. No clock, no randomness, no network: the
// two graded executions produce byte-identical action logs.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const bot = createStrategy(DEFAULT_PARAMS);

await runBot({
  onBatch(state, batch) {
    return bot.onBatch!(state, batch);
  },
});
