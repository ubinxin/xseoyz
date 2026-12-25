// VANTA ICT engine — deterministic, dependency-free ICT / price-action analysis.
// Pure math on OHLCV candles: swings, market structure (BOS/CHoCH), FVG,
// Order Blocks, liquidity (BSL/SSL, EQH/EQL), support/resistance and a
// rule-based Trade Idea (Entry / SL / TP1 / TP2 / R:R).
//
// Every function is side-effect free so the exact same code runs in the
// browser and in the Node unit tests (test/ict.test.mjs).

export const ICT_DEFAULTS = {
  pivotLen: 3,        // bars left/right of a swing pivot
  fvgMinAtr: 0.15,    // minimum FVG height as a multiple of ATR
  obLookback: 12,     // how far back to look for the order-block candle
  eqTolPct: 0.15,     // equal-high / equal-low tolerance (%)
  srTolPct: 0.35,     // support/resistance cluster tolerance (%)
  srMax: 6,
  liqMax: 5,          // max levels kept per side (BSL / SSL)
  intervalLabel: '종가',
};

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
export const round = (v, d = 6) => {
  const f = 10 ** d;
  return Math.round(v * f) / f;
};

export function priceDecimals(v) {
  const a = Math.abs(v);
  if (a >= 100) return 2;
  if (a >= 1) return 3;
  if (a >= 0.01) return 5;
  return 6;
}

