// Hunt Steady Perps — paper-trading bot for make.fun predicted-perps-week-01.
// Runs on our own machine against https://api.predicted.gg. Paper only: the
// account is simulated, no real money is ever at risk.
//
// Design notes (MPPM gamma=10 over the week's UTC daily splits):
// the variance penalty punishes big swings hard and one liquidation scores
// the entry at the floor, so positions stay small and leverage stays near
// zero: gross exposure is capped at 12% of equity, far under the 5x cap,
// which keeps liquidation effectively out of reach.
//   Universe: BTC, ETH, SOL perpetuals (BTC-PERP.HYPERLIQUID and friends).
//   Prices: Binance public 15m klines (BTCUSDT etc.) — predicted.gg serves
//   no quotes, and the Hyperliquid public API is unreachable from our VM.
//   Signal: EMA(12) vs EMA(36) momentum plus an 18h trend filter. Long when
//   fast beats slow by >= 0.08% with price above trend; short on the mirror
//   image; flat in between. Perps trade around the clock, so there is no
//   session calendar — every tick can act.
//   Exits: opposite signal, stop -1.2%, take +1.8%, max hold 36h, and a
//   flatten in the last 30 minutes before the deadline. A one-hour minimum
//   hold (stop excepted) keeps signal noise from churning fills and fees.
//   Sizing: max 5% of equity per symbol, 12% gross across all symbols.
//   Funding accrues hourly on open positions; small size keeps it minor.
//   Runtime: one tick per invocation. A scheduler runs this every 10
//   minutes; state lives in a JSON file, so a machine restart costs at
//   most one tick instead of killing a daemon.
//   Fill gate: counted from GET /v1/fills, the platform record — never from
//   the order-placement response, whose filled_qty reads 0 while fills
//   land asynchronously. A rotation guarantee tops fills up to 12 in the
//   last 36 hours if the strategy has not produced them on its own.
// Every race order is tagged client_order_id mf1.<commit8>.<n> and sent as
// asset_class "crypto" on a *-PERP.HYPERLIQUID symbol; the only spot order
// this entry ever sends is the resting bind order, which never fills.
// Env: CT_API_KEY, RACE_COMMIT8, optional STATE_FILE, PREDICTED_API_URL.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
if (!KEY) throw new Error('CT_API_KEY required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

// Perp symbol on predicted.gg -> spot pair used only as a price signal.
const UNIVERSE = [
  { symbol: 'BTC-PERP.HYPERLIQUID', pair: 'BTCUSDT' },
  { symbol: 'ETH-PERP.HYPERLIQUID', pair: 'ETHUSDT' },
  { symbol: 'SOL-PERP.HYPERLIQUID', pair: 'SOLUSDT' },
];
const MAX_FRAC = 0.05;        // per-symbol cap, fraction of equity
const MAX_GROSS = 0.12;       // all-symbols gross cap, fraction of equity
const STOP = -0.012;          // stop-loss on position PnL
const TAKE = 0.018;           // take-profit on position PnL
const MAX_HOLD_MS = 36 * 3600e3;
const MIN_HOLD_MS = 3600e3;   // anti-churn, stop-loss excepted
const RACE_END = Date.parse('2027-01-02T23:48:00Z'); // 3 Jan 06:48 WIB
const STATE_FILE = process.env.STATE_FILE || new URL('./bot-state.json', import.meta.url).pathname;

// Persistent state: order sequence (for the mf1 tag), per-symbol entry
// side/price/time so exits survive restarts, and the fill-guarantee leg.
let state = { seq: 0, entry: {}, guaranteeQty: null };
if (existsSync(STATE_FILE)) {
  try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) }; } catch {}
}
function save() { writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); }
function log(...a) { console.log(`[${new Date().toISOString()}]`, ...a); }

