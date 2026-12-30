// Haipi Steady Momentum, second build.
// Goal: a calm equity curve. The score punishes variance hard, so this bot
// prefers being partly in cash over chasing every uptick.
// Design: six liquid names, target weights summing to 75 percent of equity,
// a trend gate per name, a per-position stop, and a daily loss brake that
// flattens everything. Long only, no leverage, market orders, day validity.
// Every order carries the race tag mf1.<commit8>.<sequence>.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const API_ROOT = (process.env.CT_API_URL || process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/$/, '');
const SECRET = process.env.CT_API_KEY || '';
const TAG = String(process.env.RACE_COMMIT8 || '').toLowerCase();
if (!SECRET) throw new Error('CT_API_KEY is required');
if (!/^[0-9a-f]{8}$/.test(TAG)) throw new Error('RACE_COMMIT8 must be eight hex digits');

const TARGETS = new Map([
  ['SPY', 0.22],
  ['QQQ', 0.18],
  ['MSFT', 0.1],
  ['AAPL', 0.1],
  ['NVDA', 0.08],
  ['AMZN', 0.07],
]);
const POSITION_STOP = 0.97; // exit a name that falls 3 percent under entry
const DAILY_BRAKE = 0.98; // flatten when the day is down 2 percent
const DEADBAND = 0.008; // ignore rebalances smaller than 0.8 percent of equity
const TRAILING_EXIT = 0.96; // also leave a name 4 percent under its best print
const STATE_PATH = new URL('./bot-state.json', import.meta.url).pathname;

const memory = loadMemory();
function loadMemory() {
  const blank = { counter: 0, sessionDay: '', sessionEquity: 0, entryPrice: {}, peakPrice: {} };
  if (!existsSync(STATE_PATH)) return blank;
  try {
    return { ...blank, ...JSON.parse(readFileSync(STATE_PATH, 'utf8')) };
  } catch {
    return blank;
  }
}
function persist() {
  writeFileSync(STATE_PATH, JSON.stringify(memory, null, 2));
}
function stamp() {
  return new Date().toISOString();
}

