// VANTA — AI Auto Chart app wiring.

import { analyze, fmtPrice, fmtKst } from './engine/ict.js';
import { generatePineScript } from './engine/pinescript.js';
import { analyzePrompt, describeAnalysis, HELP_TEXT, LAYER_LABEL } from './engine/prompt.js';
import { fetchKlines, normalizeSymbol, TIMEFRAMES, DEFAULT_SYMBOLS } from './data.js';
import { ChartView } from './chart.js';

const $ = (id) => document.getElementById(id);
const TF_SEC = { '1m': 60, '5m': 300, '15m': 900, '1h': 3600, '4h': 14400, '1d': 86400 };
const STORAGE_KEY = 'vanta.settings.v1';

const LAYER_META = [
  { key: 'structure', label: 'BOS/CHoCH', color: '#f5a524' },
  { key: 'fvg', label: 'FVG', color: '#22d3ee' },
  { key: 'ob', label: 'Order Block', color: '#a78bfa' },
  { key: 'liquidity', label: 'Liquidity', color: '#ff9f43' },
  { key: 'sr', label: 'S/R', color: '#94a3b8' },
  { key: 'idea', label: 'Trade Idea', color: '#00d084' },
];

const SUGGESTIONS = [
  'ICT 분석하고 매매 시나리오 그려줘',
  'FVG랑 오더블록만 표시',
  '유동성 라인 찾아줘',
  '롱 셋업 잡아줘',
  'Pine Script 뽑아줘',
];

const WELCOME =
`VANTA — 무료 ICT 자동 작도 차트입니다.

현재 차트에서 BOS/CHoCH · FVG · 오더블록 · 유동성 · 지지저항을 계산해 차트에 그리고, 롱/숏 셋업(진입·손절·TP1·TP2)을 잡아 줍니다.

예) "ICT 분석하고 매매 시나리오 그려줘" · "FVG랑 오더블록만 표시" · "Pine Script 뽑아줘"`;

const state = {
  symbol: 'BTCUSDT',
  interval: '15m',
  candles: [],
  source: 'binance',
  sourceLabel: 'Binance',
  host: '',
  analysis: null,
  layers: { structure: true, fvg: true, ob: true, liquidity: true, sr: false, idea: true },
  forceDirection: null,
  tab: 'chat',
  settings: { geminiKey: '' },
  pine: '',
  loading: false,
  chatBusy: false,
  reqSeq: 0,
};

let chart = null;
let toastTimer = null;

// ── helpers ─────────────────────────────────────────────────────

function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function meta() {
  return { symbol: state.symbol, interval: state.interval, sourceLabel: state.sourceLabel };
}

function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 1900);
}

function setChartStatus(text, warn = false) {
  const el = $('chartStatus');
  if (!text) { el.hidden = true; return; }
  el.hidden = false;
  el.textContent = text;
  el.classList.toggle('warn', warn);
}

// ── settings ────────────────────────────────────────────────────

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const o = JSON.parse(raw);
    if (o && typeof o.geminiKey === 'string') state.settings.geminiKey = o.geminiKey;
    if (o && o.symbol) state.symbol = normalizeSymbol(o.symbol) || 'BTCUSDT';
    if (o && TIMEFRAMES.includes(o.interval)) state.interval = o.interval;
  } catch { /* ignore corrupted storage */ }
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      geminiKey: state.settings.geminiKey,
      symbol: state.symbol,
      interval: state.interval,
    }));
  } catch { /* private mode etc. */ }
}

// ── header UI ───────────────────────────────────────────────────

function buildSymbolMenu() {
  const list = $('symbolList');
  list.innerHTML = '';
  for (const s of DEFAULT_SYMBOLS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'sym-item';
    b.dataset.symbol = s.symbol;
    b.setAttribute('role', 'option');
    b.innerHTML = `<b>${esc(s.symbol)}</b><small>${esc(s.name)}</small>`;
    b.addEventListener('click', () => { closeSymbolMenu(); selectSymbol(s.symbol); });
    list.appendChild(b);
  }
  renderSymbolUI();
}

function renderSymbolUI() {
  $('symbolLabel').textContent = state.symbol;
  document.querySelectorAll('.sym-item').forEach((b) => b.classList.toggle('active', b.dataset.symbol === state.symbol));
}

