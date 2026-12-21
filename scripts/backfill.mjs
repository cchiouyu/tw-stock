// 一次性（或每月）回補歷史資料，給回測和趨勢用。資料來源：FinMind 免費 API。
// 免費額度：沒金鑰每小時約 300 次、有免費金鑰約 600 次。這支會自動放慢速度，可以中斷後再跑（會接續）。
// 環境變數：FINMIND_TOKEN（選填）、UNIVERSE（預設 150 檔）、MAX_MINUTES（預設 320）
import fs from 'node:fs';
import path from 'node:path';
import { DATA, readJSON, writeJSON, getJSON, sleep, isCommon, num } from './util.mjs';

const TOKEN = process.env.FINMIND_TOKEN || '';
const N = Number(process.env.UNIVERSE || 150);
const MAX_MIN = Number(process.env.MAX_MINUTES || 320);
const GAP = Number(process.env.GAP_MS || (TOKEN ? 6500 : 12500));
const START = '2018-06-01';
const PER_START = '2018-12-01';
const t0 = Date.now();
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function fm(dataset, id, start) {
  const u = new URL('https://api.finmindtrade.com/api/v4/data');
  u.searchParams.set('dataset', dataset);
  u.searchParams.set('data_id', id);
  u.searchParams.set('start_date', start);
  const headers = TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {};
  for (let i = 0; i < 4; i++) {
    const res = await fetch(u, { headers });
    if (res.status === 402 || res.status === 429) { log('額度用完，等 10 分鐘'); await sleep(600000); continue; }
    const j = await res.json().catch(() => null);
    await sleep(GAP);
    if (j && j.status === 200) return j.data || [];
    if (j && j.status === 402) { log('額度用完，等 10 分鐘'); await sleep(600000); continue; }
    log('FinMind 錯誤', dataset, id, j?.msg || res.status);
  }
  throw new Error(`FinMind 失敗 ${dataset} ${id}`);
}

// 依成交值挑前 N 檔一般股票，加上 0050 當基準
function pickUniverse() {
  const snap = readJSON('snapshot.json', null);
  const fixed = readJSON('universe.json', null); // 固定名單（第一次產生後就沿用，避免每次換股）
  if (fixed?.codes?.length) return fixed.codes;
  if (!snap) throw new Error('請先跑 daily.mjs 產生 snapshot.json');
  const codes = snap.rows.filter((r) => isCommon(r.c) && r.v).sort((a, b) => b.v - a.v).slice(0, N).map((r) => r.c);
  const list = ['0050', ...codes];
  writeJSON('universe.json', { generated: snap.date, rule: `成交值前 ${N} 名（${snap.date}）+ 0050`, codes: list });
  return list;
}

function monthKey(d) { return d.slice(0, 7); }
function prevMonth(ym, k = 1) {
  let [y, m] = ym.split('-').map(Number);
  m -= k;
  while (m <= 0) { m += 12; y--; }
  return `${y}-${String(m).padStart(2, '0')}`;
}

// 每檔算出每個月底的特徵
// 股票分割、減資、面額變更：FinMind 的股價沒有還原這些，除權息資料也不含。
// 台股有 ±10% 漲跌幅限制，相鄰兩天收盤差超過 11% 又不是除權息日，就是參考價被重設了。
// 參考價 = 收盤 − 漲跌價差（spread），調整倍數 = 參考價 ÷ 前一天收盤。
// 例外：新股上市、減資後恢復買賣的前 5 個交易日沒有漲跌幅限制，這幾天的大漲跌是真的，不調整。
// 回傳每一天要乘的倍數（只含分割類，不含除權息）。
function splitFactors(price, divDates, freeDays = 0) {
  const n = price.length, S = new Array(n).fill(1), events = [];
  let freeUntil = freeDays; // 這個索引之前（含）沒有漲跌幅限制
  for (let i = 1; i < n; i++) {
    const c0 = price[i - 1].close, c1 = price[i].close;
    const r = c1 / c0;
    if (r > 0.89 && r < 1.12) continue;
    if (divDates.has(price[i].date)) continue;
    if (i <= freeUntil) continue;
    const ref = c1 - (num(price[i].spread) ?? NaN);
    // spread 不合理（參考價算出來和收盤差超過漲跌幅）就當作那天沒漲跌
    let f = ref > 0 && Math.abs(c1 / ref - 1) <= 0.105 ? ref / c0 : r;
    if (Math.abs(f - 1) < 0.11) continue; // 參考價沒變：真的大漲跌
    events.push({ date: price[i].date, f: Math.round(f * 10000) / 10000 });
    for (let k = 0; k < i; k++) S[k] *= f;
    freeUntil = i + 4; // 恢復買賣後的前 5 天（含這天）沒有漲跌幅限制
  }
  return { S, events };
}