async function callApi(route, options = {}) {
  const response = await fetch(API_ROOT + route, {
    method: options.method || 'GET',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: 'Bearer ' + SECRET,
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await response.text();
  if (!response.ok) throw new Error(route + ' -> HTTP ' + response.status + ' ' + text.slice(0, 240));
  return text ? JSON.parse(text) : {};
}

// Market data with a hard 8s cap per request: Yahoo sometimes hangs for
// minutes, which used to stretch one cycle to ~45 minutes and skip the
// stop/trend checks. Try query1, then query2, then stooq daily bars.
async function fetchWithTimeout(url, ms = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0' }, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function quoteYahoo(symbol, host) {
  const url = 'https://' + host + '/v8/finance/chart/' + symbol + '?interval=30m&range=5d';
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error('quote ' + symbol + ' HTTP ' + response.status);
  const chart = (await response.json()).chart.result[0];
  const closes = chart.indicators.quote[0].close.filter((v) => typeof v === 'number' && v > 0);
  if (!closes.length || !(chart.meta.regularMarketPrice > 0)) throw new Error('quote ' + symbol + ' empty');
  return { last: chart.meta.regularMarketPrice, closes };
}

async function quoteStooq(symbol) {
  const url = 'https://stooq.com/q/d/l/?s=' + symbol.toLowerCase() + '.us&i=d';
  const response = await fetchWithTimeout(url);
  if (!response.ok) throw new Error('stooq ' + symbol + ' HTTP ' + response.status);
  const lines = (await response.text()).trim().split('\n').slice(1);
  const closes = lines.map((line) => Number(line.split(',')[4])).filter((v) => v > 0);
  if (!closes.length) throw new Error('stooq ' + symbol + ' empty');
  return { last: closes[closes.length - 1], closes };
}

async function quote(symbol) {
  try {
    return await quoteYahoo(symbol, 'query1.finance.yahoo.com');
  } catch {
    try {
      return await quoteYahoo(symbol, 'query2.finance.yahoo.com');
    } catch {
      return quoteStooq(symbol);
    }
  }
}

function trendAllows(closes) {
  if (closes.length < 12) return true;
  const window = closes.slice(-26);
  const average = window.reduce((sum, v) => sum + v, 0) / window.length;
  const latest = closes[closes.length - 1];
  return latest >= average * 0.995;
}

async function placeOrder(fields) {
  memory.counter += 1;
  const clientOrderId = 'mf1.' + TAG + '.' + memory.counter;
  const payload = {
    client_order_id: clientOrderId,
    asset_class: 'stock',
    type: 'market',
    time_in_force: 'day',
    ...fields,
  };
  persist(); // consume the sequence even if the venue refuses, tags stay unique
  try {
    const result = await callApi('/v1/orders', { method: 'POST', body: payload });
    console.log(stamp(), fields.side, fields.symbol, fields.notional || fields.qty, clientOrderId, result.order?.status || 'sent');
    return result;
  } catch (error) {
    console.warn(stamp(), 'order refused', fields.side, fields.symbol, clientOrderId, error.message);
    return null;
  }
}

async function heldQuantities() {
  const listing = await callApi('/v1/positions');
  const held = new Map();
  for (const row of listing.items || []) held.set(String(row.symbol), Number(row.qty || 0));
  return held;
}

async function runCycle() {
  const account = await callApi('/v1/account');
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!(equity > 0)) throw new Error('account equity unavailable');
  const today = stamp().slice(0, 10);
  if (memory.sessionDay !== today) {
    memory.sessionDay = today;
    memory.sessionEquity = equity;
    persist();
  }
  const braking = memory.sessionEquity > 0 && equity < memory.sessionEquity * DAILY_BRAKE;
  const held = await heldQuantities();
  console.log(stamp(), 'equity', equity.toFixed(2), braking ? 'BRAKE' : 'normal');

  // Pull all six quotes in parallel so one slow name cannot stall the rest.
  const symbols = [...TARGETS.keys()];
  const settled = await Promise.allSettled(symbols.map((symbol) => quote(symbol)));
  const quotes = new Map();
  settled.forEach((result, index) => {
    if (result.status === 'fulfilled') quotes.set(symbols[index], result.value);
    else console.warn(stamp(), symbols[index], result.reason?.message || 'quote failed');
  });

  for (const [symbol, weight] of TARGETS) {
    const shares = held.get(symbol) || 0;
    const found = quotes.get(symbol);
    if (!found) continue;
    const { last, closes } = found;
    const entry = memory.entryPrice[symbol];
    if (shares > 0) memory.peakPrice[symbol] = Math.max(memory.peakPrice[symbol] || 0, last);
    const stopped = shares > 0 && entry && last < entry * POSITION_STOP;
    const trailed = shares > 0 && memory.peakPrice[symbol] && last < memory.peakPrice[symbol] * TRAILING_EXIT;
    if (shares > 0 && (braking || stopped || trailed)) {
      const sold = await placeOrder({ symbol, side: 'sell', qty: shares.toFixed(6) });
      if (sold) { delete memory.entryPrice[symbol]; delete memory.peakPrice[symbol]; }
      persist();
      continue;
    }
    const wanted = braking || !trendAllows(closes) ? 0 : equity * weight;
    const gap = wanted - shares * last;
    if (Math.abs(gap) < equity * DEADBAND) continue;
    if (gap > 0) {
      const bought = await placeOrder({ symbol, side: 'buy', notional: gap.toFixed(2) });
      if (bought && !entry) memory.entryPrice[symbol] = last;
    } else if (shares > 0) {
      const sellShares = Math.min(shares, Math.abs(gap) / last);
      if (sellShares > 0) await placeOrder({ symbol, side: 'sell', qty: sellShares.toFixed(6) });
      if (wanted === 0) delete memory.entryPrice[symbol];
    }
    persist();
  }
}

const pauseSeconds = Math.max(60, Number(process.env.POLL_INTERVAL_SEC || 900));
console.log(stamp(), 'Haipi Steady Momentum awake, tag', TAG, 'poll', pauseSeconds + 's');
for (;;) {
  try {
    await runCycle();
  } catch (error) {
    console.error(stamp(), 'cycle failed:', error.message);
  }
  if (process.env.ONCE === '1') break;
  await new Promise((resolve) => setTimeout(resolve, pauseSeconds * 1000));
}
