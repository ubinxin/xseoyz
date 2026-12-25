// Local (free, offline) Korean/English prompt analyzer for the VANTA chat.
// Turns natural language into concrete chart commands + an answer built from
// the real numbers of the current analysis. No API key required.

import { fmtPrice, fmtKst } from './ict.js';

export const LAYER_KEYS = ['structure', 'fvg', 'ob', 'liquidity', 'sr', 'idea'];

export const LAYER_LABEL = {
  structure: 'BOS/CHoCH',
  fvg: 'FVG',
  ob: 'Order Block',
  liquidity: 'Liquidity',
  sr: 'S/R',
  idea: 'Trade Idea',
};

export const LAYER_PATTERNS = [
  ['structure', /(\bbos\b|\bchoch\b|\bchoc\b|구조|브레이크\s*오브|스윙|추세|structure)/i],
  ['fvg', /(fvg|에프브이지|페어\s*밸류|밸류\s*갭|갭|fair\s*value|imbalance|임밸런스)/i],
  ['ob', /(오더\s*블[록럭]|order\s*block|\bob\b)/i],
  ['liquidity', /(유동성|유동|청산|liquidity|\bbsl\b|\bssl\b|\beqh\b|\beql\b)/i],
  ['sr', /(지지|저항|support|resistance|수평선|\bs\/r\b)/i],
  ['idea', /(매매\s*시나리오|시나리오|셋업|셋팅|진입|손절|타점|익절|trade\s*idea|setup|롱|숏|\blong\b|\bshort\b|매수|매도|포지션)/i],
];

const SYMBOL_PATTERNS = [
  [/(비트코인|빗코|비트(?!코인)|\bBTC(?:USDT|USDC)?\b)/i, 'BTCUSDT'],
  [/(이더리움|이더(?!리움)|\bETH(?:USDT|USDC)?\b)/i, 'ETHUSDT'],
  [/(솔라나|\bSOL(?:USDT)?\b)/i, 'SOLUSDT'],
  [/(리플|\bXRP(?:USDT)?\b)/i, 'XRPUSDT'],
  [/(도지코인|도지|\bDOGE(?:USDT)?\b)/i, 'DOGEUSDT'],
  [/(바이낸스\s*코인|비엔비|\bBNB(?:USDT)?\b)/i, 'BNBUSDT'],
];

const TF_PATTERNS = [
  [/(15\s*분|15m\b|15분봉)/i, '15m'],
  [/(5\s*분|5m\b|5분봉)/i, '5m'],
  [/(1\s*분|1m\b|1분봉)/i, '1m'],
  [/(4\s*시간|4h\b|4시간봉)/i, '4h'],
  [/(1\s*시간|1h\b|한\s*시간|60분)/i, '1h'],
  [/(일봉|\b1d\b|\bdaily\b|데일리)/i, '1d'],
];

export const HELP_TEXT = [
  '이렇게 말하면 돼요:',
  '· "ICT 분석하고 매매 시나리오 그려줘" — 전체 레이어 + 롱/숏 셋업 작도',
  '· "FVG랑 오더블록만 표시" — 해당 레이어만 표시',
  '· "유동성 라인 찾아줘" · "지지저항 보여줘" · "BOS 구조만"',
  '· "롱 셋업" / "숏 셋업" — 방향 지정 셋업',
  '· "비트코인 1시간" — 심볼·주기 변경',
  '· "Pine Script 뽑아줘" — TradingView용 v6 코드 생성',
  '· "다 지워" — 오버레이 정리',
].join('\n');

export function detectSymbol(text) {
  for (const [re, symbol] of SYMBOL_PATTERNS) if (re.test(text)) return symbol;
  const m = text.match(/\b([A-Za-z]{2,6}(?:USDT|USDC|BUSD))\b/);
  if (m) return m[1].toUpperCase();
  return null;
}

export function detectInterval(text) {
  for (const [re, tf] of TF_PATTERNS) if (re.test(text)) return tf;
  return null;
}

export function layerStateLine(layers) {
  const on = LAYER_KEYS.filter((k) => layers[k]).map((k) => LAYER_LABEL[k]);
  const off = LAYER_KEYS.filter((k) => !layers[k]).map((k) => LAYER_LABEL[k]);
  return `레이어 ON: ${on.length ? on.join(' · ') : '없음'}${off.length ? `\n레이어 OFF: ${off.join(' · ')}` : ''}`;
}

