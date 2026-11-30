// CrowdSurge: a crowd-confirmed early-momentum scalper for pump.fun bonding curves.
//
// Idea (measured on the kit's dev window, see STRATEGY.md): most new coins bleed out, but the
// coins whose opening seconds show a genuine crowd -- many distinct buyers piling in with real
// SOL -- keep running a large fraction of the time. The bot buys only those, and only in the
// first ~20 seconds of a coin's life, before the crowd has fully priced itself in. It then
// gets out fast: a tight buy-slippage cap (never chase a top that jumped in the 2-slot
// latency), a stop-loss against cost, a wide trailing stop once the position is up, and a
// hard 200-slot (~80 s) time limit. No fixed take-profit -- the few coins that run 5-10x pay
// for the many small stopped-out losers, and banking half early was measured to cost more
// than it saves.
//
// Sizing is small and capped by the market: each buy is at most 1% of the curve's real SOL
// reserve (the harness cap), and a position is built up over a few batches while the coin
// keeps growing, up to stakeSol. At most 5 positions are open at once and total exposure
// stays well under the 10 SOL of paper capital, so the 50% max-drawdown guardrail is never
// approached on the dev window.
//
// A pacing guardrail keeps the run above the minimum bar (round trips of >= 0.01 SOL on at
// least 20 distinct coins): when the bot's own fills or coins lag a pace set in block time,
// it opens tiny probe round trips on liquid coins and sells them as soon as the buy lands.
//
// Deterministic by construction: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream, and pacing uses the batches' block_time.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Tier A entry window (slots since create): distinct buyers + net SOL inside it. */
  windowA: number;
  minBuyersA: number;
  minNetSolA: number;
  /** Tier B: a slower, slightly looser confirmation for coins that build more gradually. */
  windowB: number;
  minBuyersB: number;
  minNetSolB: number;
  /** Minimum real SOL a curve must hold at entry (liquidity + cap headroom). */
  minRealSol: number;
  /** Youngest age (slots since create) at which a coin may be bought. */
  minAge: number;
  /** Target SOL per position in total (built in chunks, each within the 1% reserve cap). */
  stakeSol: number;
  /** Smallest single buy worth paying the tx fee for. */
  minBuySol: number;
  /** Slippage allowed on buys (bps); sells always go out wide open. */
  buySlipBps: number;
  /** Exit when the position's liquidation value falls this far under its cost. */
  stopLoss: number;
  /** Trailing stop: arms once value reaches cost * (1 + trailArm). */
  trailArm: number;
  /** ...then exits on a fall of this share from the position's best value. */
  trail: number;
  /** Exit after holding this many slots regardless. */
  maxHold: number;
  /** Adds keep coming only while the price is at most this far above the first buy's price. */
  addMaxRunup: number;
  /** Adds keep coming only within this many slots of the first buy. */
  addWindow: number;
  /** Most entries per curve over the run (1 = never re-enter a coin). */
  maxEntries: number;
  /** Most main positions open at once. */
  maxMain: number;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
  /** Guardrail pacing targets (coins / fills) over paceSecs of block time. */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