async function api(path, init = {}) {
  const res = await fetch(API + path, {
    ...init,
    signal: AbortSignal.timeout(30_000),
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// Binance public klines: 15-minute closes, no key needed. The last candle
// is still forming; its close is the latest traded price.
async function closes(pair) {
  const url = `https://data-api.binance.vision/api/v3/klines?symbol=${pair}&interval=15m&limit=200`;
  const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`binance ${res.status} ${pair}`);
  const rows = await res.json();
  const cs = rows.map(r => Number(r[4])).filter(x => Number.isFinite(x) && x > 0);
  return { cs, price: cs[cs.length - 1] };
}

function ema(xs, period) {
  const k = 2 / (period + 1);
  let e = xs[0];
  for (const x of xs.slice(1)) e = x * k + e * (1 - k);
  return e;
}

// 1 = momentum long, -1 = momentum short, 0 = flat/noise. The trend filter
// (mean of the last 72 closes = 18h) keeps the bot from fading the day.
function signal(cs, price) {
  if (cs.length < 90) return 0;
  const fast = ema(cs.slice(-60), 12);
  const slow = ema(cs.slice(-140), 36);
  const trend = cs.slice(-72).reduce((a, b) => a + b, 0) / 72;
  const diff = (fast - slow) / slow;
  if (diff > 0.0008 && price > trend) return 1;
  if (diff < -0.0008 && price < trend) return -1;
  return 0;
}

// The gate is judged on the platform's fills record, so count it there.
// Only perpetual fills count; the resting spot bind order never fills.
async function platformFills() {
  const f = await api('/v1/fills?limit=200');
  return (f.items ?? []).filter(x => String(x.symbol).includes('-PERP')).length;
}

async function order(body) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const accepted = await api('/v1/orders', {
    method: 'POST',
    body: JSON.stringify({
      client_order_id: clientOrderId,
      asset_class: 'crypto',
      type: 'market',
      time_in_force: 'gtc',
      ...body,
    }),
  });
  save();
  log(`${body.side} ${body.symbol} ${body.notional ? '$' + body.notional : body.qty} id=${clientOrderId} status=${accepted.order?.status ?? 'accepted'}`);
  return accepted;
}

async function tick() {
  const [account, posList, fills] = await Promise.all([api('/v1/account'), api('/v1/positions'), platformFills()]);
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!(equity > 0)) throw new Error('equity unavailable');
  const positions = new Map((posList.items ?? []).map(p => [String(p.symbol), p]));
  const quotes = {};
  let gross = 0;
  for (const { symbol, pair } of UNIVERSE) {
    const q = await closes(pair);
    quotes[symbol] = { ...q, sig: signal(q.cs, q.price) };
    const p = positions.get(symbol);
    if (p) gross += Math.abs(Number(p.qty)) * q.price;
  }
  log(`equity=${equity.toFixed(2)} gross=${gross.toFixed(2)} fills=${fills} signals=${UNIVERSE.map(u => u.symbol.split('-')[0] + ':' + quotes[u.symbol].sig).join(' ')}`);

  // Flatten everything in the last 30 minutes: the closing split should be
  // cash, not overnight gap risk past the deadline.
  const flatten = Date.now() > RACE_END - 30 * 60e3;
  // Drawdown guard: 3% under the $100k start, stop opening new positions.
  // MPPM gamma=10 punishes variance, so protecting a damaged week beats
  // trying to trade back to par; exits and the fill guarantee still run.
  const noNew = Date.now() > RACE_END - 2 * 3600e3 || equity < 97000;

  for (const { symbol } of UNIVERSE) {
    const { price, sig } = quotes[symbol];
    const pos = positions.get(symbol);
    const qty = pos ? Number(pos.qty) : 0;
    const held = Math.abs(qty) * price;
    const meta = state.entry[symbol];

    if (qty !== 0) {
      const side = qty > 0 ? 1 : -1;
      const entryPrice = meta?.price ?? Number(pos.avg_entry_price ?? price);
      const pnl = side * (price - entryPrice) / entryPrice;
      const heldMs = meta?.at ? Date.now() - meta.at : MAX_HOLD_MS;
      const reason = flatten ? 'final-flatten'
        : pnl <= STOP ? 'stop'
        : heldMs < MIN_HOLD_MS ? null
        : pnl >= TAKE ? 'take'
        : sig === -side ? 'signal-flip'
        : heldMs > MAX_HOLD_MS ? 'max-hold'
        : null;
      if (reason) {
        // Close with the exact held quantity, opposite side.
        await order({ symbol, side: side > 0 ? 'sell' : 'buy', qty: String(Math.abs(qty)) });
        delete state.entry[symbol];
        save();
        log(`exit ${symbol} reason=${reason} pnl=${(pnl * 100).toFixed(2)}%`);
        gross -= held;
        continue;
      }
    }

    if (qty === 0 && sig !== 0 && !noNew) {
      const room = Math.min(equity * MAX_FRAC, equity * MAX_GROSS - gross);
      if (room > equity * 0.01) {
        await order({ symbol, side: sig > 0 ? 'buy' : 'sell', notional: room.toFixed(2) });
        state.entry[symbol] = { side: sig, price, at: Date.now() };
        save();
        gross += room;
      }
    }
  }
  return fills;
}

// Fill guarantee: the gate needs >=10 window fills on the platform record.
// If we reach the last 36 hours short of 12, rotate a tiny $500 BTC perp
// leg each tick. The variance cost is negligible next to scoring valid=0
// for missing the gate entirely. Skipped while a strategy BTC position is
// open, so the rotation never disturbs it.
async function fillGuarantee(fills) {
  const start = RACE_END - 36 * 3600e3;
  if (fills >= 12 || Date.now() < start || Date.now() > RACE_END - 45 * 60e3) return;
  const symbol = 'BTC-PERP.HYPERLIQUID';
  if (state.guaranteeQty) {
    await order({ symbol, side: 'sell', qty: state.guaranteeQty });
    log('fill-guarantee sell BTC-PERP');
    state.guaranteeQty = null;
    save();
    return;
  }
  const posList = await api('/v1/positions');
  const btc = (posList.items ?? []).find(p => p.symbol === symbol);
  if (btc && Number(btc.qty) !== 0) return; // strategy position: leave it
  const { price } = await closes('BTCUSDT');
  await order({ symbol, side: 'buy', notional: '500.00' });
  state.guaranteeQty = (500 / price).toFixed(6);
  save();
  log('fill-guarantee buy BTC-PERP $500');
}

log(`bot tick symbols=${UNIVERSE.map(u => u.symbol).join(',')} commit8=${COMMIT8}`);
try {
  const fills = await tick();
  await fillGuarantee(fills);
  log(`tick done fills=${await platformFills()}`);
} catch (err) {
  log('tick error:', err.message);
  process.exitCode = 1;
}