export function describeAnalysis(a, meta = {}, opts = {}) {
  if (!a) return '분석 데이터가 아직 없어요. 시장 데이터를 불러오는 중이면 잠시 후 다시 시도해 주세요.';
  const L = [];
  const src = meta.sourceLabel ? ` · ${meta.sourceLabel}` : '';
  L.push(`${meta.symbol || ''} ${meta.interval || ''}${src} · ${fmtKst(a.lastTime)} KST · 현재가 ${fmtPrice(a.lastPrice)}`);
  const trendTxt = a.trend === 1 ? '상승' : a.trend === -1 ? '하락' : '중립';
  const ev = a.structure[a.structure.length - 1];
  L.push(`추세 ${trendTxt}${ev ? ` — 마지막 ${ev.type} ${ev.dir === 'bull' ? '▲' : '▼'} ${fmtKst(ev.time)} ${fmtPrice(ev.price)} 돌파` : ' — 구조 이벤트 없음'}`);

  const fv = a.openFvgs.slice(-3).reverse();
  L.push(fv.length
    ? `미체결 FVG ${a.openFvgs.length}개: ` + fv.map((f) => `${f.dir === 'bull' ? '▲' : '▼'} ${fmtPrice(f.bottom)}–${fmtPrice(f.top)}${f.state === 'partial' ? ' (일부)' : ''}`).join(' · ')
    : '미체결 FVG 없음');

  const obs = a.activeObs.slice(-3).reverse();
  L.push(obs.length
    ? `활성 OB ${a.activeObs.length}개: ` + obs.map((o) => `${o.dir === 'bull' ? 'Bull' : 'Bear'} ${fmtPrice(o.bottom)}–${fmtPrice(o.top)}${o.state === 'touched' ? ' (터치)' : ''}`).join(' · ')
    : '활성 OB 없음');

  const bsl = a.liquidity.filter((l) => l.type === 'BSL' && !l.swept).slice(0, 2);
  const ssl = a.liquidity.filter((l) => l.type === 'SSL' && !l.swept).slice(0, 2);
  const liqTxt = (arr, k) => (arr.length ? arr.map((l) => `${fmtPrice(l.price)}${l.kind === k ? ` (${k}×${l.count})` : ''}`).join(' · ') : '—');
  L.push(`유동성: BSL ${liqTxt(bsl, 'EQH')} / SSL ${liqTxt(ssl, 'EQL')}`);

  if (a.levels.length) {
    L.push('S/R: ' + a.levels.slice(0, 3).map((l) => `${l.type === 'resistance' ? '저항' : l.type === 'support' ? '지지' : '전환'} ${fmtPrice(l.price)} ×${l.touches}`).join(' · '));
  }

  const idea = a.tradeIdea;
  if (idea && !opts.skipIdea) {
    L.push('');
    L.push(`${idea.dir === 'long' ? '롱' : '숏'} 셋업 · 신뢰도 ${idea.confidence}%${idea.forced ? ' · 방향 지정' : ''}`);
    L.push(`진입 ${fmtPrice(idea.entry)} (${idea.entryMode === 'market' ? '현재가' : '지정가'}) / 손절 ${fmtPrice(idea.stop)} (${idea.riskPct.toFixed(2)}%)`);
    L.push(`TP1 ${fmtPrice(idea.tp1)} (${idea.rr1.toFixed(2)}R) / TP2 ${fmtPrice(idea.tp2)} (${idea.rr2.toFixed(2)}R)`);
    if (idea.reasons.length) L.push(...idea.reasons.slice(0, 4).map((r) => '· ' + r));
  }
  return L.join('\n');
}

/**
 * Parse a chat message into a chart command.
 * @param {string} text
 * @param {{ layers?: Record<string, boolean>, meta?: { symbol?: string, interval?: string } }} ctx
 */