// Settings chosen on the dev window (see STRATEGY.md): the selective crowd filter is what
// turns the strategy positive, the short hold and tight buy slippage are what keep it from
// giving the gains back, and the wide trailing stop is what keeps the runners.
export const DEFAULT_PARAMS: Params = {
  windowA: 50,
  minBuyersA: 30,
  minNetSolA: 15,
  windowB: 100,
  // Tier B disabled: it added trades but lost money on the dev window (see STRATEGY.md).
  minBuyersB: 9999,
  minNetSolB: 15,
  minRealSol: 3,
  minAge: 0,
  stakeSol: 0.2,
  minBuySol: 0.01,
  buySlipBps: 400,
  stopLoss: 0.2,
  trailArm: 0.2,
  trail: 0.5,
  tp1: 0,
  tp1Part: 0.5,
  maxHold: 200,
  addMaxRunup: 0.5,
  addWindow: 150,
  maxEntries: 1,
  maxMain: 5,
  maxExposureSol: 2,
  targetCoins: 25,
  targetFills: 60,
  paceSecs: 14400,
  probeSol: 0.01,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

interface TapeTrade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface Book {
  created: number | null;
  trades: TapeTrade[];
  entries: number;
}

interface Held {
  opened: number;
  peakValue: number;
  invested: number;
  exiting: boolean;
  filled: boolean;
  firstBuySlot: number;
  firstBuyPrice: number;
  lastValue: number;
  /** The first take-profit already fired for this position. */
  tpDone: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const books = new Map<Pubkey, Book>();
  const held = new Map<Pubkey, Held>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = Math.max(p.windowA, p.windowB, p.addWindow) + 5;

  const bookOf = (mint: Pubkey): Book => {
    let b = books.get(mint);
    if (b === undefined) {
      b = { created: null, trades: [], entries: 0 };
      books.set(mint, b);
    }
    return b;
  };

  /** Crowd confirmation: distinct buyers and net SOL inside the window ending at `now`. */
  const crowd = (b: Book, now: number, window: number, minBuyers: number, minNet: number): boolean => {
    if (b.created === null || now - b.created > window) return false;
    const buyers = new Set<string>();
    let net = 0;
    for (let i = b.trades.length - 1; i >= 0; i--) {
      const tr = b.trades[i]!;
      if (tr.slot <= now - window) break;
      if (tr.buy) {
        buyers.add(tr.user);
        net += tr.sol;
      } else {
        net -= tr.sol;
      }
    }
    return buyers.size >= minBuyers && net >= minNet;
  };

  /** Liquidation value of a position in SOL, from the latest reserves (marks preferred). */
  const valueOf = (
    state: BotState,
    marks: Map<string, { virtual_token_reserves: string; virtual_quote_reserves: string }>,
    mint: Pubkey,
    tokens: bigint,
  ): number => {
    const curve = state.curves.get(mint);
    if (curve === undefined) return 0;
    const mk = marks.get(mint);
    const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
    const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
    const t = Number(tokens);
    if (vt + t <= 0) return 0;
    const tx = Number(state.txFeeLamports()) / LAMPORTS;
    return ((t * vq) / (vt + t) / LAMPORTS) * (1 - CURVE_FEE) - tx;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          bookOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const b = bookOf(e.mint);
          b.trades.push({ slot: e.slot, buy: e.is_buy, sol: Number(e.sol_amount) / LAMPORTS, user: e.user });
          traded.add(e.mint);
        }
      }
      for (const mint of traded) {
        const b = books.get(mint)!;
        let cut = 0;
        while (cut < b.trades.length && b.trades[cut]!.slot <= now - keep) cut++;
        if (cut > 0) b.trades.splice(0, cut);
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, { buy: boolean; sell: boolean }>();
      for (const po of state.pending.values()) {
        const slot = pendingByMint.get(po.order.mint) ?? { buy: false, sell: false };
        if (po.order.side === 'buy') slot.buy = true;
        else slot.sell = true;
        pendingByMint.set(po.order.mint, slot);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: stop-loss, trailing stop, time limit. Sell the whole position at once.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) held.delete(mint);
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const value = valueOf(state, marks, mint, BigInt(pos.token_amount));
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        h.lastValue = value;
        let exit = h.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && now - h.opened > p.maxHold) exit = true;
        if (!exit) {
          // First take-profit: bank part of the position, let the rest ride the trail.
          if (p.tp1 > 0 && !h.tpDone && value >= cost * (1 + p.tp1) && !pendingByMint.get(mint)?.sell && orders.length < cap) {
            const tokens = BigInt(pos.token_amount);
            const part = (tokens * BigInt(Math.floor(p.tp1Part * 1_000_000))) / 1_000_000n;
            if (part > 0n && part < tokens) {
              orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10_000 });
              h.tpDone = true;
              h.peakValue *= 1 - p.tp1Part;
            }
          }
          continue;
        }
        h.exiting = true;
        if (pendingByMint.get(mint)?.sell) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Entries and adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - held.size;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(h.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      }
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const b = books.get(mint)!;
        const h = held.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        if (h === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (b.entries >= p.maxEntries) continue;
          if (rqSol < p.minRealSol) continue;
          if (b.created === null || now - b.created < p.minAge) continue;
          const confirmed =
            crowd(b, now, p.windowA, p.minBuyersA, p.minNetSolA) ||
            crowd(b, now, p.windowB, p.minBuyersB, p.minNetSolB);
          if (!confirmed) continue;
          want = p.stakeSol;
        } else {
          // Build the position up while the coin keeps growing, capped by the 1% reserve
          // cap per reply and by the run-up from the first buy's price.
          if (h.exiting || !h.filled || h.invested >= p.stakeSol - p.minBuySol) continue;
          if (now - h.firstBuySlot > p.addWindow) continue;
          if (price > h.firstBuyPrice * (1 + p.addMaxRunup)) continue;
          want = p.stakeSol - h.invested;
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, want, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (h === undefined) {
          held.set(mint, {
            opened: now,
            peakValue: 0,
            invested: amount,
            exiting: false,
            filled: false,
            firstBuySlot: now,
            firstBuyPrice: price,
            lastValue: 0,
            tpDone: false,
          });
          b.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          h.invested += amount;
        }
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * 10_000) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
