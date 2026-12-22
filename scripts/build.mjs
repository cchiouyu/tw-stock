// 從 data/raw/ 算出網頁用的資料：
//   data/snapshot.json  最新一天全部上市、上櫃普通股的分數和各項條件
//   data/backtest.json  每月底的條件值和下個月報酬（歷史資料抓齊才產生；輸入沒變就不重算）
// 回測只用「當時已經公布」的資料：
//   股價、法人、融資：月底當天以前
//   月營收：月底用上個月的營收（規定每月 10 日前公布）
//   季報：照法定期限才算公布（Q1 5/16、Q2 8/15（金融業 9/1）、Q3 11/15、年報隔年 4/1）
//   集保大戶：月底以前那一週的資料
// 用法：node scripts/build.mjs   環境變數 START（預設 2018-01-01）、FORCE_BT=1（資料沒抓齊也算回測，測試用）
import fs from 'node:fs';
import crypto from 'node:crypto';
import { ROOT, readJSON, writeJSON, readGz, listDir, round, addDays, addMonths, isWeekday, isCommon } from './util.mjs';
import { scoreStock, addIndustryStats } from '../lib/score.js';
import { PRESETS, runBacktest, presetRisk } from '../lib/backtest.js';

const log = (...a) => console.log(new Date().toISOString(), ...a);
const START = process.env.START || '2018-01-01';
const BT_FROM = process.env.BT_FROM || addMonths(START.slice(0, 7), 12); // 前一年留給年線、52 週高點
const UNIVERSE = Number(process.env.BT_UNIVERSE || 500); // 每月底依 20 日均成交值取前幾名當回測範圍
const MIN_V20 = 10;  // 回測範圍最低 20 日均成交值（百萬元）
const ALIVE = 5;     // 最後一筆成交在 5 個交易日內才算還在交易
const r1 = (x) => round(x, 1), r2 = (x) => round(x, 2);
const bit = (b) => (b == null ? null : b ? 1 : 0);

// ---------------- 讀每日行情 ----------------
const files = [];
for (const y of listDir('raw/d')) for (const f of listDir(`raw/d/${y}`)) {
  const m = f.match(/^(\d{4}-\d{2}-\d{2})\.(tw|tp)\.json\.gz$/);
  if (m) files.push({ d: m[1], mk: m[2], f: `raw/d/${y}/${f}` });
}
files.sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.mk < b.mk ? 1 : -1));
const dates = [...new Set(files.map((x) => x.d))];
if (!dates.length) { console.log('data/raw 還沒有資料，先跑 fetch.mjs'); process.exit(0); }
const dIdx = new Map(dates.map((d, i) => [d, i]));
const LD = dates[dates.length - 1];
const S = new Map(); // code → 這檔有成交的每一天
for (const x of files) {
  const o = readGz(x.f);
  if (!o) { log('讀不到', x.f); continue; }
  const i = dIdx.get(x.d);
  for (let j = 0; j < o.c.length; j++) {
    const c = o.c[j];
    let s = S.get(c);
    if (!s) S.set(c, (s = { c, mk: x.mk, di: [], p: [], r: [], v: [], a: [], f: [], t: [] }));
    if (s.di.length && s.di[s.di.length - 1] === i) continue; // 轉上市那天兩邊都有
    s.mk = x.mk;
    s.di.push(i); s.p.push(o.p[j]); s.r.push(o.r[j] ?? NaN); s.v.push(o.v[j] ?? 0); s.a.push(o.a[j] ?? 0); s.f.push(o.f[j] ?? 0); s.t.push(o.t[j] ?? 0);
  }
}
log('每日行情', dates[0], '~', LD, dates.length, '天', S.size, '檔');