export function analyzePrompt(text, ctx = {}) {
  const raw = String(text || '').trim();
  const cur = { structure: true, fvg: true, ob: true, liquidity: true, sr: false, idea: true, ...(ctx.layers || {}) };
  const base = { intent: 'help', layers: null, direction: null, symbol: null, interval: null, openTab: null, note: '', reply: '', relay: null };

  if (!raw) return { ...base, reply: HELP_TEXT };

  const mentioned = new Set();
  for (const [key, re] of LAYER_PATTERNS) if (re.test(raw)) mentioned.add(key);

  const pine = /(pine\s*script|파인\s*스크립트|파인스크립트|\bpine\b|파인|트레이딩\s*뷰\s*(코드|지표|스크립트|변환)|tradingview\s*(code|script|indicator))/i.test(raw);
  const symbol = detectSymbol(raw);
  const interval = detectInterval(raw);

  const wantsIct = /(ict|스마트\s*머니|\bsmc\b|자동\s*작도|자동\s*차트)/i.test(raw);
  const wantsAll = /(전체|전부|모두|다\s*(켜|보여|표시|그려|켜줘)|올\s*(켜|표시)|풀\s*세팅|\ball\b|full)/i.test(raw);
  const only = /(?:만)(?=[\s,.!?]|$)|(?:만)\s*(?:표시|보여|켜|그려|해|보|출력)|only/i.test(raw);
  const excludeWord = /(빼고|제외|숨겨|꺼\s*줘|꺼줘|끄고|지워|없애|제거|\boff\b|해제)/i.test(raw);
  const clearAll = /(클리어|\bclear\b|초기화|리셋|\breset\b|다\s*지워|전부\s*지워|모두\s*지워|오버레이\s*지워|다\s*숨겨|전부\s*숨겨|모두\s*숨겨|오버레이\s*숨겨|다\s*꺼|전부\s*꺼|모두\s*꺼|오버레이\s*꺼)/i.test(raw);
  const wantsAnalysis = /(분석|시나리오|셋업|셋팅|매매|진입|손절|타점|그려|보여|찾아|표시|알려|정리|뽑아|\bdraw\b|\banaly[sz]e\b)/i.test(raw);
  const direction = /(롱|매수|\blong\b|상승\s*셋업)/i.test(raw) ? 'long'
    : /(숏|매도|\bshort\b|하락\s*셋업)/i.test(raw) ? 'short' : null;
  const autoDirection = /(추세\s*대로|방향\s*자동|자동\s*방향|\bauto\b)/i.test(raw);

  const out = { ...base, direction, symbol, interval, autoDirection };
  let layers = { ...cur };
  let layerChanged = false;

  if (clearAll) {
    for (const k of LAYER_KEYS) layers[k] = false;
    layerChanged = true;
    out.intent = 'clear';
  } else if (wantsIct) {
    layers.structure = true; layers.fvg = true; layers.ob = true; layers.liquidity = true;
    if (mentioned.has('idea') || /(매매|시나리오|셋업|셋팅|진입|매수|매도|롱|숏)/.test(raw)) layers.idea = true;
    if (mentioned.has('sr')) layers.sr = true;
    layerChanged = true;
    out.intent = 'analyze';
    if (direction) layers.idea = true;
  } else if (mentioned.size) {
    if (excludeWord && wantsAll) {
      for (const k of LAYER_KEYS) layers[k] = !mentioned.has(k);
    } else if (excludeWord) {
      for (const k of mentioned) layers[k] = false;
    } else if (only) {
      for (const k of LAYER_KEYS) layers[k] = false;
      for (const k of mentioned) layers[k] = true;
    } else {
      for (const k of mentioned) layers[k] = true;
    }
    layerChanged = true;
    out.intent = 'analyze';
  } else if (wantsAll) {
    for (const k of LAYER_KEYS) layers[k] = true;
    layerChanged = true;
    out.intent = 'analyze';
  } else if (excludeWord && !symbol && !interval) {
    for (const k of LAYER_KEYS) layers[k] = false;
    layerChanged = true;
    out.intent = 'clear';
  }

  const changedSymbol = symbol && symbol !== ctx.meta?.symbol;
  const changedInterval = interval && interval !== ctx.meta?.interval;
  const dataChange = Boolean(changedSymbol || changedInterval);

  if (pine) {
    out.intent = 'pine';
    out.openTab = 'pine';
    out.reply = 'Pine Script v6 코드를 만들었어요.\nPine Script 탭에서 "코드 복사" 후 TradingView Pine Editor에 붙여넣고 차트에 추가하면 현재 켠 레이어 그대로 그려집니다.';
    if (layerChanged) { out.layers = layers; out.note = layerStateLine(layers); }
    return out;
  }

  if (out.intent === 'help' && !dataChange) out.intent = wantsAnalysis ? 'analyze' : 'narrative';

  if (layerChanged) {
    out.layers = layers;
    out.layerAction = out.intent === 'clear' ? 'clear' : 'set';
  }

  if (dataChange) {
    // The app reloads the market first, then composes the answer from fresh data.
    out.followUp = out.intent === 'clear' ? 'clear' : 'analyze';
    const bits = [];
    if (changedSymbol) bits.push(symbol);
    if (changedInterval) bits.push(interval);
    out.reply = `${bits.join(' · ')} 로딩 중…`;
    return out;
  }

  if (out.intent === 'clear') {
    out.note = layerStateLine(layers);
    out.reply = `${out.note}\n오버레이를 모두 껐어요. 다시 보려면 "ICT 분석해줘"라고 말해 주세요.`;
    return out;
  }

  if (out.intent === 'analyze') {
    if (layerChanged) out.note = layerStateLine(layers);
    out.needsAnalysisReply = true;
    return out;
  }

  // narrative / open question — local engine has no command for it
  out.intent = 'narrative';
  out.needsLLM = true;
  return out;
}