export function fmtPrice(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
  const n = Number(v);
  const d = priceDecimals(n);
  return n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

// KST "MM-DD HH:MM" from a UNIX timestamp in seconds (timezone independent).
export function fmtKst(sec, withDate = true) {
  const d = new Date((Number(sec) + 9 * 3600) * 1000);
  const p = (x) => String(x).padStart(2, '0');
  const hm = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  return withDate ? `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${hm}` : hm;
}

// ─────────────────────────────────────────────────────────────
// ATR (Wilder)
// ─────────────────────────────────────────────────────────────
export function computeATR(candles, period = 14) {
  const n = candles.length;
  const out = new Array(n).fill(0);
  let sum = 0;
  let prevClose = candles[0].open;
  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const tr = Math.max(
      c.high - c.low,
      Math.abs(c.high - prevClose),
      Math.abs(c.low - prevClose),
    );
    prevClose = c.close;
    if (i < period) {
      sum += tr;
      out[i] = sum / (i + 1);
    } else if (i === period) {
      sum += tr;
      out[i] = sum / (period + 1);
    } else {
      out[i] = (out[i - 1] * (period - 1) + tr) / period;
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────
// Swing pivots
// ─────────────────────────────────────────────────────────────
export function findSwings(candles, pivotLen = 3) {
  const n = candles.length;
  const out = [];
  for (let i = pivotLen; i < n - pivotLen; i++) {
    let isHigh = true;
    let isLow = true;
    for (let k = 1; k <= pivotLen; k++) {
      const l = candles[i - k];
      const r = candles[i + k];
      const c = candles[i];
      if (isHigh && !(c.high > l.high && c.high >= r.high)) isHigh = false;
      if (isLow && !(c.low < l.low && c.low <= r.low)) isLow = false;
      if (!isHigh && !isLow) break;
    }
    if (isHigh) {
      out.push({ index: i, time: candles[i].time, price: candles[i].high, type: 'high' });
    } else if (isLow) {
      out.push({ index: i, time: candles[i].time, price: candles[i].low, type: 'low' });
    }
  }
  return out;
}

// ─────────────────────────────────────────────────────────────
// Market structure: BOS (Break of Structure) / CHoCH (Change of Character)
// Close-based breaks of the most recent confirmed swing high/low.
// ─────────────────────────────────────────────────────────────
export function detectStructure(candles, swings, pivotLen = 3) {
  const n = candles.length;
  const events = [];
  let trend = 0; // 1 = bullish, -1 = bearish, 0 = none yet
  let activeHigh = null;
  let activeLow = null;
  let si = 0;

  for (let i = 0; i < n; i++) {
    // A swing pivot at index p is only confirmed once bar p + pivotLen closes.
    while (si < swings.length && swings[si].index + pivotLen <= i) {
      const sw = swings[si++];
      if (sw.type === 'high') activeHigh = sw;
      else activeLow = sw;
    }
    const c = candles[i];

    if (activeHigh && c.close > activeHigh.price) {
      const type = trend === -1 ? 'CHoCH' : 'BOS';
      events.push({
        type, dir: 'bull', index: i, time: c.time,
        price: activeHigh.price, swingIndex: activeHigh.index,
        swingTime: activeHigh.time, close: c.close,
      });
      trend = 1;
      activeHigh = null;
    }
    if (activeLow && c.close < activeLow.price) {
      const type = trend === 1 ? 'CHoCH' : 'BOS';
      events.push({
        type, dir: 'bear', index: i, time: c.time,
        price: activeLow.price, swingIndex: activeLow.index,
        swingTime: activeLow.time, close: c.close,
      });
      trend = -1;
      activeLow = null;
    }
  }
  return { events, trend };
}

// ─────────────────────────────────────────────────────────────
// Fair Value Gap (3-candle imbalance) + mitigation tracking
// ─────────────────────────────────────────────────────────────
export function detectFVG(candles, atr, opts = {}) {
  const { fvgMinAtr = ICT_DEFAULTS.fvgMinAtr } = opts;
  const n = candles.length;
  const out = [];

  for (let i = 2; i < n; i++) {
    const a = candles[i - 2];
    const c = candles[i];
    const minGap = (atr[i] || 0) * fvgMinAtr;
    if (c.low > a.high && c.low - a.high >= minGap) {
      out.push({
        dir: 'bull', index: i, startIndex: i - 2, time: c.time,
        top: c.low, bottom: a.high,
        gap: c.low - a.high, gapPct: ((c.low - a.high) / a.high) * 100,
      });
    } else if (c.high < a.low && a.low - c.high >= minGap) {
      out.push({
        dir: 'bear', index: i, startIndex: i - 2, time: c.time,
        top: a.low, bottom: c.high,
        gap: a.low - c.high, gapPct: ((a.low - c.high) / a.low) * 100,
      });
    }
  }

  for (const f of out) {
    f.touchedIndex = null;
    f.filledIndex = null;
    for (let j = f.index + 1; j < n; j++) {
      const cj = candles[j];
      if (f.dir === 'bull') {
        if (cj.low <= f.bottom) { f.filledIndex = j; break; }
        if (f.touchedIndex === null && cj.low <= f.top) f.touchedIndex = j;
      } else {
        if (cj.high >= f.top) { f.filledIndex = j; break; }
        if (f.touchedIndex === null && cj.high >= f.bottom) f.touchedIndex = j;
      }
    }
    f.state = f.filledIndex !== null ? 'filled' : f.touchedIndex !== null ? 'partial' : 'fresh';
    f.mitigated = f.filledIndex !== null;
  }
  return out;
}

// ─────────────────────────────────────────────────────────────
// Order Blocks: the last opposite candle before a structure break,
// i.e. the origin of the displacement leg that broke structure.
// ─────────────────────────────────────────────────────────────
export function detectOrderBlocks(candles, events, atr, opts = {}) {
  const { obLookback = ICT_DEFAULTS.obLookback } = opts;
  const n = candles.length;
  const seen = new Set();
  const out = [];

  for (const ev of events) {
    const b = ev.index;
    const wantBearish = ev.dir === 'bull'; // for a bullish break, the OB is the last down candle
    let j = -1;
    for (let k = b - 1; k >= Math.max(0, b - obLookback); k--) {
      const c = candles[k];
      const opposite = wantBearish ? c.close < c.open : c.close > c.open;
      if (opposite) { j = k; break; }
    }
    if (j < 0) continue;
    const key = `${ev.dir}:${j}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const c = candles[j];
    const ob = {
      dir: ev.dir, index: j, time: c.time,
      top: c.high, bottom: c.low, mid: (c.high + c.low) / 2,
      eventIndex: b, eventType: ev.type, eventTime: ev.time, eventPrice: ev.price,
      touchedIndex: null, invalidatedIndex: null,
    };
    for (let k = j + 1; k < n; k++) {
      const ck = candles[k];
      if (ob.dir === 'bull') {
        if (ck.close < ob.bottom) { ob.invalidatedIndex = k; break; }
        if (ob.touchedIndex === null && ck.low <= ob.top) ob.touchedIndex = k;
      } else {
        if (ck.close > ob.top) { ob.invalidatedIndex = k; break; }
        if (ob.touchedIndex === null && ck.high >= ob.bottom) ob.touchedIndex = k;
      }
    }
    ob.state = ob.invalidatedIndex !== null ? 'invalidated' : ob.touchedIndex !== null ? 'touched' : 'fresh';
    out.push(ob);
  }
  return out;
}

// ─────────────────────────────────────────────────────────────
// Liquidity: equal highs / equal lows (EQH / EQL) and unbroken swing highs/lows
// ─────────────────────────────────────────────────────────────
export function detectLiquidity(candles, swings, atr, opts = {}) {
  const { eqTolPct = ICT_DEFAULTS.eqTolPct, liqMax = ICT_DEFAULTS.liqMax } = opts;
  const n = candles.length;
  const lastClose = candles[n - 1].close;

  const cluster = (points) => {
    const clusters = [];
    for (const p of points) {
      let hit = null;
      for (const cl of clusters) {
        if (Math.abs(p.price - cl.mean) <= cl.mean * (eqTolPct / 100)) { hit = cl; break; }
      }
      if (hit) {
        hit.points.push(p);
        hit.mean = hit.points.reduce((s, q) => s + q.price, 0) / hit.points.length;
      } else {
        clusters.push({ mean: p.price, points: [p] });
      }
    }
    return clusters;
  };

  const side = (points, type) => {
    const res = [];
    for (const cl of cluster(points)) {
      const prices = cl.points.map((p) => p.price);
      const price = type === 'BSL' ? Math.max(...prices) : Math.min(...prices);
      const lastIdx = Math.max(...cl.points.map((p) => p.index));
      let swept = false;
      let sweepIndex = null;
      for (let k = lastIdx + 1; k < n; k++) {
        // a sweep is a trade *through* the level (strict), not a mere touch
        const hit = type === 'BSL' ? candles[k].high > price : candles[k].low < price;
        if (hit) { swept = true; sweepIndex = k; break; }
      }
      const count = cl.points.length;
      const isEq = count >= 2;
      if (!isEq) {
        if (swept) continue;
        if (type === 'BSL' && price <= lastClose) continue;
        if (type === 'SSL' && price >= lastClose) continue;
      }
      res.push({
        type,
        kind: isEq ? (type === 'BSL' ? 'EQH' : 'EQL') : 'SWING',
        price: round(price, 6),
        count,
        indices: cl.points.map((p) => p.index),
        swept, sweepIndex,
        strength: count,
        distancePct: ((price - lastClose) / lastClose) * 100,
      });
    }
    res.sort((a, b) => (Number(a.swept) - Number(b.swept)) || (Math.abs(a.price - lastClose) - Math.abs(b.price - lastClose)));
    return res.slice(0, liqMax);
  };

  return [
    ...side(swings.filter((s) => s.type === 'high'), 'BSL'),
    ...side(swings.filter((s) => s.type === 'low'), 'SSL'),
  ];
}

// ─────────────────────────────────────────────────────────────
// Support / Resistance key levels (swing clusters with 2+ touches)
// ─────────────────────────────────────────────────────────────
export function detectSR(candles, swings, opts = {}) {
  const { srTolPct = ICT_DEFAULTS.srTolPct, srMax = ICT_DEFAULTS.srMax } = opts;
  const lastClose = candles[candles.length - 1].close;
  const clusters = [];

  for (const s of swings) {
    let hit = null;
    for (const cl of clusters) {
      if (Math.abs(s.price - cl.mean) <= cl.mean * (srTolPct / 100)) { hit = cl; break; }
    }
    if (hit) {
      hit.points.push(s);
      hit.mean = hit.points.reduce((a, q) => a + q.price, 0) / hit.points.length;
    } else {
      clusters.push({ mean: s.price, points: [s] });
    }
  }

  const levels = clusters
    .filter((cl) => cl.points.length >= 2)
    .filter((cl) => Math.abs(cl.mean - lastClose) / lastClose <= 0.25)
    .map((cl) => {
      const highs = cl.points.filter((p) => p.type === 'high').length;
      const lows = cl.points.length - highs;
      return {
        price: round(cl.mean, 6),
        touches: cl.points.length,
        highs, lows,
        type: highs && lows ? 'flip' : highs ? 'resistance' : 'support',
        lastIndex: Math.max(...cl.points.map((p) => p.index)),
        distancePct: ((cl.mean - lastClose) / lastClose) * 100,
      };
    });

  levels.sort((a, b) => (b.touches - a.touches) || (Math.abs(a.price - lastClose) - Math.abs(b.price - lastClose)));
  return levels.slice(0, srMax);
}

// ─────────────────────────────────────────────────────────────
// Trade Idea: Entry / SL / TP1 / TP2 from the detected structure,
// order block or FVG zone and liquidity targets.
// ─────────────────────────────────────────────────────────────
export function generateTradeIdea(candles, ctx, opts = {}) {
  const n = candles.length;
  const last = candles[n - 1];
  const price = last.close;
  const atr = ctx.atr[n - 1] || price * 0.004;
  const intervalLabel = opts.intervalLabel || ICT_DEFAULTS.intervalLabel;
  const events = ctx.structure?.events || [];
  const lastEvent = events[events.length - 1] || null;
  const trend = ctx.structure?.trend ?? 0;

  let bias = 'long';
  if (trend === -1) bias = 'short';
  else if (trend === 1) bias = 'long';
  else bias = price >= candles[Math.max(0, n - 32)].close ? 'long' : 'short';

  const dir = opts.forceDirection === 'long' || opts.forceDirection === 'short' ? opts.forceDirection : bias;
  const isLong = dir === 'long';
  const buffer = Math.max(atr * 0.25, price * 0.0012);

  const activeObs = (ctx.orderBlocks || []).filter((o) => o.state !== 'invalidated');
  const openFvgs = (ctx.fvgs || []).filter((f) => f.state !== 'filled');

  const zones = [];
  const wantDir = isLong ? 'bull' : 'bear';
  for (const o of activeObs) {
    if (o.dir === wantDir) zones.push({ type: 'OB', top: o.top, bottom: o.bottom, index: o.index, time: o.time, state: o.state });
  }
  for (const f of openFvgs) {
    if (f.dir === wantDir) zones.push({ type: 'FVG', top: f.top, bottom: f.bottom, index: f.index, time: f.time, state: f.state });
  }

  let zone = null;
  let entry = null;
  let stop = null;
  let entryMode = 'fallback';

  if (isLong) {
    // Zones at or below the current price; a zone that contains price comes first.
    const usable = zones.filter((z) => z.bottom <= price).sort((a, b) => b.top - a.top);
    zone = usable[0] || null;
    if (zone) {
      if (zone.top >= price) { entry = price; entryMode = 'market'; }
      else { entry = zone.top; entryMode = 'limit'; }
      stop = zone.bottom - buffer;
    } else {
      entry = price;
      entryMode = 'market';
      const lows = (ctx.swings || []).filter((s) => s.type === 'low' && s.price < price).sort((a, b) => b.price - a.price);
      let baseStop;
      if (lows.length) baseStop = lows[0].price;
      else baseStop = Math.min(...candles.slice(-10).map((c) => c.low));
      stop = Math.min(baseStop, entry - price * 0.003) - buffer;
    }
    // never let risk collapse to zero
    const minRisk = Math.max(price * 0.0015, atr * 0.4);
    if (entry - stop < minRisk) stop = entry - minRisk;
  } else {
    const usable = zones.filter((z) => z.top >= price).sort((a, b) => a.bottom - b.bottom);
    zone = usable[0] || null;
    if (zone) {
      if (zone.bottom <= price) { entry = price; entryMode = 'market'; }
      else { entry = zone.bottom; entryMode = 'limit'; }
      stop = zone.top + buffer;
    } else {
      entry = price;
      entryMode = 'market';
      const highs = (ctx.swings || []).filter((s) => s.type === 'high' && s.price > price).sort((a, b) => a.price - b.price);
      let baseStop;
      if (highs.length) baseStop = highs[0].price;
      else baseStop = Math.max(...candles.slice(-10).map((c) => c.high));
      stop = Math.max(baseStop, entry + price * 0.003) + buffer;
    }
    const minRisk = Math.max(price * 0.0015, atr * 0.4);
    if (stop - entry < minRisk) stop = entry + minRisk;
  }

  const risk = isLong ? entry - stop : stop - entry;

  const liq = (ctx.liquidity || []).filter((l) => !l.swept);
  let t1 = null;
  let t2 = null;
  if (isLong) {
    const up = liq.filter((l) => l.type === 'BSL' && l.price > entry + risk * 1.1).sort((a, b) => a.price - b.price);
    t1 = up.find((l) => (l.price - entry) / risk <= 4.2) || null;
    if (t1) t2 = up.find((l) => l.price >= t1.price + risk * 0.8 && (l.price - entry) / risk <= 8) || null;
  } else {
    const dn = liq.filter((l) => l.type === 'SSL' && l.price < entry - risk * 1.1).sort((a, b) => b.price - a.price);
    t1 = dn.find((l) => (entry - l.price) / risk <= 4.2) || null;
    if (t1) t2 = dn.find((l) => l.price <= t1.price - risk * 0.8 && (entry - l.price) / risk <= 8) || null;
  }

  const tp1 = t1 ? t1.price : isLong ? entry + risk * 1.5 : entry - risk * 1.5;
  const tp2 = t2 ? t2.price : isLong ? Math.max(entry + risk * 2.5, tp1 + risk * 0.5) : Math.min(entry - risk * 2.5, tp1 - risk * 0.5);

  const rr1 = isLong ? (tp1 - entry) / risk : (entry - tp1) / risk;
  const rr2 = isLong ? (tp2 - entry) / risk : (entry - tp2) / risk;

  // Confidence: deterministic heuristic on confluence.
  let confidence = 48;
  if (zone) confidence += zone.type === 'OB' ? 14 : 10;
  if (zone && zone.state === 'fresh') confidence += 10;
  if (zone && zone.state === 'partial') confidence -= 4;
  if (zone && zone.state === 'touched') confidence -= 4;
  if (bias === dir) confidence += 12; else confidence -= 14;
  if (t1) confidence += 8;
  if (rr2 >= 2) confidence += 5;
  if (lastEvent && ((lastEvent.dir === 'bull') === isLong)) confidence += 4;
  if (opts.forceDirection) confidence -= 4;
  confidence = Math.round(clamp(confidence, 15, 92));

  const reasons = [];
  const trendTxt = trend === 1 ? '상승' : trend === -1 ? '하락' : '중립';
  if (lastEvent) {
    reasons.push(`구조: ${trendTxt} 추세 · 마지막 ${lastEvent.type} ${lastEvent.dir === 'bull' ? '▲' : '▼'} ${fmtKst(lastEvent.time)} ${fmtPrice(lastEvent.price)} ${lastEvent.dir === 'bull' ? '상향' : '하향'} 돌파`);
  } else {
    reasons.push(`구조: 뚜렷한 BOS/CHoCH 없음 · 최근 흐름 ${bias === 'long' ? '상승' : '하락'} 편향`);
  }
  if (zone) {
    const zname = zone.type === 'OB' ? (isLong ? 'Bull OB' : 'Bear OB') : (isLong ? 'Bull FVG' : 'Bear FVG');
    reasons.push(`${isLong ? '수요' : '공급'} 구역: ${zname} ${fmtPrice(zone.bottom)} – ${fmtPrice(zone.top)} (${zone.state === 'fresh' ? '미터치' : '일부 터치'})`);
    reasons.push(`진입: ${fmtPrice(entry)} (${entryMode === 'market' ? '현재가 진입' : isLong ? '구역 상단 리테스트 지정가' : '구역 하단 리테스트 지정가'})`);
  } else {
    reasons.push(`${isLong ? '수요' : '공급'} 구역 없음 → 현재가 ${fmtPrice(entry)} 기준 ${isLong ? '스윙 저점' : '스윙 고점'} 손절`);
  }
  reasons.push(`손절: ${fmtPrice(stop)} (${zone ? (isLong ? '구역 하단' : '구역 상단') : '스윙'} ± ATR 버퍼 ${fmtPrice(buffer)})`);
  reasons.push(`목표: TP1 ${fmtPrice(tp1)} ${t1 ? `(${t1.type} ${t1.kind})` : '(측정 1.5R)'} · TP2 ${fmtPrice(tp2)} ${t2 ? `(${t2.type} ${t2.kind})` : '(확장 목표)'}`);
  reasons.push(`무효: ${intervalLabel}가 ${fmtPrice(stop)} ${isLong ? '아래' : '위'}로 마감하면 셋업 폐기`);
  if (opts.forceDirection && opts.forceDirection !== bias) {
    reasons.push(`방향 지정: ${isLong ? '롱' : '숏'} 강제 — 현재 추세(${bias === 'long' ? '상승' : '하락'})와 역방향`);
  }

  return {
    dir, bias, forced: Boolean(opts.forceDirection),
    entry: round(entry, 6), stop: round(stop, 6), tp1: round(tp1, 6), tp2: round(tp2, 6),
    risk: round(risk, 6), rr1: round(rr1, 3), rr2: round(rr2, 3),
    riskPct: round((risk / price) * 100, 3),
    reward1Pct: round(((isLong ? tp1 - entry : entry - tp1) / price) * 100, 3),
    reward2Pct: round(((isLong ? tp2 - entry : entry - tp2) / price) * 100, 3),
    entryMode, confidence,
    zone: zone ? { type: zone.type, top: zone.top, bottom: zone.bottom, index: zone.index, time: zone.time, state: zone.state } : null,
    targets: {
      tp1: t1 ? { price: t1.price, type: t1.type, kind: t1.kind, count: t1.count } : null,
      tp2: t2 ? { price: t2.price, type: t2.type, kind: t2.kind, count: t2.count } : null,
    },
    reasons,
    invalidation: reasons[reasons.length - 1],
    time: last.time, price: round(price, 6), intervalLabel,
  };
}

// ─────────────────────────────────────────────────────────────
// One-call analysis
// ─────────────────────────────────────────────────────────────
export function analyze(candles, options = {}) {
  if (!Array.isArray(candles) || candles.length < 30) {
    throw new Error('analyze(): need at least 30 candles');
  }
  const opts = { ...ICT_DEFAULTS, ...options };
  const atr = computeATR(candles, 14);
  const swings = findSwings(candles, opts.pivotLen);
  const structure = detectStructure(candles, swings, opts.pivotLen);
  const fvgs = detectFVG(candles, atr, opts);
  const orderBlocks = detectOrderBlocks(candles, structure.events, atr, opts);
  const liquidity = detectLiquidity(candles, swings, atr, opts);
  const levels = detectSR(candles, swings, opts);
  const ctx = { structure, fvgs, orderBlocks, liquidity, swings, atr };
  const tradeIdea = generateTradeIdea(candles, ctx, {
    intervalLabel: opts.intervalLabel,
    forceDirection: options.forceDirection || null,
  });

  const last = candles[candles.length - 1];
  const openFvgs = fvgs.filter((f) => f.state !== 'filled');
  const activeObs = orderBlocks.filter((o) => o.state !== 'invalidated');

  return {
    opts,
    count: candles.length,
    lastPrice: last.close,
    lastTime: last.time,
    atr: round(atr[atr.length - 1], 6),
    swings,
    structure: structure.events,
    trend: structure.trend,
    fvgs,
    openFvgs,
    orderBlocks,
    activeObs,
    liquidity,
    levels,
    tradeIdea,
  };
}