function openSymbolMenu() {
  $('symbolMenu').hidden = false;
  $('symbolBtn').setAttribute('aria-expanded', 'true');
}
function closeSymbolMenu() {
  $('symbolMenu').hidden = true;
  $('symbolBtn').setAttribute('aria-expanded', 'false');
}

function buildTimeframes() {
  const g = $('tfGroup');
  g.innerHTML = '';
  for (const tf of TIMEFRAMES) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'tf-btn';
    b.dataset.tf = tf;
    b.textContent = tf;
    b.setAttribute('role', 'tab');
    b.addEventListener('click', () => selectInterval(tf));
    g.appendChild(b);
  }
  renderTimeframes();
}

function renderTimeframes() {
  document.querySelectorAll('.tf-btn').forEach((b) => {
    const on = b.dataset.tf === state.interval;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });
}

async function selectSymbol(input) {
  const sym = normalizeSymbol(input);
  if (!sym) { toast('심볼 형식이 올바르지 않아요 (예: ADAUSDT)'); return; }
  if (sym === state.symbol) return;
  state.symbol = sym;
  state.forceDirection = null;
  renderSymbolUI();
  saveSettings();
  await loadMarket();
}

async function selectInterval(tf) {
  if (!TIMEFRAMES.includes(tf) || tf === state.interval) return;
  state.interval = tf;
  state.forceDirection = null;
  renderTimeframes();
  saveSettings();
  await loadMarket();
}

// ── layer pills ─────────────────────────────────────────────────

function buildLayerBar() {
  const bar = $('layerBar');
  bar.innerHTML = '';
  for (const m of LAYER_META) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pill';
    b.dataset.layer = m.key;
    b.style.setProperty('--c', m.color);
    b.innerHTML = `<span class="dot"></span>${esc(m.label)}`;
    b.addEventListener('click', () => toggleLayer(m.key));
    bar.appendChild(b);
  }
  const clear = document.createElement('button');
  clear.type = 'button';
  clear.className = 'pill clear';
  clear.id = 'clearLayersBtn';
  clear.textContent = 'Clear';
  clear.title = '모든 오버레이 숨기기';
  clear.addEventListener('click', () => {
    const next = {};
    for (const k of Object.keys(state.layers)) next[k] = false;
    applyLayers(next);
    toast('오버레이를 모두 껐어요');
  });
  bar.appendChild(clear);
  renderLayerBar();
}

function renderLayerBar() {
  document.querySelectorAll('#layerBar .pill[data-layer]').forEach((b) => {
    b.classList.toggle('on', Boolean(state.layers[b.dataset.layer]));
  });
}

function toggleLayer(key) {
  applyLayers({ [key]: !state.layers[key] });
}

function applyLayers(next) {
  state.layers = { ...state.layers, ...next };
  chart.setLayers(state.layers);
  renderLayerBar();
  renderPine();
  updateSetupStrip();
}

// ── tabs ────────────────────────────────────────────────────────

function switchTab(tab) {
  state.tab = tab;
  document.querySelectorAll('.tab').forEach((t) => {
    const on = t.dataset.tab === tab;
    t.classList.toggle('active', on);
    t.setAttribute('aria-selected', String(on));
  });
  document.querySelectorAll('.tab-body').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
}

// ── market data + analysis ──────────────────────────────────────

async function loadMarket(silent = false) {
  const seq = ++state.reqSeq;
  state.loading = true;
  if (!silent) setChartStatus('시장 데이터 불러오는 중…');
  try {
    const r = await fetchKlines(state.symbol, state.interval, 360);
    if (seq !== state.reqSeq) return;
    state.candles = r.candles;
    state.source = r.source;
    state.sourceLabel = r.sourceLabel;
    state.host = r.host || '';
    chart.setCandles(r.candles);
    applyAnalysis();
    updateTicker();
    if (r.source === 'synthetic') {
      setChartStatus(r.invalidSymbol ? `'${state.symbol}' 심볼을 거래소에서 찾지 못해 시뮬레이션으로 표시 중` : '오프라인 — 시뮬레이션 데이터로 표시 중', true);
    } else {
      setChartStatus(null);
    }
  } catch (e) {
    if (seq === state.reqSeq) setChartStatus(`데이터 오류: ${e.message}`, true);
  } finally {
    if (seq === state.reqSeq) state.loading = false;
  }
}

