// TradingView Lightweight Charts wrapper + HTML5 canvas overlay.
// The overlay is redrawn on every visible-range change / resize and draws the
// ICT layers (FVG, Order Block, BOS/CHoCH, Liquidity, S/R, Trade Idea) aligned
// to the chart's price/time coordinates.

import { fmtPrice, fmtKst, priceDecimals } from './engine/ict.js';

const FONT = "'Inter', 'Noto Sans KR', 'Noto Sans CJK KR', system-ui, sans-serif";

export const COLORS = {
  bull: '#00d084',
  bear: '#f6465d',
  bos: '#f5a524',
  choch: '#38bdf8',
  bsl: '#ff9f43',
  ssl: '#5b9dff',
  sr: '#94a3b8',
  entry: '#38bdf8',
};

// ── low level canvas helpers ────────────────────────────────────

function rr(ctx, x, y, w, h, r) {
  const rad = Math.max(0, Math.min(r, Math.abs(w) / 2, Math.abs(h) / 2));
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

function pill(ctx, text, x, y, opts = {}) {
  const { fg = '#e8edf5', bg = 'rgba(11,14,17,0.86)', border = null, align = 'left', font = `700 9px ${FONT}`, padX = 4, h = 15 } = opts;
  ctx.font = font;
  ctx.textBaseline = 'middle';
  const tw = ctx.measureText(String(text)).width;
  const w = tw + padX * 2;
  const bx = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
  const by = y - h / 2;
  rr(ctx, bx, by, w, h, 4);
  ctx.fillStyle = bg;
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.fillStyle = fg;
  ctx.textAlign = 'left';
  ctx.fillText(String(text), bx + padX, y + 0.5);
  return { x: bx, y: by, w, h };
}

function hline(ctx, x1, x2, y, color, dash = [], width = 1) {
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.setLineDash([]);
}

// ── layer drawing ───────────────────────────────────────────────

function drawIdea(ctx, g, idea, chips) {
  const n = g.candles.length;
  const zoneIdx = idea.zone ? idea.zone.index : Math.max(0, n - 14);
  let x1 = g.xOf(zoneIdx);
  if (x1 == null) x1 = 0;
  x1 = Math.max(0, Math.min(x1, g.paneRight - 30));
  const right = g.paneRight;
  const yE = g.yOf(idea.entry);
  const yS = g.yOf(idea.stop);
  const yT1 = g.yOf(idea.tp1);
  const yT2 = g.yOf(idea.tp2);
  if ([yE, yS, yT1, yT2].some((v) => v == null)) return;
  const isLong = idea.dir === 'long';

  const topEdge = Math.min(yE, yT2);
  const botEdge = Math.max(yE, yT2);
  ctx.fillStyle = 'rgba(0,208,132,0.065)';
  ctx.fillRect(x1, topEdge, right - x1, botEdge - topEdge);
  ctx.fillStyle = 'rgba(246,70,93,0.10)';
  ctx.fillRect(x1, Math.min(yE, yS), right - x1, Math.abs(yS - yE));

  hline(ctx, x1, right, yT2, COLORS.bull, [5, 3], 1.1);
  hline(ctx, x1, right, yT1, COLORS.bull, [2, 3], 1);
  hline(ctx, x1, right, yS, COLORS.bear, [4, 3], 1.2);
  hline(ctx, x1, right, yE, COLORS.entry, [], 1.5);

  ctx.strokeStyle = 'rgba(255,255,255,0.20)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(x1 + 0.5, Math.min(yS, yT2));
  ctx.lineTo(x1 + 0.5, Math.max(yS, yT2));
  ctx.stroke();

  chips.push({ y: yE, text: `진입 ${fmtPrice(idea.entry)}`, color: '#7dd3fc', bg: 'rgba(9,14,20,0.92)', border: 'rgba(56,189,248,0.7)' });
  chips.push({ y: yS, text: `SL ${fmtPrice(idea.stop)}`, color: '#ff9aa8', bg: 'rgba(20,9,12,0.92)', border: 'rgba(246,70,93,0.65)' });
  chips.push({ y: yT1, text: `TP1 ${fmtPrice(idea.tp1)} · ${idea.rr1.toFixed(2)}R`, color: '#7ef0c2', bg: 'rgba(7,18,14,0.92)', border: 'rgba(0,208,132,0.6)' });
  chips.push({ y: yT2, text: `TP2 ${fmtPrice(idea.tp2)} · ${idea.rr2.toFixed(2)}R`, color: '#7ef0c2', bg: 'rgba(7,18,14,0.92)', border: 'rgba(0,208,132,0.6)' });
}

function drawFvg(ctx, g, f, withLabel) {
  const x1 = g.xOf(f.startIndex);
  const yT = g.yOf(f.top);
  const yB = g.yOf(f.bottom);
  if (x1 == null || yT == null || yB == null) return;
  if (yB < 0 || yT > g.paneBottom || x1 > g.paneRight) return;
  const x0 = Math.max(x1, 0);
  const hgt = yB - yT;
  if (hgt < 1) return;
  const bull = f.dir === 'bull';
  const partial = f.state === 'partial';
  ctx.fillStyle = bull
    ? `rgba(0,208,132,${partial ? 0.055 : 0.105})`
    : `rgba(246,70,93,${partial ? 0.05 : 0.095})`;
  ctx.fillRect(x0, yT, g.paneRight - x0, hgt);
  ctx.strokeStyle = bull
    ? `rgba(0,208,132,${partial ? 0.32 : 0.55})`
    : `rgba(246,70,93,${partial ? 0.3 : 0.5})`;
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.strokeRect(x0 + 0.5, yT + 0.5, Math.max(0, g.paneRight - x0 - 1), Math.max(0, hgt - 1));
  ctx.setLineDash([]);
  if (withLabel && hgt >= 11 && g.paneRight - x0 > 165) {
    pill(ctx, partial ? 'FVG · 일부' : `FVG${bull ? ' ▲' : ' ▼'}`, x0 + 4, yT + 8, {
      fg: bull ? '#6ee7b7' : '#ffa3b0', bg: 'rgba(9,12,16,0.72)', h: 14, padX: 4,
    });
  }
}

function drawOb(ctx, g, ob, withLabel) {
  const x1 = g.xOf(ob.index);
  const yT = g.yOf(ob.top);
  const yB = g.yOf(ob.bottom);
  if (x1 == null || yT == null || yB == null) return;
  if (yB < 0 || yT > g.paneBottom || x1 > g.paneRight) return;
  const x0 = Math.max(x1, 0);
  const hgt = yB - yT;
  if (hgt < 1) return;
  const bull = ob.dir === 'bull';
  ctx.fillStyle = bull ? 'rgba(0,208,132,0.15)' : 'rgba(246,70,93,0.15)';
  ctx.fillRect(x0, yT, g.paneRight - x0, hgt);
  ctx.strokeStyle = bull ? 'rgba(0,208,132,0.75)' : 'rgba(246,70,93,0.75)';
  ctx.lineWidth = 1;
  ctx.setLineDash([]);
  ctx.strokeRect(x0 + 0.5, yT + 0.5, Math.max(0, g.paneRight - x0 - 1), Math.max(0, hgt - 1));
  ctx.fillStyle = bull ? 'rgba(0,208,132,0.95)' : 'rgba(246,70,93,0.95)';
  ctx.fillRect(x0, yT, 2, hgt);
  if (withLabel && hgt >= 11 && g.paneRight - x0 > 200) {
    pill(ctx, `${bull ? 'Bull' : 'Bear'} OB${ob.state === 'touched' ? ' · 터치' : ''}`, x0 + 5, yB - 8, {
      fg: bull ? '#5fe3b0' : '#ff8a9a', bg: 'rgba(9,12,16,0.78)',
      border: bull ? 'rgba(0,208,132,0.45)' : 'rgba(246,70,93,0.45)', h: 14, padX: 4,
    });
  }
}

function drawStructure(ctx, g, ev) {
  const x1 = g.xOf(ev.swingIndex);
  const x2 = g.xOf(ev.index);
  const y = g.yOf(ev.price);
  if (x1 == null || x2 == null || y == null) return;
  if (x2 < -30 || x2 > g.paneRight + 30) return;
  if (y < -10 || y > g.paneBottom + 10) return;
  const col = ev.type === 'CHoCH' ? COLORS.choch : COLORS.bos;
  ctx.strokeStyle = col;
  ctx.lineWidth = 1.1;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.moveTo(Math.max(x1, 0), y);
  ctx.lineTo(x2, y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(x2, y - 4);
  ctx.lineTo(x2, y + 4);
  ctx.stroke();
  const text = `${ev.type}${ev.dir === 'bull' ? ' ▲' : ' ▼'}`;
  const labelY = ev.dir === 'bull' ? Math.max(10, y - 11) : Math.min(g.paneBottom - 10, y + 11);
  if (x2 < 14) return; // break point is at the clipped left edge — skip the tag
  const opts = { fg: col, bg: 'rgba(11,14,17,0.88)', border: col + '66', h: 15, font: `800 9px ${FONT}`, padX: 4 };
  if (x2 + 64 > g.paneRight) {
    // keep the tag clear of the right-hand price chips
    pill(ctx, text, Math.max(4, x2 - 4), labelY, { ...opts, align: 'right' });
  } else {
    pill(ctx, text, x2 + 4, labelY, opts);
  }
}

function drawLiquidity(ctx, g, l, chips, skipChip = false) {
  const y = g.yOf(l.price);
  if (y == null || y < 0 || y > g.paneBottom) return;
  const x1 = g.xOf(l.indices[0]) ?? 0;
  if (x1 > g.paneRight) return;
  const col = l.type === 'BSL' ? COLORS.bsl : COLORS.ssl;
  ctx.strokeStyle = col;
  ctx.lineWidth = 1;
  ctx.setLineDash([1.5, 3.5]);
  ctx.beginPath();
  ctx.moveTo(Math.max(x1, 0), y);
  ctx.lineTo(g.paneRight, y);
  ctx.stroke();
  ctx.setLineDash([]);
  if (skipChip) return;
  const label = l.kind === 'SWING' ? l.type : `${l.kind} · ${l.type} ×${l.count}`;
  chips.push({ y, text: `${label} ${fmtPrice(l.price)}`, color: col, bg: 'rgba(11,14,17,0.88)', border: col + '66' });
}

function drawSR(ctx, g, l) {
  const y = g.yOf(l.price);
  if (y == null || y < 0 || y > g.paneBottom) return;
  const x1 = g.xOf(Math.max(0, l.lastIndex - 70)) ?? 0;
  ctx.strokeStyle = 'rgba(148,163,184,0.32)';
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.moveTo(Math.max(x1, 0), y);
  ctx.lineTo(g.paneRight, y);
  ctx.stroke();
  ctx.setLineDash([]);
  const tag = l.type === 'resistance' ? 'R' : l.type === 'support' ? 'S' : 'S/R';
  pill(ctx, `${tag} ×${l.touches}`, 4, Math.max(9, y - 9), {
    fg: '#cbd5e1', bg: 'rgba(11,14,17,0.72)', h: 14, font: `700 9px ${FONT}`, padX: 4,
  });
}

function drawChips(ctx, g, chips) {
  if (!chips.length) return;
  const H = 15;
  const sorted = [...chips].sort((a, b) => a.y - b.y);
  const placed = [];
  let last = -Infinity;
  for (const c of sorted) {
    const yy = Math.max(c.y, last + H + 2);
    placed.push({ ...c, yy });
    last = yy;
  }
  const maxY = g.paneBottom - H / 2 - 2;
  if (placed.length && placed[placed.length - 1].yy > maxY) {
    let limit = maxY;
    for (let i = placed.length - 1; i >= 0; i--) {
      placed[i].yy = Math.min(placed[i].yy, limit);
      limit = placed[i].yy - H - 2;
    }
  }
  for (const c of placed) {
    if (c.yy < H / 2) continue;
    pill(ctx, c.text, g.paneRight - 3, c.yy, {
      align: 'right', fg: c.color, bg: c.bg, border: c.border, h: H, font: `700 9.5px ${FONT}`, padX: 5,
    });
  }
}

// ── ChartView ───────────────────────────────────────────────────

export class ChartView {
  constructor(container, canvas) {
    if (!window.LightweightCharts) throw new Error('LightweightCharts not loaded');
    const LC = window.LightweightCharts;
    this.LC = LC;
    this.container = container;
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.candles = [];
    this.analysis = null;
    this.layers = { structure: true, fvg: true, ob: true, liquidity: true, sr: false, idea: true };
    this.w = 0;
    this.h = 0;
    this.dpr = 1;

    this.chart = LC.createChart(container, {
      width: Math.max(300, container.clientWidth || 600),
      height: Math.max(240, container.clientHeight || 400),
      layout: {
        background: { type: 'solid', color: '#0b0e11' },
        textColor: '#7d8a9c',
        fontSize: 11,
        fontFamily: FONT,
      },
      grid: {
        vertLines: { color: 'rgba(255,255,255,0.035)' },
        horzLines: { color: 'rgba(255,255,255,0.035)' },
      },
      rightPriceScale: {
        borderColor: 'rgba(255,255,255,0.07)',
        scaleMargins: { top: 0.07, bottom: 0.2 },
      },
      timeScale: {
        borderColor: 'rgba(255,255,255,0.07)',
        timeVisible: true,
        secondsVisible: false,
        rightOffset: 6,
        barSpacing: 7,
        minBarSpacing: 1.5,
      },
      crosshair: {
        mode: LC.CrosshairMode.Normal,
        vertLine: { color: 'rgba(148,163,184,0.35)', width: 1, style: LC.LineStyle.Dashed, labelBackgroundColor: '#1c2531' },
        horzLine: { color: 'rgba(148,163,184,0.35)', width: 1, style: LC.LineStyle.Dashed, labelBackgroundColor: '#1c2531' },
      },
      handleScroll: { mouseWheel: true, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { axisPressedMouseMove: true, mouseWheel: true, pinch: true },
      localization: {
        locale: 'ko-KR',
        priceFormatter: (p) => fmtPrice(p),
        timeFormatter: (t) => (typeof t === 'number' ? `${fmtKst(t, true)}` : ''),
      },
    });

    this.candleSeries = this.chart.addCandlestickSeries({
      upColor: COLORS.bull,
      downColor: COLORS.bear,
      borderUpColor: COLORS.bull,
      borderDownColor: COLORS.bear,
      wickUpColor: 'rgba(0,208,132,0.85)',
      wickDownColor: 'rgba(246,70,93,0.85)',
      priceLineVisible: true,
      priceLineColor: 'rgba(148,163,184,0.5)',
      lastValueVisible: true,
    });
    this.volumeSeries = this.chart.addHistogramSeries({
      priceScaleId: 'vol',
      priceFormat: { type: 'volume' },
      lastValueVisible: false,
      priceLineVisible: false,
    });
    this.chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.84, bottom: 0 }, visible: false });

    this.ro = new ResizeObserver(() => this.layout());
    this.ro.observe(container);
    this.chart.timeScale().subscribeVisibleLogicalRangeChange(() => this.draw());
    this._onWinResize = () => this.layout();
    window.addEventListener('resize', this._onWinResize);
    this.layout();
  }

  priceScaleWidth() {
    try {
      const w = this.chart.priceScale('right').width?.();
      if (typeof w === 'number' && w > 0) return w;
    } catch { /* ignore */ }
    return 62;
  }

  layout() {
    const w = Math.round(this.container.clientWidth);
    const h = Math.round(this.container.clientHeight);
    if (!w || !h) return;
    this.chart.applyOptions({ width: w, height: h });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = w;
    this.h = h;
    this.dpr = dpr;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.draw();
  }

  setCandles(candles) {
    this.candles = candles;
    const last = candles[candles.length - 1];
    const pd = priceDecimals(last.close);
    this.candleSeries.applyOptions({
      priceFormat: { type: 'price', precision: pd, minMove: 1 / 10 ** pd },
    });
    this.candleSeries.setData(candles.map((c) => ({ time: c.time, open: c.open, high: c.high, low: c.low, close: c.close })));
    this.volumeSeries.setData(candles.map((c) => ({
      time: c.time,
      value: c.volume || 0,
      color: c.close >= c.open ? 'rgba(0,208,132,0.22)' : 'rgba(246,70,93,0.22)',
    })));

    // Show the most recent part of the series with room on the right for labels.
    const n = candles.length;
    const bars = Math.max(46, Math.round((this.container.clientWidth || 800) / 7.5));
    const to = n - 1 + 5;
    const from = Math.max(0, to - bars);
    try {
      this.chart.timeScale().setVisibleLogicalRange({ from, to });
    } catch {
      this.chart.timeScale().fitContent();
    }
    this.draw();
  }

  setAnalysis(analysis) {
    this.analysis = analysis;
    this.draw();
  }

  setLayers(layers) {
    this.layers = { ...this.layers, ...layers };
    this.draw();
  }

  showAll() {
    try { this.chart.timeScale().fitContent(); } catch { /* ignore */ }
  }

  draw() {
    const ctx = this.ctx;
    if (!ctx || !this.w || !this.h) return;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.w, this.h);
    const a = this.analysis;
    const candles = this.candles;
    if (!a || !candles.length) return;

    const ts = this.chart.timeScale();
    const rightW = this.priceScaleWidth();
    const timeH = (() => { try { const t = ts.height?.(); return typeof t === 'number' && t > 0 ? t : 26; } catch { return 26; } })();
    const paneRight = Math.max(120, this.w - rightW - 1);
    const paneBottom = Math.max(80, this.h - timeH - 1);
    const g = {
      xOf: (i) => ts.logicalToCoordinate(i),
      yOf: (p) => this.candleSeries.priceToCoordinate(p),
      paneRight, paneBottom, w: this.w, h: this.h, candles,
    };
    const small = this.w < 560;
    const L = this.layers;
    const chips = [];

    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, paneRight, paneBottom);
    ctx.clip();

    if (L.idea && a.tradeIdea) drawIdea(ctx, g, a.tradeIdea, chips);
    const lastClose = candles[candles.length - 1].close;
    const range = (a.atr || lastClose * 0.005) * (small ? 5 : 6);
    const near = (top, bottom) => Math.abs((top + bottom) / 2 - lastClose) <= range;

    if (L.fvg) {
      const list = a.openFvgs.filter((f) => near(f.top, f.bottom)).slice(small ? -4 : -7);
      list.forEach((f, idx) => drawFvg(ctx, g, f, idx >= list.length - 2));
    }

    if (L.ob) {
      const active = a.activeObs.filter((o) => near(o.top, o.bottom));
      const bulls = active.filter((o) => o.dir === 'bull').slice(small ? -1 : -2);
      const bears = active.filter((o) => o.dir === 'bear').slice(small ? -1 : -2);
      const lastBull = bulls[bulls.length - 1];
      const lastBear = bears[bears.length - 1];
      [...bulls, ...bears].forEach((o) => drawOb(ctx, g, o, o === lastBull || o === lastBear));
    }

    if (L.sr) {
      a.levels.slice(0, small ? 4 : 6).forEach((l) => drawSR(ctx, g, l));
    }

    if (L.liquidity) {
      const live = a.liquidity.filter((l) => !l.swept);
      const bsl = live.filter((l) => l.type === 'BSL').slice(0, small ? 2 : 3);
      const ssl = live.filter((l) => l.type === 'SSL').slice(0, small ? 2 : 3);
      const idea = L.idea && a.tradeIdea ? a.tradeIdea : null;
      const ideaPrices = idea ? [idea.entry, idea.stop, idea.tp1, idea.tp2] : [];
      const dup = (l) => ideaPrices.some((p) => Math.abs(p - l.price) / p < 0.0008);
      [...bsl, ...ssl].forEach((l) => drawLiquidity(ctx, g, l, chips, dup(l)));
    }

    if (L.structure) {
      a.structure.slice(small ? -5 : -6).forEach((ev) => drawStructure(ctx, g, ev));
    }

    drawChips(ctx, g, chips);
    ctx.restore();
  }

  destroy() {
    try { this.ro.disconnect(); } catch { /* ignore */ }
    window.removeEventListener('resize', this._onWinResize);
    try { this.chart.remove(); } catch { /* ignore */ }
  }
}
