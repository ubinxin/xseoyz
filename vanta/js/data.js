// Market data layer — 100% free, no API key.
//   1) Binance public REST (data-api.binance.vision → api.binance.com → api1.binance.com)
//   2) OKX public candles (fallback)
//   3) Deterministic synthetic OHLCV (offline / blocked network)

import { generateSyntheticCandles } from './engine/synthetic.js';

export const TIMEFRAMES = ['1m', '5m', '15m', '1h', '4h', '1d'];

export const DEFAULT_SYMBOLS = [
  { symbol: 'BTCUSDT', name: '비트코인' },
  { symbol: 'ETHUSDT', name: '이더리움' },
  { symbol: 'SOLUSDT', name: '솔라나' },
  { symbol: 'XRPUSDT', name: '리플' },
  { symbol: 'DOGEUSDT', name: '도지코인' },
  { symbol: 'BNBUSDT', name: 'BNB' },
];

const BINANCE_HOSTS = [
  'https://data-api.binance.vision',
  'https://api.binance.com',
  'https://api1.binance.com',
];

const OKX_BAR = { '1m': '1m', '5m': '5m', '15m': '15m', '1h': '1H', '4h': '4H', '1d': '1D' };

export function normalizeSymbol(input) {
  let s = String(input || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!s) return null;
  const quotes = ['USDT', 'USDC', 'BUSD', 'FDUSD', 'BTC', 'ETH', 'EUR'];
  const hasQuote = quotes.some((q) => s.length > q.length && s.endsWith(q));
  if (!hasQuote) s += 'USDT';
  if (s.length < 5 || s.length > 14) return null;
  return s;
}

async function fetchJson(url, timeoutMs = 7000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function parseBinanceKlines(data) {
  if (!Array.isArray(data) || data.length === 0) throw new Error('empty payload');
  return data.map((k) => ({
    time: Math.floor(Number(k[0]) / 1000),
    open: Number(k[1]),
    high: Number(k[2]),
    low: Number(k[3]),
    close: Number(k[4]),
    volume: Number(k[5]),
  })).filter((c) => [c.time, c.open, c.high, c.low, c.close].every(Number.isFinite));
}

export async function fetchKlines(symbol, interval, limit = 360) {
  const errors = [];
  const sym = normalizeSymbol(symbol) || symbol;
  let invalidSymbol = false;

  for (const host of BINANCE_HOSTS) {
    try {
      const url = `${host}/api/v3/klines?symbol=${encodeURIComponent(sym)}&interval=${encodeURIComponent(interval)}&limit=${limit}`;
      const data = await fetchJson(url);
      const candles = parseBinanceKlines(data);
      if (candles.length < 30) throw new Error('too few candles');
      return { candles, source: 'binance', sourceLabel: 'Binance', host, errors };
    } catch (e) {
      if (e.message === 'HTTP 400') invalidSymbol = true;
      errors.push(`${new URL(host).host}: ${e.message}`);
    }
  }

  try {
    const instId = sym.replace(/(USDT|USDC|USD|BTC|ETH)$/, '-$1');
    const url = `https://www.okx.com/api/v5/market/candles?instId=${instId}&bar=${OKX_BAR[interval] || '15m'}&limit=${Math.min(300, limit)}`;
    const data = await fetchJson(url);
    if (data.code !== '0' || !Array.isArray(data.data) || !data.data.length) throw new Error('empty payload');
    const candles = data.data.map((k) => ({
      time: Math.floor(Number(k[0]) / 1000),
      open: Number(k[1]), high: Number(k[2]), low: Number(k[3]), close: Number(k[4]), volume: Number(k[5]),
    })).sort((a, b) => a.time - b.time);
    return { candles, source: 'okx', sourceLabel: 'OKX', errors };
  } catch (e) {
    errors.push(`okx: ${e.message}`);
  }

  const candles = generateSyntheticCandles({ symbol: sym, interval, count: limit });
  return { candles, source: 'synthetic', sourceLabel: '시뮬레이션', errors, invalidSymbol };
}