function applyAnalysis() {
  if (!state.candles.length) return;
  const a = analyze(state.candles, {
    intervalLabel: `${state.interval} 종가`,
    forceDirection: state.forceDirection,
  });
  state.analysis = a;
  chart.setAnalysis(a);
  updateSetupStrip();
  renderLevels();
  renderPine();
  updateTicker();
}

function updateTicker() {
  const c = state.candles[state.candles.length - 1];
  if (!c) return;
  const n = state.candles.length;
  const bars = Math.min(n - 1, Math.max(1, Math.round(86400 / (TF_SEC[state.interval] || 900))));
  const ref = state.candles[n - 1 - bars] || state.candles[0];
  const chg = ref && ref.close ? ((c.close - ref.close) / ref.close) * 100 : 0;
  const up = chg >= 0;

  $('tickerSymbol').textContent = state.symbol;
  $('tickerTf').textContent = state.interval;
  $('tickerPrice').textContent = fmtPrice(c.close);
  const chgEl = $('tickerChange');
  chgEl.textContent = `${up ? '▲' : '▼'} ${Math.abs(chg).toFixed(2)}%`;
  chgEl.className = `t-chg ${up ? 'up' : 'down'}`;
  $('tickerMeta').textContent =
    `O ${fmtPrice(c.open)}  H ${fmtPrice(c.high)}  L ${fmtPrice(c.low)}  ·  ${fmtKst(c.time)} KST  ·  ${state.sourceLabel}`;

  const badge = $('liveBadge');
  badge.dataset.src = state.source;
  $('liveLabel').textContent = state.source === 'binance' ? 'LIVE' : state.source === 'okx' ? 'OKX' : 'SIM';
}

function updateSetupStrip() {
  const el = $('setupStrip');
  const idea = state.analysis?.tradeIdea;
  if (!idea || !state.layers.idea) { el.hidden = true; el.innerHTML = ''; return; }
  el.hidden = false;
  el.className = `setup-strip ${idea.dir === 'long' ? 'long' : 'short'}`;
  el.innerHTML =
    `<span class="strip-dir">${idea.dir === 'long' ? 'LONG' : 'SHORT'}${idea.forced ? ' · 지정' : ''}</span>` +
    `<span><i>진입</i>${fmtPrice(idea.entry)}</span>` +
    `<span><i>SL</i>${fmtPrice(idea.stop)}</span>` +
    `<span><i>TP1</i>${fmtPrice(idea.tp1)} <b>${idea.rr1.toFixed(2)}R</b></span>` +
    `<span><i>TP2</i>${fmtPrice(idea.tp2)} <b>${idea.rr2.toFixed(2)}R</b></span>` +
    `<span><i>신뢰도</i>${idea.confidence}%</span>`;
}

// ── levels tab ──────────────────────────────────────────────────

function row(tagHtml, grow, val, dim = false) {
  return `<div class="lvl-row">${tagHtml}<span class="grow">${esc(grow)}</span><span class="val${dim ? ' dim' : ''}">${esc(val)}</span></div>`;
}

