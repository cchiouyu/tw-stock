// 回測引擎：每月底依條件選股、等權持有一個月、下個月底換股。
// 資料格式（data/backtest.json）：
// { cols:[...], months:['2019-01',...], data:{'2019-01':[[...], ...]}, bench:{'0050':{'2019-01':ret,...}} }
// ret1 是「這個月底買進、持有到下個月底」的報酬（小數）。
// 選股頁和回測用同一套條件（passes），欄位名稱一樣。缺資料的欄位是 null：
//   要求「有」的條件（例如營收創新高）缺資料就不算符合；
//   排除型的條件（風險排除、獲利下滑）缺資料不排除。

// 風險排除：預設套用在所有組合，可以關掉或改門檻
//   maxMargin 融資使用率 %、maxPledge 董監質押比例 %、minVal20 20 日平均成交值（百萬元）
export const DEFAULT_RISK = { on: true, maxMargin: 30, maxPledge: 30, minVal20: 50 };

export const PRESETS = [
  { id: 'score', name: '綜合分數前 10 名', desc: '五個面向加權總分最高的 10 檔', filters: {}, rank: 'score', topN: 10 },
  { id: 'growth_cheap', name: '營收成長 + 相對便宜', desc: '營收年增 > 20%、本益比低於同產業中位數', filters: { minRevYoY: 20, maxPeRel: 1 }, rank: 'revYoY', topN: 10 },
  { id: 'trend_trust', name: '趨勢向上 + 投信買超', desc: '站上季線、近 20 日投信買超，依 60 日漲幅排序', filters: { aboveMA60: true, trustBuy: true }, rank: 'ret60', topN: 10 },
  { id: 'combo', name: '成長 + 趨勢 + 法人', desc: '營收年增 > 10%、站上季線、外資加投信近 20 日買超', filters: { minRevYoY: 10, aboveMA60: true, instBuy: true }, rank: 'score', topN: 10 },
  { id: 'value', name: '低本益比', desc: '本益比 > 0，相對同產業最便宜的 10 檔', filters: { maxPeRel: 0.8 }, rank: 'cheap', topN: 10 },
  { id: 'momentum', name: '純動能', desc: '近 60 日漲最多的 10 檔', filters: {}, rank: 'ret60', topN: 10 },
  { id: 'quality', name: '獲利品質', desc: '單季毛利率、營業利益率都比去年同季高，近四季 ROE ≥ 15%，排除營收成長但獲利衰退，依 ROE 排序', filters: { gmUp: true, omUp: true, minROE: 15, noProfitDown: true }, rank: 'roe', topN: 10 },
  { id: 'rev_high', name: '營收創 12 個月新高', desc: '最新月營收是近 12 個月最高，依營收年增排序', filters: { revHigh: 'high' }, rank: 'revYoY', topN: 10 },
  { id: 'rev_streak', name: '營收連 3 個月年增', desc: '月營收連續 3 個月比去年同月高，依綜合分數排序', filters: { revHigh: 'streak', revN: 3 }, rank: 'score', topN: 10 },
  { id: 'low_risk', name: '綜合分數 + 嚴格風險排除', desc: '融資使用率 ≤ 20%、董監質押 ≤ 10%、20 日均成交值 ≥ 2 億，再取綜合分數前 10', filters: {}, risk: { on: true, maxMargin: 20, maxPledge: 10, minVal20: 200 }, rank: 'score', topN: 10 },
  { id: 'near_high', name: '接近 52 週高點', desc: '收盤在 52 週最高點 5% 以內，依綜合分數排序', filters: { pos: 'near' }, rank: 'score', topN: 10 },
  { id: 'pullback', name: '回檔但站上年線', desc: '從 52 週高點回檔 10～20%，但仍在 240 日均線之上，依綜合分數排序', filters: { pos: 'pullback' }, rank: 'score', topN: 10 },
  { id: 'big_holder', name: '千張大戶連 3 週增加', desc: '集保千張以上大戶持股比例連續 3 週增加，依綜合分數排序', filters: { bigUp: 3 }, rank: 'score', topN: 10 },
];

export const RANKS = {
  score: { name: '綜合分數', key: (r) => r.score },
  revYoY: { name: '營收年增率', key: (r) => r.revYoY },
  ret60: { name: '60 日漲幅', key: (r) => r.ret60 },
  cheap: { name: '本益比越低越前面', key: (r) => (r.peRel != null ? -r.peRel : null) },
  flow: { name: '法人買超比例', key: (r) => (r.fr ?? 0) + (r.tr ?? 0) * 3 },
  roe: { name: 'ROE（近四季）', key: (r) => r.roe },
};

export const presetRisk = (p) => ({ ...DEFAULT_RISK, ...(p?.risk || {}) });

export function rowsOf(bt, month) {
  const cols = bt.cols;
  return (bt.data[month] || []).map((a) => {
    const o = {};
    cols.forEach((c, i) => (o[c] = a[i]));
    return o;
  });
}

// 風險排除：有資料而且超過門檻才排除
export function riskOK(r, risk) {
  if (!risk || !risk.on) return true;
  if (risk.maxMargin != null && r.mu != null && r.mu > risk.maxMargin) return false;
  if (risk.maxPledge != null && r.pl != null && r.pl > risk.maxPledge) return false;
  if (risk.minVal20 != null && r.v20 != null && r.v20 < risk.minVal20) return false;
  return true;
}