// 上市（櫃）日：FinMind 的本益比只有上市櫃股票才有，興櫃沒有，用第一筆本益比的日期。
// 本益比從 PER_START 開始抓，第一筆落在那個月就表示更早以前就上市了，回傳 null。
function listedSince(per) {
  let d = null;
  for (const r of per) if (r.date && (d == null || r.date < d)) d = r.date;
  return d && d.slice(0, 7) > PER_START.slice(0, 7) ? d : null;
}

function buildFeatures(id, price, divs, rev, per, inst) {
  price = price.filter((p) => p.close > 0).sort((a, b) => (a.date < b.date ? -1 : 1));
  // 上市前的興櫃行情沒有漲跌幅限制、也買不到上市股的條件，不算進回測
  const listed = listedSince(per);
  if (listed) price = price.filter((p) => p.date >= listed);
  const D = price.map((p) => p.date), C = price.map((p) => p.close), V = price.map((p) => p.Trading_Volume || 0);
  // 還原權息：除權息日之前的價格乘上 after/before
  const A = C.slice();
  for (const d of divs) {
    const bp = num(d.before_price), ap = num(d.after_price);
    if (!bp || !ap || ap >= bp) continue;
    const f = ap / bp;
    for (let i = 0; i < D.length && D[i] < d.date; i++) A[i] *= f;
  }
  // 還原分割、減資（0050 在 2025-06-18 一拆四就是這種）
  const { S, events: splits } = splitFactors(price, new Set(divs.map((d) => d.date)), listed ? 4 : 0);
  for (let i = 0; i < A.length; i++) A[i] *= S[i];
  const revMap = new Map(rev.map((r) => [`${r.revenue_year}-${String(r.revenue_month).padStart(2, '0')}`, r.revenue]));
  per.sort((a, b) => (a.date < b.date ? -1 : 1));
  const net = {}; // date → [foreign, trust]
  for (const r of inst) {
    const k = r.name === 'Foreign_Investor' ? 0 : r.name === 'Investment_Trust' ? 1 : -1;
    if (k < 0) continue;
    (net[r.date] ||= [0, 0])[k] += (r.buy || 0) - (r.sell || 0);
  }
  // 月底索引
  const ends = [];
  for (let i = 0; i < D.length; i++) if (i === D.length - 1 || monthKey(D[i + 1]) !== monthKey(D[i])) ends.push(i);
  const lastDate = D[D.length - 1];
  const out = {};
  let pi = 0;
  for (let e = 0; e < ends.length; e++) {
    const i = ends[e];
    const m = monthKey(D[i]);
    if (m < '2019-01') continue;
    const ma = (n) => (i + 1 >= n ? A.slice(i + 1 - n, i + 1).reduce((s, x) => s + x, 0) / n : null);
    const ma20 = ma(20), ma60 = ma(60);
    const nextI = ends[e + 1];
    // 下個月底如果其實是「還沒結束的這個月」，就不算報酬
    const partial = nextI === D.length - 1 && monthKey(lastDate) === new Date().toISOString().slice(0, 7);
    const ret1 = nextI != null && !partial ? A[nextI] / A[i] - 1 : null;
    const r1 = revMap.get(prevMonth(m, 1)), r13 = revMap.get(prevMonth(m, 13));
    let s3 = 0, s15 = 0, ok3 = true;
    for (let k = 1; k <= 3; k++) { const a = revMap.get(prevMonth(m, k)), b = revMap.get(prevMonth(m, k + 12)); if (a == null || !b) ok3 = false; else { s3 += a; s15 += b; } }
    const rm = prevMonth(m, 1), [ry, rmm] = rm.split('-').map(Number);
    let cy = 0, cp = 0, okc = true;
    for (let k = 1; k <= rmm; k++) { const key = `${ry}-${String(k).padStart(2, '0')}`, pk = `${ry - 1}-${String(k).padStart(2, '0')}`; const a = revMap.get(key), b = revMap.get(pk); if (a == null || !b) okc = false; else { cy += a; cp += b; } }
    while (pi + 1 < per.length && per[pi + 1].date <= D[i]) pi++;
    const pr = per[pi] && per[pi].date <= D[i] ? per[pi] : null;
    let f20 = 0, t20 = 0, t5 = 0, vol20 = 0, vol5 = 0, haveInst = false;
    for (let k = Math.max(0, i - 19); k <= i; k++) {
      const n = net[D[k]];
      if (n) { haveInst = true; f20 += n[0]; t20 += n[1]; if (k > i - 5) t5 += n[1]; }
      vol20 += V[k]; if (k > i - 5) vol5 += V[k];
    }
    out[m] = {
      ret1, close: A[i], ma20, ma60,
      ret20: i >= 20 ? (A[i] / A[i - 20] - 1) * 100 : null,
      ret60: i >= 60 ? (A[i] / A[i - 60] - 1) * 100 : null,
      revYoY: r1 != null && r13 ? (r1 / r13 - 1) * 100 : null,
      revYoY3: ok3 && s15 ? (s3 / s15 - 1) * 100 : null,
      revCumYoY: okc && cp ? (cy / cp - 1) * 100 : null,
      // 虧損時 FinMind 的 PER 是 0，和每日資料一樣記成 0（評價分數給 0）
      pe: pr ? (pr.PER > 0 ? pr.PER : 0) : null, pb: pr ? pr.PBR || null : null, dy: pr ? pr.dividend_yield ?? null : null,
      f20: haveInst ? f20 : null, t20: haveInst ? t20 : null, t5: haveInst ? t5 : null, vol20, vol5,
    };
  }
  // 最近 130 個交易日給每日趨勢用：不還原除權息（和證交所每日收盤一致），但分割要還原，不然均線會斷掉
  const k0 = Math.max(0, D.length - 130);
  const seed = D.slice(k0).map((d, k) => [d, Math.round(C[k0 + k] * S[k0 + k] * 100) / 100, V[k0 + k]]);
  return { months: out, seed, splits, listed };
}