// 還原股價指數 A：每天報酬 = 收盤 ÷ 參考價（交易所公告，除權息、減資、變更面額都已經算進去）。
// 沒有參考價就用前一天收盤；這時如果漲跌超過漲跌幅限制，多半是查不到的除權或減資，當天報酬記 0。
const odd = [];
for (const s of S.values()) {
  const n = s.p.length, A = new Float64Array(n);
  A[0] = 1;
  for (let k = 1; k < n; k++) {
    let base = s.r[k];
    if (!(base > 0)) {
      base = s.p[k - 1];
      // 中間沒成交的日子參考價也可能跟著漲跌停移動，所以每隔一個交易日放寬 10%
      const j = s.p[k] / base, lim = Math.pow(1.105, s.di[k] - s.di[k - 1]);
      if (k >= 5 && (j > lim || j < 1 / lim)) { odd.push(`${s.c} ${dates[s.di[k]]} ${s.p[k - 1]}→${s.p[k]}`); base = s.p[k]; }
    }
    A[k] = A[k - 1] * (s.p[k] / base);
  }
  s.A = A;
}
if (odd.length) log('沒有參考價又超過漲跌幅，當作除權或減資：', odd.length, '筆', odd.slice(-20).join('、'));

function lastIdx(arr, D) {
  let lo = 0, hi = arr.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m] <= D) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans;
}
// 第 D 個交易日收盤後看得到的價量、法人
function priceFeat(s, D) {
  const k = lastIdx(s.di, D);
  if (k < 0 || D - s.di[k] > ALIVE) return null;
  const A = s.A, n = k + 1;
  const mean = (w) => { if (n < w) return null; let x = 0; for (let i = k - w + 1; i <= k; i++) x += A[i]; return x / w; };
  const back = (w) => (k >= w ? (A[k] / A[k - w] - 1) * 100 : null);
  let hi = 0;
  for (let i = Math.max(0, k - 249); i <= k; i++) if (A[i] > hi) hi = A[i];
  const sum = (arr, w) => { let x = 0; for (let i = k; i >= 0 && s.di[i] > D - w; i--) x += arr[i]; return x; };
  const ma20 = mean(20), ma60 = mean(60), ma240 = mean(240);
  return {
    k, A: A[k], close: s.p[k], ref: s.r[k], days: n, ma20, ma60, ma240,
    ret20: back(20), ret60: back(60),
    g240: ma240 ? (A[k] / ma240 - 1) * 100 : null,
    d52: n >= 60 ? (A[k] / hi - 1) * 100 : null, hi52: hi,
    v20: sum(s.a, 20) / 20 / 1000, // 千元 → 百萬元
    vol20: sum(s.v, 20), vol5: sum(s.v, 5), f20: sum(s.f, 20), t20: sum(s.t, 20), t5: sum(s.t, 5),
  };
}

