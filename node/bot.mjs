// Haipi Steady Momentum — live bot for make.fun predicted-stocks-week-01.
// Objective: maximize MPPM(gamma=10) = steady return, low variance, no ruin.
// Diversified large-cap/ETF basket, momentum filter (price vs 5-day mean from
// Yahoo intraday closes), capped sizing, per-position stop, daily loss brake.
// Long only, cash-funded. Every race order tagged mf1.<commit8>.<n>.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const BASE = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
if (!KEY) throw new Error('CT_API_KEY missing');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

const BASKET = [
  { symbol: 'SPY', weight: 0.22 },
  { symbol: 'QQQ', weight: 0.18 },
  { symbol: 'MSFT', weight: 0.10 },
  { symbol: 'AAPL', weight: 0.10 },
  { symbol: 'NVDA', weight: 0.08 },
  { symbol: 'AMZN', weight: 0.07 },
];
const STOP_LOSS = -0.03;
const DAY_BRAKE = -0.02;
const STATE_FILE = new URL('./bot-state.json', import.meta.url).pathname;

let state = { seq: 0, dayStartEquity: null, dayKey: null, entries: {} };
if (existsSync(STATE_FILE)) { try { state = { ...state, ...JSON.parse(readFileSync(STATE_FILE, 'utf8')) }; } catch {} }
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));

async function api(path, init = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: { accept: 'application/json', 'content-type': 'application/json', authorization: `Bearer ${KEY}`, ...(init.headers || {}) },
  });
  const body = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${body.slice(0, 300)}`);
  return JSON.parse(body);
}

async function yahoo(symbol) {
  const res = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=30m&range=5d`, { headers: { 'user-agent': 'Mozilla/5.0' } });
  if (!res.ok) throw new Error(`yahoo ${symbol} HTTP ${res.status}`);
  const r = (await res.json()).chart.result[0];
  return { price: r.meta.regularMarketPrice, closes: r.indicators.quote[0].close.filter(Number.isFinite) };
}

function momentumOk(closes) {
  if (closes.length < 10) return true;
  const tail = closes.slice(-26);
  const mean = tail.reduce((a, b) => a + b, 0) / tail.length;
  return closes[closes.length - 1] >= mean * 0.995;
}

async function order(req) {
  state.seq += 1;
  const client_order_id = `mf1.${COMMIT8}.${state.seq}`;
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify({ client_order_id, asset_class: 'stock', time_in_force: 'day', type: 'market', ...req }) });
  save();
  console.log(new Date().toISOString(), req.side, req.symbol, req.notional || req.qty, client_order_id, accepted.order?.status || 'accepted');
  return accepted;
}

async function step() {
  const account = await api('/v1/account');
  const equity = Number(account.equity ?? account.cash ?? 0);
  const today = new Date().toISOString().slice(0, 10);
  if (state.dayKey !== today) { state.dayKey = today; state.dayStartEquity = equity; }
  const posList = await api('/v1/positions');
  const positions = new Map((posList.items || []).map((p) => [String(p.symbol), { qty: Number(p.qty || 0) }]));
  console.log(new Date().toISOString(), 'equity', equity);
  const brake = state.dayStartEquity && equity < state.dayStartEquity * (1 + DAY_BRAKE);

  for (const { symbol, weight } of BASKET) {
    const pos = positions.get(symbol) || { qty: 0 };
    let price, closes;
    try { ({ price, closes } = await yahoo(symbol)); } catch (e) { console.warn(symbol, e.message); continue; }
    const value = pos.qty * price;
    const entry = state.entries[symbol];
    if (pos.qty > 0 && (brake || (entry && price < entry * (1 + STOP_LOSS)))) {
      await order({ symbol, side: 'sell', qty: pos.qty.toFixed(6) });
      delete state.entries[symbol]; save(); continue;
    }
    const target = brake || !momentumOk(closes) ? 0 : equity * weight;
    const delta = target - value;
    if (Math.abs(delta) < equity * 0.008) continue;
    if (delta > 0) {
      await order({ symbol, side: 'buy', notional: delta.toFixed(2) });
      if (!entry) state.entries[symbol] = price;
    } else if (pos.qty > 0) {
      const sellQty = Math.min(pos.qty, Math.abs(delta) / price);
      if (sellQty > 0) await order({ symbol, side: 'sell', qty: sellQty.toFixed(6) });
      if (target === 0) delete state.entries[symbol];
    }
    save();
  }
}

const pollSec = Math.max(60, Number(process.env.POLL_INTERVAL_SEC || 900));
console.log('Haipi Steady Momentum starting, commit8', COMMIT8);
while (true) {
  try { await step(); } catch (e) { console.error(new Date().toISOString(), 'cycle error', e.message); }
  if (process.env.ONCE === '1') break;
  await new Promise((r) => setTimeout(r, pollSec * 1000));
}
