// Deterministic synthetic OHLCV generator — used only when every live market
// endpoint is unreachable (offline test environments, blocked networks).

export const INTERVAL_SEC = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };

const BASE_PRICES = {
  BTCUSDT: 49300, ETHUSDT: 2900, SOLUSDT: 185, XRPUSDT: 2.35,
  DOGEUSDT: 0.155, BNBUSDT: 620,
};
const SIGMA = { '1m': 0.0009, '5m': 0.0018, '15m': 0.0030, '1h': 0.0055, '4h': 0.010, '1d': 0.021 };

export function hashString(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function generateSyntheticCandles({ symbol = 'BTCUSDT', interval = '15m', count = 360, endTime = null } = {}) {
  const step = INTERVAL_SEC[interval] || 900;
  const rng = mulberry32(hashString(`${String(symbol).toUpperCase()}:${interval}:vanta-v1`));
  const gauss = () => {
    const u = Math.max(1e-9, rng());
    const v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  };
  const base = BASE_PRICES[symbol] || 20 + (hashString(symbol) % 400);
  const end = Math.floor((endTime ?? Date.now() / 1000) / step) * step;
  const startTime = end - step * (count - 1);
  const sigmaBase = SIGMA[interval] || 0.003;
  const dec = base >= 100 ? 2 : base >= 1 ? 4 : 6;
  const q = 10 ** dec;
  const rnd = (v) => Math.round(v * q) / q;

  // Starting price depends on the symbol only, so switching timeframes keeps
  // the same market neighbourhood.
  const startRng = mulberry32(hashString(`${String(symbol).toUpperCase()}:start:vanta-v1`));
  let price = base * (0.93 + startRng() * 0.14);
  let regimeLeft = 0;
  let drift = 0;
  const candles = [];

  for (let i = 0; i < count; i++) {
    if (regimeLeft <= 0) {
      regimeLeft = 26 + Math.floor(rng() * 44);
      const r = rng();
      drift = r < 0.38 ? sigmaBase * 0.55 : r < 0.76 ? -sigmaBase * 0.55 : 0;
    }
    regimeLeft--;
    const sigma = sigmaBase * (0.75 + rng() * 0.5);
    const open = price;
    let ret = drift + gauss() * sigma;
    let wickFactor = 0.65;
    const impulse = rng() < 0.08;
    if (impulse) {
      // displacement candle — creates FVG / BOS candidates
      ret = (rng() < 0.5 ? 1 : -1) * sigma * (2.2 + rng() * 1.6);
      wickFactor = 0.12;
    }
    const close = Math.max(open * 0.5, open * Math.exp(ret));
    const highRaw = Math.max(open, close) * (1 + Math.abs(gauss()) * sigma * wickFactor);
    const lowRaw = Math.min(open, close) * (1 - Math.abs(gauss()) * sigma * wickFactor);
    let high = rnd(highRaw);
    let low = rnd(lowRaw);
    const o = rnd(open);
    const c = rnd(close);
    high = Math.max(high, o, c);
    low = Math.min(low, o, c);
    const volBase = base >= 100 ? 220 : base >= 1 ? 90000 : 8000000;
    const volume = Math.round(volBase * (0.35 + rng() * 1.1) * (1 + (Math.abs(ret) / sigma) * 0.5));
    candles.push({ time: startTime + i * step, open: o, high, low, close: c, volume });
    price = close;
  }
  return candles;
}