function renderLevels() {
  const a = state.analysis;
  const host = $('levelsBody');
  if (!a) { host.innerHTML = '<div class="empty">분석 데이터를 기다리는 중…</div>'; return; }
  const pct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
  const parts = [];

  // market structure
  const trendTxt = a.trend === 1 ? '상승' : a.trend === -1 ? '하락' : '중립';
  parts.push('<div class="lvl-sec"><div class="lvl-h"><span>Market Structure</span><b>추세 ' + trendTxt + '</b></div>');
  if (a.structure.length) {
    for (const e of a.structure.slice(-4).reverse()) {
      parts.push(row(
        `<span class="tag ${e.dir === 'bull' ? 'bull' : 'bear'}">${e.type} ${e.dir === 'bull' ? '▲' : '▼'}</span>`,
        `${fmtKst(e.time)} · ${fmtPrice(e.price)} 돌파`,
        pct(((e.close - e.price) / e.price) * 100), true,
      ));
    }
  } else parts.push('<div class="empty">구조 이벤트 없음</div>');
  parts.push('</div>');

  // FVG
  parts.push(`<div class="lvl-sec"><div class="lvl-h"><span>Fair Value Gap</span><b>미체결 ${a.openFvgs.length}개</b></div>`);
  if (a.openFvgs.length) {
    for (const f of a.openFvgs.slice(-5).reverse()) {
      parts.push(row(
        `<span class="tag ${f.dir === 'bull' ? 'bull' : 'bear'}">FVG ${f.dir === 'bull' ? '▲' : '▼'}</span>`,
        `${fmtPrice(f.bottom)} – ${fmtPrice(f.top)}`,
        f.state === 'fresh' ? '미터치' : '일부', true,
      ));
    }
  } else parts.push('<div class="empty">미체결 FVG 없음</div>');
  parts.push('</div>');

  // OB
  parts.push(`<div class="lvl-sec"><div class="lvl-h"><span>Order Block</span><b>활성 ${a.activeObs.length}개</b></div>`);
  if (a.activeObs.length) {
    for (const o of a.activeObs.slice(-5).reverse()) {
      parts.push(row(
        `<span class="tag ${o.dir === 'bull' ? 'bull' : 'bear'}">${o.dir === 'bull' ? 'Bull' : 'Bear'} OB</span>`,
        `${fmtPrice(o.bottom)} – ${fmtPrice(o.top)}`,
        o.state === 'fresh' ? '미터치' : '터치', true,
      ));
    }
  } else parts.push('<div class="empty">활성 Order Block 없음</div>');
  parts.push('</div>');

  // Liquidity
  const live = a.liquidity.filter((l) => !l.swept);
  parts.push(`<div class="lvl-sec"><div class="lvl-h"><span>Liquidity</span><b>미스윕 ${live.length}개</b></div>`);
  if (live.length) {
    for (const l of live.slice(0, 8)) {
      const tag = l.kind === 'SWING' ? l.type : `${l.kind} ×${l.count}`;
      parts.push(row(
        `<span class="tag liq">${tag}</span>`,
        `${l.type === 'BSL' ? 'Buy-side' : 'Sell-side'} · ${l.kind === 'SWING' ? '스윙 고점/저점' : '동일 고점/저점'}`,
        `${fmtPrice(l.price)} (${pct(l.distancePct)})`,
      ));
    }
  } else parts.push('<div class="empty">유동성 레벨 없음</div>');
  parts.push('</div>');

  // S/R
  parts.push(`<div class="lvl-sec"><div class="lvl-h"><span>Support / Resistance</span><b>${a.levels.length}개</b></div>`);
  if (a.levels.length) {
    for (const l of a.levels) {
      parts.push(row(
        `<span class="tag sr">${l.type === 'resistance' ? '저항' : l.type === 'support' ? '지지' : '전환'}</span>`,
        `터치 ${l.touches}회 · ${fmtKst(state.candles[l.lastIndex]?.time || a.lastTime)}`,
        fmtPrice(l.price),
      ));
    }
  } else parts.push('<div class="empty">2회 이상 터치 레벨 없음</div>');
  parts.push('</div>');

  // Trade idea
  const idea = a.tradeIdea;
  if (idea) {
    parts.push(`<div class="lvl-sec"><div class="lvl-h"><span>Trade Idea</span><b>${idea.dir === 'long' ? '롱' : '숏'} · 신뢰도 ${idea.confidence}%</b></div>`);
    parts.push(row('<span class="tag idea">진입</span>', idea.entryMode === 'market' ? '현재가 진입' : '구역 리테스트 지정가', fmtPrice(idea.entry)));
    parts.push(row('<span class="tag bear">손절</span>', `리스크 ${idea.riskPct.toFixed(2)}%`, fmtPrice(idea.stop)));
    parts.push(row('<span class="tag bull">TP1</span>', `${idea.targets.tp1 ? `${idea.targets.tp1.type} ${idea.targets.tp1.kind}` : '측정 목표'} · ${idea.rr1.toFixed(2)}R`, fmtPrice(idea.tp1)));
    parts.push(row('<span class="tag bull">TP2</span>', `${idea.targets.tp2 ? `${idea.targets.tp2.type} ${idea.targets.tp2.kind}` : '확장 목표'} · ${idea.rr2.toFixed(2)}R`, fmtPrice(idea.tp2)));
    parts.push(`<div class="lvl-note">${esc(idea.reasons.join('\n'))}</div>`);
    parts.push('</div>');
  }

  host.innerHTML = parts.join('');
}