export function passes(r, f = {}, risk = null) {
  if (f.minRevYoY != null && !(r.revYoY >= f.minRevYoY)) return false;
  if (f.maxPeRel != null && !(r.peRel != null && r.peRel <= f.maxPeRel)) return false;
  if (f.aboveMA60 && !(r.g60 > 0)) return false;
  if (f.trustBuy && !(r.tr > 0)) return false;
  if (f.foreignBuy && !(r.fr > 0)) return false;
  if (f.instBuy && !((r.fr ?? 0) + (r.tr ?? 0) > 0)) return false;
  if (f.minScore != null && !(r.score >= f.minScore)) return false;
  if (f.minDY != null && !(r.dy >= f.minDY)) return false;
  // 獲利品質
  if (f.gmUp && !(r.gmYoY > 0)) return false;
  if (f.omUp && !(r.omYoY > 0)) return false;
  if (f.minROE != null && !(r.roe >= f.minROE)) return false;
  if (f.noProfitDown && r.pd === 1) return false;
  // 營收創新高：high = 創 12 個月新高、streak = 連續 revN 個月年增、either = 任一
  if (f.revHigh) {
    const hi = r.rh === 1, st = r.rs != null && r.rs >= (f.revN ?? 3);
    if (!(f.revHigh === 'high' ? hi : f.revHigh === 'streak' ? st : hi || st)) return false;
  }
  // 股價位置：near = 52 週高點 nearPct% 以內、pullback = 回檔 10～20% 但站上年線、either = 任一
  if (f.pos) {
    const d = r.d52;
    const near = d != null && d >= -(f.nearPct ?? 5);
    const pb = d != null && d <= -10 && d >= -20 && r.g240 > 0;
    if (!(f.pos === 'near' ? near : f.pos === 'pullback' ? pb : near || pb)) return false;
  }
  // 大股東動向：千張大戶持股比例連續 N 週增加
  if (f.bigUp != null && !(r.bs != null && r.bs >= f.bigUp)) return false;
  return riskOK(r, risk);
}

function stats(rets, months) {
  let eq = 1, peak = 1, mdd = 0;
  const curve = [];
  for (const r of rets) {
    eq *= 1 + r;
    peak = Math.max(peak, eq);
    mdd = Math.min(mdd, eq / peak - 1);
    curve.push(eq);
  }
  const years = rets.length / 12;
  const cagr = years > 0 ? Math.pow(eq, 1 / years) - 1 : 0;
  return { total: eq - 1, cagr, mdd, curve, months };
}

/**
 * opts: { filters, rank, topN, cost, risk }
 *   cost = 每次換股的單邊成本（預設 0.3%，含手續費打折和證交稅的粗估）
 *   risk = 風險排除設定（預設 DEFAULT_RISK；{ on:false } 關掉）
 */
export function runBacktest(bt, opts) {
  const { filters = {}, rank = 'score', topN = 10, cost = 0.003, risk = DEFAULT_RISK } = opts;
  const keyFn = RANKS[rank]?.key || RANKS.score.key;
  const ri = bt.cols.indexOf('ret1');
  const months = bt.months.filter((m) => (bt.data[m] || []).some((a) => a[ri] != null)); // 最後一個月還沒有下個月報酬
  const rets = [], benchRets = [], ewRets = [], picksLog = [];
  let prev = new Set(), wins = 0, held = 0, emptyMonths = 0;
  for (const m of months) {
    const rows = rowsOf(bt, m).filter((r) => r.ret1 != null);
    const ew = rows.length ? rows.reduce((s, r) => s + r.ret1, 0) / rows.length : 0;
    ewRets.push(ew);
    const b = bt.bench?.['0050']?.[m];
    benchRets.push(b ?? ew);
    const cand = rows.filter((r) => passes(r, filters, risk) && keyFn(r) != null)
      .sort((a, b2) => keyFn(b2) - keyFn(a)).slice(0, topN);
    if (!cand.length) { rets.push(0); picksLog.push({ m, picks: [] }); emptyMonths++; prev = new Set(); continue; }
    const gross = cand.reduce((s, r) => s + r.ret1, 0) / cand.length;
    const now = new Set(cand.map((r) => r.code));
    const changed = [...now].filter((c) => !prev.has(c)).length;
    const turnover = prev.size ? changed / now.size : 1;
    const net = gross - cost * 2 * turnover;
    rets.push(net);
    if (net > (b ?? ew)) wins++;
    held += cand.length;
    picksLog.push({ m, picks: cand.map((r) => r.code), ret: net });
    prev = now;
  }
  const half = Math.floor(months.length / 2);
  const s = stats(rets, months), sb = stats(benchRets, months), se = stats(ewRets, months);
  const firstHalf = stats(rets.slice(0, half)), secondHalf = stats(rets.slice(half));
  const bFirst = stats(benchRets.slice(0, half)), bSecond = stats(benchRets.slice(half));
  return {
    ...s,
    bench: sb, ew: se,
    winRate: months.length - emptyMonths ? wins / (months.length - emptyMonths) : 0,
    avgHold: months.length - emptyMonths ? held / (months.length - emptyMonths) : 0,
    emptyMonths,
    halves: {
      first: { from: months[0], to: months[half - 1], cagr: firstHalf.cagr, bench: bFirst.cagr },
      second: { from: months[half], to: months[months.length - 1], cagr: secondHalf.cagr, bench: bSecond.cagr },
    },
    picksLog,
  };
}