// v2：拿掉上市前的興櫃行情、上市後前 5 天不判斷分割。
// 舊版檔案裡有分割紀錄、或開頭幾個月還沒有本益比（上市前）的，要重抓
const HIST_V = 2;
function outdated(h) {
  if ((h.v || 1) >= HIST_V) return false;
  const ms = Object.values(h.months || {});
  return (h.splits?.length > 0) || (ms.length > 0 && ms[0].pe == null && ms.some((x) => x.pe != null));
}

async function main() {
  const uni = pickUniverse();
  log('名單', uni.length, '檔');
  fs.mkdirSync(path.join(DATA, 'hist'), { recursive: true });
  let done = 0, skipped = 0;
  for (const id of uni) {
    const file = `hist/${id}.json`;
    const old = readJSON(file, null);
    if (old && Date.now() - new Date(old.fetched).getTime() < 25 * 86400000 && !outdated(old)) { skipped++; continue; }
    if ((Date.now() - t0) / 60000 > MAX_MIN) { log('時間到，先停（下次會接續）'); break; }
    try {
      const isEtf = !isCommon(id);
      const price = await fm('TaiwanStockPrice', id, START);
      const divs = await fm('TaiwanStockDividendResult', id, START);
      const rev = isEtf ? [] : await fm('TaiwanStockMonthRevenue', id, '2017-06-01');
      const per = isEtf ? [] : await fm('TaiwanStockPER', id, PER_START);
      const inst = isEtf ? [] : await fm('TaiwanStockInstitutionalInvestorsBuySell', id, '2018-10-01');
      if (!price.length) { log('沒有股價', id); continue; }
      const f = buildFeatures(id, price, divs, rev, per, inst);
      writeJSON(file, { id, v: HIST_V, fetched: new Date().toISOString(), ...f });
      done++;
      log('完成', id, `${done + skipped}/${uni.length}`);
    } catch (e) { log('失敗', id, e.message); }
  }
  log('本次完成', done, '已有', skipped);
}

main().catch((e) => { console.error(e); process.exit(1); });