// ── Pine Script tab ─────────────────────────────────────────────

function renderPine() {
  const l = { bos: state.layers.structure, fvg: state.layers.fvg, ob: state.layers.ob, liquidity: state.layers.liquidity };
  state.pine = generatePineScript({ layers: l, symbol: state.symbol, interval: state.interval });
  $('pineCode').textContent = state.pine;
  const on = Object.values(l).filter(Boolean).length;
  $('pineMeta').textContent = `${state.symbol} · ${state.interval} · 레이어 ${on}/4 연동`;
}

async function copyPine() {
  const btn = $('copyPineBtn');
  let ok = false;
  try {
    await navigator.clipboard.writeText(state.pine);
    ok = true;
  } catch { /* fall back */ }
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = state.pine;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch { ok = false; }
  }
  btn.textContent = ok ? '복사됨 ✓' : '복사 실패';
  btn.classList.toggle('done', ok);
  toast(ok ? 'Pine Script v6 코드 복사됨' : '클립보드에 접근할 수 없어요. 코드를 길게 눌러 복사하세요.');
  setTimeout(() => { btn.textContent = '코드 복사'; btn.classList.remove('done'); }, 1800);
}

// ── chat ────────────────────────────────────────────────────────

function scrollMessages() {
  const box = $('messages');
  box.scrollTop = box.scrollHeight;
}

function addMessage(role, text) {
  const el = document.createElement('div');
  el.className = `msg ${role}`;
  el.textContent = text;
  $('messages').appendChild(el);
  if (role === 'user') $('suggestions').classList.add('hidden');
  scrollMessages();
  return el;
}

function addTyping() {
  const el = document.createElement('div');
  el.className = 'msg bot typing';
  el.innerHTML = '<i></i><i></i><i></i>';
  $('messages').appendChild(el);
  scrollMessages();
  return el;
}

function buildSuggestions() {
  const box = $('suggestions');
  box.innerHTML = '';
  for (const s of SUGGESTIONS) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip';
    b.textContent = s;
    b.addEventListener('click', () => handlePrompt(s));
    box.appendChild(b);
  }
}

function composeReply(cmd) {
  const body = describeAnalysis(state.analysis, meta(), { skipIdea: !state.layers.idea });
  return cmd.note ? `${cmd.note}\n\n${body}` : body;
}