// ---------------- 月營收 ----------------
// 產業別：去掉括號裡的說明，上櫃的「金融業」併到「金融保險業」
const cleanInd = (x) => { const t = String(x || '').replace(/[（(].*$/, '').trim(); return t === '金融業' ? '金融保險業' : t || null; };
const REV = new Map();
for (const f of listDir('raw/rev').sort()) { const m = f.match(/^(\d{4}-\d{2})\.json\.gz$/); if (m) REV.set(m[1], readGz(`raw/rev/${f}`)); }
const indLatest = {};
for (const v of REV.values()) if (v?.ind) for (const c in v.ind) v.ind[c] = indLatest[c] = cleanInd(v.ind[c]);
const revOf = (c, m) => REV.get(m)?.s?.[c] || null;
function revFeat(c, m) {
  const r0 = revOf(c, m);
  if (!r0) return null;
  const yoy = (a) => (a && a[0] != null && a[1] > 0 ? (a[0] / a[1] - 1) * 100 : null);
  const sumYoY = (ms) => {
    let cur = 0, ly = 0;
    for (const x of ms) { const a = revOf(c, x); if (!a || a[0] == null || a[1] == null) return null; cur += a[0]; ly += a[1]; }
    return ly > 0 ? (cur / ly - 1) * 100 : null;
  };
  const prev = revOf(c, addMonths(m, -1));
  const mon = +m.slice(5, 7);
  // 近 12 個月新高：前 11 個月都要有資料
  let hi = true;
  for (let i = 1; i <= 11; i++) { const a = revOf(c, addMonths(m, -i)); if (!a || a[0] == null) { hi = null; break; } if (a[0] > r0[0]) hi = false; }
  // 連續幾個月年增
  let streak = 0;
  for (let i = 0; i < 36; i++) { const a = revOf(c, addMonths(m, -i)); if (a && a[1] > 0 && a[0] > a[1]) streak++; else break; }
  return {
    month: m, revYoY: yoy(r0),
    revYoY3: sumYoY([m, addMonths(m, -1), addMonths(m, -2)]),
    revCumYoY: sumYoY(Array.from({ length: mon }, (_, i) => addMonths(m, -i))),
    revMoM: prev && prev[0] > 0 ? (r0[0] / prev[0] - 1) * 100 : null,
    rh: bit(hi), rs: streak,
  };
}

// ---------------- 季報 ----------------
// 檔案是今年累計（千元）：[營收, 毛利, 營業利益, 歸屬母公司淨利, EPS, 歸屬母公司權益, 一般業?1:0]
const Q = new Map();
for (const f of listDir('raw/q')) { const m = f.match(/^(\d{4})-Q(\d)\.json\.gz$/); if (m) Q.set(`${m[1]}-${m[2]}`, readGz(`raw/q/${f}`)?.s || {}); }
const cum = (c, y, q) => Q.get(`${y}-${q}`)?.[c] || null;
function single(c, y, q, i) {
  const a = cum(c, y, q);
  if (!a || a[i] == null) return null;
  if (q === 1) return a[i];
  const b = cum(c, y, q - 1);
  return b && b[i] != null ? a[i] - b[i] : null;
}
const AVAIL = { 1: '05-16', 2: '08-15', 3: '11-15' };
const availDate = (y, q, fin) => (q === 4 ? `${y + 1}-04-01` : q === 2 && fin ? `${y}-09-01` : `${y}-${AVAIL[q]}`);
// 日期 date 時看得到的最新一季（date = null：不管期限，有資料就用，給每日快照用）
function latestQ(c, date) {
  const ref = date || LD;
  let y = +ref.slice(0, 4), q = Math.ceil(+ref.slice(5, 7) / 3);
  for (let i = 0; i < 8; i++) {
    const a = cum(c, y, q);
    if (a && (!date || availDate(y, q, a[6] === 0) <= date)) return [y, q];
    if (--q === 0) { q = 4; y--; }
  }
  return null;
}
function quarterFeat(c, date) {
  const yq = latestQ(c, date);
  if (!yq) return null;
  const [y, q] = yq;
  const one = (yy, i) => single(c, yy, q, i);
  const rev = one(y, 0), revL = one(y - 1, 0);
  const ratio = (a, b) => (a != null && b > 0 ? (a / b) * 100 : null);
  const gm = ratio(one(y, 1), rev), om = ratio(one(y, 2), rev);
  const gmL = ratio(one(y - 1, 1), revL), omL = ratio(one(y - 1, 2), revL);
  const op = one(y, 2), opL = one(y - 1, 2), ni = one(y, 3), niL = one(y - 1, 3);
  const revQYoY = rev != null && revL > 0 ? (rev / revL - 1) * 100 : null;
  // 營收成長但獲利（營業利益，金融業用淨利）比去年同季低
  const [p, pL] = op != null && opL != null ? [op, opL] : [ni, niL];
  const pd = revQYoY == null || p == null || pL == null ? null : revQYoY > 0 && p < pL;
  // 近四季 ROE = 近四季歸屬母公司淨利 ÷ 平均歸屬母公司權益
  const a = cum(c, y, q);
  let ttm = null;
  if (q === 4) ttm = a[3];
  else { const b = cum(c, y - 1, 4), l = cum(c, y - 1, q); if (a[3] != null && b?.[3] != null && l?.[3] != null) ttm = a[3] + b[3] - l[3]; }
  const eq = a[5], eqL = cum(c, y - 1, q)?.[5];
  const eqAvg = eq > 0 && eqL > 0 ? (eq + eqL) / 2 : eq > 0 ? eq : null;
  return {
    label: `${y}Q${q}`, gm, om, gmYoY: gm != null && gmL != null ? gm - gmL : null, omYoY: om != null && omL != null ? om - omL : null,
    revQYoY, pd: bit(pd), roe: ttm != null && eqAvg ? (ttm / eqAvg) * 100 : null, eps: a[4],
  };
}

// ---------------- 月底資料（本益比、融資使用率）----------------
const XF = { tw: [], tp: [] };
for (const f of listDir('raw/x')) { const m = f.match(/^(\d{4}-\d{2}-\d{2})\.(tw|tp)\.json\.gz$/); if (m) XF[m[2]].push(m[1]); }
for (const k in XF) XF[k].sort();
// date 當天（或前 7 天內最近一天）的資料，兩個市場合併
function xAt(date) {
  const out = { pe: {}, pb: {}, dy: {}, mu: {}, dates: {} };
  for (const mk of ['tw', 'tp']) {
    const d = XF[mk].filter((x) => x <= date && x >= addDays(date, -7)).pop();
    if (!d) continue;
    const x = readGz(`raw/x/${d}.${mk}.json.gz`) || {};
    for (const k of ['pe', 'pb', 'dy', 'mu']) Object.assign(out[k], x[k] || {});
    out.dates[mk] = d;
  }
  return out;
}

// ---------------- 集保大戶（每週）----------------
const TD = listDir('raw/tdcc').map((f) => f.slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
const TDS = new Map(TD.map((d) => [d, readGz(`raw/tdcc/${d}.json.gz`) || {}]));
// before 之前（不含）的週資料：最新比例、連續增加幾週、比上週增減
function holderFeat(c, weeks) {
  if (!weeks.length) return null;
  const v = (i) => TDS.get(weeks[i])?.[c];
  const last = weeks.length - 1;
  if (v(last) == null) return null;
  let streak = 0;
  for (let i = last; i > 0; i--) {
    const gap = (Date.parse(weeks[i]) - Date.parse(weeks[i - 1])) / 86400000;
    if (gap > 10 || v(i - 1) == null || !(v(i) > v(i - 1))) break;
    streak++;
  }
  return { bp: v(last), bs: streak, bd: last > 0 && v(last - 1) != null ? v(last) - v(last - 1) : null };
}

const names = readJSON('raw/names.json', {});
const pledge = readJSON('raw/pledge.json', null);

// 一檔在某一天的全部欄位（回測和快照共用）
function features(s, D, { revMonth, qDate, x, weeks, pl }) {
  const pf = priceFeat(s, D);
  if (!pf) return null;
  const c = s.c;
  // 快照：每檔用自己最新公布的月營收；回測：固定用上個月
  let rv = null;
  if (revMonth) rv = revFeat(c, revMonth);
  else for (let i = 1; i <= 3 && !rv; i++) rv = revFeat(c, addMonths(dates[D].slice(0, 7), -i));
  const qf = quarterFeat(c, qDate);
  const h = holderFeat(c, weeks);
  return {
    code: c, mk: s.mk, pf, rv, qf,
    ind: (revMonth ? REV.get(revMonth)?.ind?.[c] : null) || indLatest[c] || '其他',
    // 給 scoreStock 和 passes 的欄位
    close: pf.A, ma20: pf.ma20, ma60: pf.ma60, ret20: pf.ret20, ret60: pf.ret60,
    f20: pf.f20, t20: pf.t20, t5: pf.t5, vol20: pf.vol20, vol5: pf.vol5,
    pe: c in x.pe ? x.pe[c] : null, pb: x.pb[c] ?? null, dy: x.dy[c] ?? null, mu: x.mu[c] ?? null,
    revYoY: rv?.revYoY ?? null, revYoY3: rv?.revYoY3 ?? null, revCumYoY: rv?.revCumYoY ?? null, revMoM: rv?.revMoM ?? null,
    rh: rv?.rh ?? null, rs: rv?.rs ?? null,
    om: qf?.om ?? null, gmYoY: qf?.gmYoY ?? null, omYoY: qf?.omYoY ?? null, roe: qf?.roe ?? null, pd: qf?.pd ?? null,
    d52: pf.d52, g240: pf.g240, v20: pf.v20, pl: pl?.[c] ?? null, bs: h?.bs ?? null, bp: h?.bp ?? null, bd: h?.bd ?? null,
  };
}
function scored(rows) {
  addIndustryStats(rows);
  for (const f of rows) { const sc = scoreStock(f); Object.assign(f, { score: sc.total, dims: sc.dims, cov: sc.coverage, peRel: sc.peRel, g60: sc.g60, fr: sc.fr, tr: sc.tr }); }
  return rows;
}
const common = [...S.values()].filter((s) => isCommon(s.c));

// ---------------- 回補進度 ----------------
const hol = readJSON('raw/holidays.json', { tw: [], tp: [] });
const have = { tw: new Set(), tp: new Set() };
for (const x of files) have[x.mk].add(x.d);
const hist = { start: START, latest: LD, markets: {} };
for (const mk of ['tw', 'tp']) {
  const holi = new Set(hol[mk]);
  let total = 0, got = 0;
  // 最近 7 天可能還在等法人資料，不算缺
  for (let d = START; d <= addDays(LD, -7); d = addDays(d, 1)) if (isWeekday(d) && !holi.has(d)) { total++; if (have[mk].has(d)) got++; }
  hist.markets[mk] = { have: got, total, first: [...have[mk]].sort()[0] || null };
}
hist.complete = Object.values(hist.markets).every((m) => m.have >= m.total);
hist.pct = Math.floor((100 * (hist.markets.tw.have + hist.markets.tp.have)) / Math.max(1, hist.markets.tw.total + hist.markets.tp.total));

// ---------------- 每日快照 ----------------
function buildSnapshot() {
  const D = dates.length - 1;
  const x = xAt(LD);
  const rows = scored(common.map((s) => features(s, D, { revMonth: null, qDate: null, x, weeks: TD, pl: pledge?.s })).filter(Boolean));
  const out = rows.map((f) => {
    const { pf, rv, qf } = f;
    const toPx = (a) => (a == null ? null : r2((a / pf.A) * pf.close)); // 還原指數換回今天的股價
    return {
      c: f.code, n: names[f.code]?.[0] || f.code, i: f.ind, mk: f.mk, p: pf.close,
      ch: pf.ref > 0 ? r2(pf.close - pf.ref) : null, v20: r1(f.v20),
      pe: f.pe, pb: f.pb, dy: f.dy, ipe: r1(f.indPE), pr: r2(f.peRel),
      ry: r1(f.revYoY), rm: r1(f.revMoM), rc: r1(f.revCumYoY), ry3: r1(f.revYoY3), iry: r1(f.indRevYoY), rmo: rv?.month ?? null, rh: f.rh, rs: f.rs,
      eps: qf?.eps ?? null, eq: qf?.label ?? null, gm: r1(qf?.gm), om: r1(qf?.om), gmy: r1(f.gmYoY), omy: r1(f.omYoY), roe: r1(f.roe), pd: f.pd, qry: r1(qf?.revQYoY),
      m20: toPx(pf.ma20), m60: toPx(pf.ma60), m240: toPx(pf.ma240), g60: r1(f.g60), g240: r1(f.g240), r20: r1(f.ret20), r60: r1(f.ret60),
      d52: r1(f.d52), h52: toPx(pf.hi52),
      fr: r2(f.fr != null ? f.fr * 100 : null), tr: r2(f.tr != null ? f.tr * 100 : null), f20: f.f20, t20: f.t20, t5: f.t5,
      mu: f.mu, pl: f.pl, bp: f.bp, bs: f.bs, bd: r2(f.bd),
      s: f.score, d: f.dims, cov: f.cov, days: pf.days,
    };
  });
  // 大盤溫度：0050 和季線的距離、全市場站上季線的比例
  const e = S.get('0050'), ef = e && priceFeat(e, D);
  const above = out.filter((r) => r.g60 != null);
  const market = {
    etf: '0050', close: ef?.close ?? null, ma60: ef?.ma60 ? r2((ef.ma60 / ef.A) * ef.close) : null,
    ret20: r1(ef?.ret20), breadth: above.length ? Math.round((above.filter((r) => r.g60 > 0).length / above.length) * 100) : null, breadthN: above.length,
  };
  // ETF（目前只有 0050）：給持股健檢和細節頁看股價趨勢、法人，不打分數，也不進選股和回測
  const etfs = [];
  if (ef) {
    const toPx = (a) => (a == null ? null : r2((a / ef.A) * ef.close)), ratio = (a, b) => (b > 0 ? r2((a / b) * 100) : null);
    etfs.push({
      c: '0050', n: names['0050']?.[0] || '0050', i: 'ETF', mk: 'tw', etf: 1, p: ef.close, ch: ef.ref > 0 ? r2(ef.close - ef.ref) : null, v20: r1(ef.v20),
      m20: toPx(ef.ma20), m60: toPx(ef.ma60), m240: toPx(ef.ma240), g60: r1(ef.ma60 ? (ef.A / ef.ma60 - 1) * 100 : null), g240: r1(ef.g240),
      r20: r1(ef.ret20), r60: r1(ef.ret60), d52: r1(ef.d52), h52: toPx(ef.hi52),
      fr: ratio(ef.f20, ef.vol20), tr: ratio(ef.t20, ef.vol20), f20: ef.f20, t20: ef.t20, t5: ef.t5, s: null, days: ef.days,
    });
  }
  const count = (k) => { const m = {}; for (const r of out) if (r[k]) m[r[k]] = (m[r[k]] || 0) + 1; return Object.entries(m).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null; };
  const revMonth = count('rmo');
  for (const r of out) if (r.rmo === revMonth) delete r.rmo;
  const snap = {
    date: LD, generated: new Date().toISOString(), revMonth, quarter: count('eq'), xDates: x.dates,
    tdcc: TD.at(-1) ?? null, tdccFirst: TD[0] ?? null, tdccWeeks: TD.length, pledgeMonth: pledge?.month ?? null, hist, market, rows: out, etfs,
  };
  writeJSON('snapshot.json', snap);
  log('快照', LD, out.length, '檔（上市', out.filter((r) => r.mk === 'tw').length, '、上櫃', out.filter((r) => r.mk === 'tp').length, '）');
  return snap;
}

// ---------------- 回測 ----------------
// 只放條件和排序會用到的欄位（lib/backtest.js 的 passes、RANKS）
const COLS = ['code', 'ret1', 'score', 'revYoY', 'peRel', 'dy', 'g60', 'ret60', 'fr', 'tr',
  'gmYoY', 'omYoY', 'roe', 'pd', 'rh', 'rs', 'd52', 'g240', 'mu', 'v20', 'bs'];
function btRow(f, ret1) {
  return [f.code, ret1 != null ? round(ret1, 4) : null, f.score, r1(f.revYoY), r2(f.peRel), f.dy,
    r1(f.g60), r1(f.ret60), f.fr != null ? r2(f.fr * 100) : null, f.tr != null ? r2(f.tr * 100) : null,
    r1(f.gmYoY), r1(f.omYoY), r1(f.roe), f.pd, f.rh, f.rs, r1(f.d52), r1(f.g240), f.mu, r1(f.v20), f.bs];
}
function monthEnds() {
  const last = new Map();
  for (let i = 0; i < dates.length; i++) last.set(dates[i].slice(0, 7), i);
  return [...last].filter(([m]) => m < LD.slice(0, 7)).map(([m, i]) => ({ m, D: i, date: dates[i] }));
}
// 回測用到的輸入（只算到最後一個完整月底為止，所以每天更新最新資料不會讓回測重算，一個月才變一次）
function signature(ends) {
  const h = crypto.createHash('md5');
  for (const f of ['scripts/build.mjs', 'lib/score.js', 'lib/backtest.js']) h.update(fs.readFileSync(`${ROOT}/${f}`));
  const end = ends.at(-1)?.date || '', revMax = end ? addMonths(end.slice(0, 7), -1) : '';
  const qUsed = (f) => { const m = f.match(/^(\d{4})-Q(\d)/); return m && availDate(+m[1], +m[2], false) <= end; };
  h.update(JSON.stringify([START, BT_FROM, UNIVERSE, ends.map((e) => e.date),
    [...REV].filter(([m]) => m <= revMax).map(([m, v]) => [m, v?.fetched]),
    listDir('raw/q').sort().filter(qUsed).map((f) => [f, readGz(`raw/q/${f}`)?.fetched]),
    TD.filter((d) => d < end), XF.tw.filter((d) => d <= end), XF.tp.filter((d) => d <= end)]));
  return h.digest('hex');
}
function buildBacktest() {
  const ends = monthEnds();
  const sig = signature(ends);
  const old = readJSON('backtest.json', null);
  if (old?.sig === sig) { log('回測資料沒有變，不重算'); return old; }
  const use = ends.filter((e) => e.m >= BT_FROM);
  const data = {}, bench = { '0050': {} };
  let rows = 0;
  const e0050 = S.get('0050');
  const ret = (s, D1, D2) => { const k1 = lastIdx(s.di, D1), k2 = lastIdx(s.di, D2); return k1 < 0 ? null : s.A[k2] / s.A[k1] - 1; };
  for (let j = 0; j < use.length; j++) {
    const e = use[j], next = ends[ends.indexOf(e) + 1];
    const x = xAt(e.date);
    const weeks = TD.filter((d) => d < e.date);
    const all = scored(common.map((s) => features(s, e.D, { revMonth: addMonths(e.m, -1), qDate: e.date, x, weeks, pl: null })).filter(Boolean));
    const uni = all.filter((f) => f.v20 >= MIN_V20).sort((a, b) => b.v20 - a.v20).slice(0, UNIVERSE);
    data[e.m] = uni.map((f) => btRow(f, next ? ret(S.get(f.code), e.D, next.D) : null));
    // 檢查用：DEBUG_CODE=2330 印出每個月底用到的月營收月份、季報季別
    const dbg = process.env.DEBUG_CODE && all.find((f) => f.code === process.env.DEBUG_CODE);
    if (dbg) console.log(e.date, '營收', dbg.rv?.month, '季報', dbg.qf?.label, 'ROE', r1(dbg.roe), '毛利率差', r1(dbg.gmYoY), '距高點', r1(dbg.d52), '年線', r1(dbg.g240), '在範圍', uni.includes(dbg), '下月', next ? r2(ret(S.get(dbg.code), e.D, next.D) * 100) : null);
    rows += uni.length;
    if (e0050 && next) { const r = ret(e0050, e.D, next.D); if (r != null) bench['0050'][e.m] = round(r, 4); }
  }
  // 整欄都沒資料的欄位拿掉（例如集保大戶還沒累積到回測期間）
  const keepCol = COLS.map((c, i) => i < 2 || Object.values(data).some((rs) => rs.some((r) => r[i] != null)));
  const cols = COLS.filter((_, i) => keepCol[i]);
  for (const m in data) data[m] = data[m].map((r) => r.filter((_, i) => keepCol[i]));
  const bt = {
    generated: new Date().toISOString(), sig, complete: hist.complete,
    rule: `每月底 20 日均成交值前 ${UNIVERSE} 名的上市櫃普通股`, universe: UNIVERSE,
    cols, months: use.map((e) => e.m), monthEnd: Object.fromEntries(use.map((e) => [e.m, e.date])), data, bench,
  };
  bt.presetResults = PRESETS.map((p) => {
    const r = runBacktest(bt, { ...p, risk: presetRisk(p) });
    const n = r.months.length;
    return { id: p.id, cagr: round(r.cagr, 4), mdd: round(r.mdd, 4), win: round(r.winRate, 3), bench: round(r.bench.cagr, 4),
      h1: round(r.halves.first.cagr - r.halves.first.bench, 4), h2: round(r.halves.second.cagr - r.halves.second.bench, 4),
      empty: r.emptyMonths, months: n, ...(r.emptyMonths > n / 2 ? { noData: true } : {}) }; // 一半以上的月份選不到股票（多半是資料還沒累積），不算結果
  });
  writeJSON('backtest.json', bt);
  log('回測', use[0]?.m, '~', use.at(-1)?.m, use.length, '個月', rows, '筆', `${(fs.statSync(`${ROOT}/data/backtest.json`).size / 1e6).toFixed(1)}MB`);
  console.table(bt.presetResults);
  return bt;
}

buildSnapshot();
if (hist.complete || process.env.FORCE_BT === '1') buildBacktest();
else log(`歷史資料回補中（${hist.pct}%），先不算回測`);