async function askGemini(key, question, contextText) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(key)}`;
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{
          text: '너는 ICT(스마트머니) 기반 차트 분석 보조다. 아래 차트 요약의 실제 수치만 근거로 짧고 직설적인 한국어로 답한다. 수익 보장·과열된 표현·투자 권유는 하지 않는다. 5줄 이내로 답한다.',
        }],
      },
      contents: [{ role: 'user', parts: [{ text: `${contextText}\n\n질문: ${question}` }] }],
      generationConfig: { temperature: 0.4, maxOutputTokens: 512 },
    }),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const txt = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text).filter(Boolean).join('\n');
  if (!txt) throw new Error('빈 응답');
  return txt.trim();
}

async function handlePrompt(text) {
  const raw = String(text || '').trim();
  if (!raw || state.chatBusy) return;
  state.chatBusy = true;
  addMessage('user', raw);

  try {
    const cmd = analyzePrompt(raw, { layers: state.layers, meta: { symbol: state.symbol, interval: state.interval } });
    const nextSymbol = cmd.symbol && cmd.symbol !== state.symbol ? cmd.symbol : null;
    const nextInterval = cmd.interval && cmd.interval !== state.interval ? cmd.interval : null;

    if (cmd.layers) applyLayers(cmd.layers);
    if (cmd.autoDirection) state.forceDirection = null;
    if (cmd.direction) state.forceDirection = cmd.direction;
    else if (cmd.intent === 'analyze') state.forceDirection = null;
    if (cmd.openTab) switchTab(cmd.openTab);

    if (nextSymbol || nextInterval) {
      if (nextSymbol) state.symbol = nextSymbol;
      if (nextInterval) state.interval = nextInterval;
      state.forceDirection = null;
      renderSymbolUI();
      renderTimeframes();
      saveSettings();
      const typing = addTyping();
      await loadMarket();
      typing.remove();
      if (cmd.followUp === 'clear') {
        addMessage('bot', `${cmd.note ? cmd.note + '\n' : ''}오버레이를 모두 껐어요.`.trim());
      } else {
        addMessage('bot', composeReply(cmd));
      }
      return;
    }

    if (cmd.intent === 'analyze' || cmd.direction || cmd.autoDirection) applyAnalysis();

    if (cmd.needsAnalysisReply) {
      addMessage('bot', composeReply(cmd));
      return;
    }
    if (cmd.intent === 'clear' || cmd.intent === 'pine') {
      addMessage('bot', cmd.reply || HELP_TEXT);
      return;
    }
    if (cmd.intent === 'narrative') {
      const key = state.settings.geminiKey.trim();
      if (key) {
        const typing = addTyping();
        try {
          const txt = await askGemini(key, raw, describeAnalysis(state.analysis, meta(), { skipIdea: !state.layers.idea }));
          addMessage('bot', txt);
        } catch (e) {
          addMessage('bot', `Gemini 호출 실패 (${e.message}).\n로컬 엔진 명령으로는 이렇게 쓸 수 있어요.\n\n${HELP_TEXT}`);
        }
        typing.remove();
      } else {
        addMessage('bot', HELP_TEXT);
      }
      return;
    }
    addMessage('bot', cmd.reply || HELP_TEXT);
  } finally {
    state.chatBusy = false;
  }
}

// ── settings modal ──────────────────────────────────────────────

function openSettings() {
  $('geminiKey').value = state.settings.geminiKey;
  $('settingsModal').hidden = false;
  setTimeout(() => { try { $('geminiKey').focus(); } catch { /* ignore */ } }, 30);
}
function closeSettings() { $('settingsModal').hidden = true; }

// ── events + boot ───────────────────────────────────────────────

function bindEvents() {
  $('symbolBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    if ($('symbolMenu').hidden) openSymbolMenu(); else closeSymbolMenu();
  });
  $('symbolMenu').addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => closeSymbolMenu());

  $('customSymbolForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('customSymbolInput').value;
    const sym = normalizeSymbol(v);
    if (!sym) { toast('심볼 형식이 올바르지 않아요 (예: ADAUSDT)'); return; }
    $('customSymbolInput').value = '';
    closeSymbolMenu();
    selectSymbol(sym);
  });

  $('refreshBtn').addEventListener('click', async () => {
    await loadMarket();
    toast('최신 캔들로 새로고침');
  });
  $('settingsBtn').addEventListener('click', openSettings);
  $('settingsClose').addEventListener('click', closeSettings);
  $('settingsModal').addEventListener('click', (e) => { if (e.target === $('settingsModal')) closeSettings(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { closeSettings(); closeSymbolMenu(); } });

  $('settingsSave').addEventListener('click', () => {
    state.settings.geminiKey = $('geminiKey').value.trim();
    saveSettings();
    closeSettings();
    toast(state.settings.geminiKey ? 'Gemini 키 저장됨 (이 브라우저에만)' : '키 없이 로컬 엔진으로만 동작합니다');
  });
  $('settingsClear').addEventListener('click', () => {
    state.settings.geminiKey = '';
    $('geminiKey').value = '';
    saveSettings();
    closeSettings();
    toast('Gemini 키 삭제됨');
  });

  document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  $('chatForm').addEventListener('submit', (e) => {
    e.preventDefault();
    const input = $('chatInput');
    const text = input.value;
    input.value = '';
    handlePrompt(text);
  });

  $('copyPineBtn').addEventListener('click', copyPine);
}

function boot() {
  loadSettings();
  buildSymbolMenu();
  buildTimeframes();
  buildLayerBar();
  buildSuggestions();
  bindEvents();

  chart = new ChartView($('chart'), $('overlay'));
  chart.setLayers(state.layers);

  addMessage('bot', WELCOME);
  switchTab('chat');
  updateTicker();

  // debugging / e2e hook (read-mostly)
  window.__vanta = { state, chart, applyLayers, handlePrompt, switchTab, loadMarket, analyze };

  loadMarket();

  // quiet auto-refresh every 60s
  setInterval(() => {
    if (!document.hidden && !state.loading && !state.chatBusy) loadMarket(true);
  }, 60000);
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();
