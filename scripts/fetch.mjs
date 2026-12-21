// 抓原始資料存到 data/raw/（已經抓過的不重抓，可中斷、下次接續）
//   d/YYYY/YYYY-MM-DD.tw.json.gz  上市每日行情＋三大法人     d/…/….tp.json.gz 上櫃
//   x/YYYY-MM-DD.tw.json.gz       月底（和最新一天）的本益比、淨值比、殖利率、融資使用率
//   xr/tw-YYYY.json.gz            除權息參考價（一年一檔）
//   rev/YYYY-MM.json.gz           月營收（上市+上櫃）     q/YYYY-Qn.json.gz 季報（累計損益、權益）
//   tdcc/YYYY-MM-DD.json.gz       集保千張大戶比例（每週）  pledge.json 董監質押（最新）
//   holidays.json                 沒開市的日子              names.json 股票名稱
//   news/YYYY-MM-DD.json.gz       那天的重大訊息頁面（只做提醒，不算分數、不進回測）
// 順序：最新的日期先抓，網頁可以先有最近的資料；回測要等全部抓完。
// 用法：node scripts/fetch.mjs [--minutes 45]   環境變數 START（預設 2018-01-01）、TODAY（測試用）
import fs from 'node:fs';
import { readJSON, writeJSON, readGz, writeGz, exists, twNow, addDays, addMonths, isWeekday } from './util.mjs';
import * as S from './sources.mjs';

const log = (...a) => console.log(new Date().toISOString(), ...a);
const argMin = process.argv.indexOf('--minutes');
const MAX_MIN = Number(argMin > 0 ? process.argv[argMin + 1] : process.env.MAX_MINUTES || 300);
const START = process.env.START || '2018-01-01';
const REV_START = process.env.REV_START || addMonths(START.slice(0, 7), -12);
const t0 = Date.now();
const timeUp = () => (Date.now() - t0) / 60000 > MAX_MIN;

// 最新可以抓的日期：台灣時間 18 點以後（法人資料公布後）才算今天
const now = twNow();
const TODAY = process.env.TODAY || now.date;
const LAST = process.env.TODAY ? TODAY : now.hour >= 18 ? now.date : addDays(now.date, -1);

const dayFile = (d, mk) => `raw/d/${d.slice(0, 4)}/${d}.${mk}.json.gz`;
const xFile = (d, mk) => `raw/x/${d}.${mk}.json.gz`;

const hol = readJSON('raw/holidays.json', { tw: [], tp: [] });
const holSet = { tw: new Set(hol.tw), tp: new Set(hol.tp) };
const suspect = hol.suspect || {}; // 只有一個市場說沒開市的日子：重試 3 次才算數
const names = readJSON('raw/names.json', {});
// 一邊有行情、另一邊說沒開市，多半是網站暫時出錯：先不算休市，下次重抓（同一天第 3 次才算數）
function holidays(count = false) {
  const out = { tw: new Set(holSet.tw), tp: new Set(holSet.tp) };
  for (const [mk, other] of [['tw', 'tp'], ['tp', 'tw']]) for (const d of holSet[mk]) {
    if (hol[mk].includes(d) || !have(other, d)) continue;
    const k = `${mk}${d}`;
    if (count) { suspect[k] = (suspect[k] || 0) + 1; log(mk, d, '只有這邊說沒開市，第', suspect[k], '次'); }
    if ((suspect[k] || 0) < 3) out[mk].delete(d);
  }
  return out;
}
function saveMeta(final = false) {
  const out = holidays(final);
  writeJSON('raw/holidays.json', { tw: [...out.tw].sort(), tp: [...out.tp].sort(), suspect });
  writeJSON('raw/names.json', names);
}

// 所有要抓的交易日（週一到週五，新到舊）
const allDays = [];
for (let d = LAST; d >= START; d = addDays(d, -1)) if (isWeekday(d)) allDays.push(d);
const have = (mk, d) => exists(dayFile(d, mk));

// ---- 除權息參考價（一年一檔，今年的會隨日期更新）----
const xrCache = new Map();
function exRight(mk, d) {
  const y = d.slice(0, 4), file = `raw/xr/${mk}-${y}.json.gz`;
  const key = `${mk}${y}`;
  const old = readGz(file);
  if (old && old.end >= d) return Promise.resolve(old.s);
  if (!xrCache.has(key)) {
    const end = `${y}-12-31` < LAST ? `${y}-12-31` : LAST;
    xrCache.set(key, (mk === 'tw' ? S.twExRight(`${y}-01-01`, end) : S.tpExRight(`${y}-01-01`, end)).then((s) => { writeGz(file, { end, s }); return s; }));
  }
  return xrCache.get(key);
}

// ---- 一天一個市場 ----
async function fetchDay(mk, d) {
  const q = mk === 'tw' ? await S.twQuotes(d) : await S.tpQuotes(d);
  if (!q) {
    if (d < LAST) { holSet[mk].add(d); log(mk, d, '沒開市'); }
    return 'skip';
  }
  const inst = mk === 'tw' ? await S.twInst(d) : await S.tpInst(d);
  if (!inst) { if (d >= addDays(LAST, -3)) return 'skip'; log(mk, d, '沒有法人資料'); }
  const xr = q.some((r) => r.x) ? await exRight(mk, d) : {};
  const o = { d, c: [], p: [], r: [], v: [], a: [], f: [], t: [] };
  for (const r of q) {
    const fi = inst?.get(r.code) || [0, 0];
    o.c.push(r.code); o.p.push(r.close); o.r.push(r.x ? xr[d]?.[r.code] ?? null : r.ref); o.v.push(r.vol); o.a.push(r.val); o.f.push(fi[0]); o.t.push(fi[1]);
    const n = names[r.code];
    if (!n || n[2] <= d) names[r.code] = [r.name, mk, d];
  }
  writeGz(dayFile(d, mk), o);
  return 'ok';
}
async function fetchExtra(mk, d) {
  const x = mk === 'tw' ? await S.twExtra(d) : await S.tpExtra(d);
  writeGz(xFile(d, mk), x);
}

// 月底：該月最後一個交易日（整個月都抓完才算）
function monthEnds(mk) {
  const byMonth = new Map();
  for (const d of allDays) { const m = d.slice(0, 7); if (!byMonth.has(m)) byMonth.set(m, []); byMonth.get(m).push(d); }
  const out = [];
  for (const [m, ds] of byMonth) {
    if (m >= LAST.slice(0, 7)) continue;
    if (!ds.every((d) => have(mk, d) || holSet[mk].has(d))) continue;
    const last = ds.find((d) => have(mk, d)); // ds 是新到舊
    if (last) out.push(last);
  }
  return out;
}

// ---- 一個市場的工作線：最新一天的月底資料 → 每日資料 → 月底資料 ----
async function marketLane(mk, workers) {
  let fails = 0, done = 0;
  const latest = allDays.find((d) => have(mk, d));
  const jobs = [];
  for (const d of allDays) if (!have(mk, d) && !holSet[mk].has(d)) jobs.push(['day', d]);
  let i = 0;
  const work = async () => {
    while (i < jobs.length && !timeUp() && fails < 8) {
      const [kind, d] = jobs[i++];
      try {
        if (kind === 'day') { const r = await fetchDay(mk, d); if (r === 'ok') { done++; if (done % 50 === 0) { log(mk, '已抓', done, '天，到', d); saveMeta(); } } }
        else await fetchExtra(mk, d);
        fails = 0;
      } catch (e) { fails++; log(mk, kind, d, '失敗', e.message); }
    }
  };
  await Promise.all(Array.from({ length: workers }, work));
  // 月底資料（每日都抓完的月份）＋最新一天
  const newest = allDays.find((d) => have(mk, d));
  const ends = [...new Set([newest, ...monthEnds(mk)].filter(Boolean))].filter((d) => !exists(xFile(d, mk)));
  for (const d of ends) {
    if (timeUp() || fails >= 8) break;
    try { await fetchExtra(mk, d); fails = 0; } catch (e) { fails++; log(mk, '月底資料', d, '失敗', e.message); }
  }
  log(mk, '本次新增', done, '天', latest ? `（之前最新 ${latest}）` : '');
}

// ---- 公開資訊觀測站：月營收、季報 ----
const DEADLINE = { 1: '06-15', 2: '09-15', 3: '12-15', 4: '04-15' }; // 含金融業的申報期限再寬限
function revJobs() {
  const out = [];
  for (let m = addMonths(LAST.slice(0, 7), -1); m >= REV_START; m = addMonths(m, -1)) {
    const f = readGz(`raw/rev/${m}.json.gz`);
    const next = addMonths(m, 1);
    // 次月 16 日以後抓的才算完整（10 日前公布，留幾天給更正）
    if (!f || (f.fetched < `${next}-16` && f.fetched !== TODAY)) out.push(m);
  }
  return out;
}
function quarterJobs() {
  const out = [];
  const [ly] = LAST.split('-').map(Number);
  for (let y = ly; y >= Number(REV_START.slice(0, 4)); y--) for (let q = 4; q >= 1; q--) {
    const qEnd = `${y}-${['03-31', '06-30', '09-30', '12-31'][q - 1]}`;
    if (addDays(qEnd, 25) > LAST) continue; // 還沒開始公布
    const dl = q === 4 ? `${y + 1}-${DEADLINE[4]}` : `${y}-${DEADLINE[q]}`;
    const f = readGz(`raw/q/${y}-Q${q}.json.gz`);
    if (!f || (f.fetched < dl && f.fetched !== TODAY)) out.push([y, q]);
  }
  return out;
}
// 重大訊息：最近 NEWS_DAYS 天每天一頁（週末也有）。那天過完以後抓的才算完整，所以平常只抓今天和昨天
const NEWS_DAYS = 30;
const newsFile = (d) => `raw/news/${d}.json.gz`;
function newsJobs() {
  const out = [];
  for (let i = 0; i < NEWS_DAYS; i++) {
    const d = addDays(TODAY, -i), f = readGz(newsFile(d));
    if (!f || f.fetched <= d) out.push(d);
  }
  return out;
}
async function mopsLane() {
  let fails = 0, n = 0;
  for (const d of newsJobs()) {
    if (timeUp() || fails >= 5) break;
    try { const s = await S.mopsNews(d); writeGz(newsFile(d), { fetched: TODAY, s }); n++; fails = 0; }
    catch (e) { fails++; log('重大訊息', d, '失敗', e.message); }
  }
  if (n) log('重大訊息本次', n, '天');
  fails = 0; // 重大訊息頁面壞了也不影響月營收、季報
  for (const m of revJobs()) {
    if (timeUp() || fails >= 5) break;
    try { const r = await S.mopsRevenue(+m.slice(0, 4), +m.slice(5, 7)); writeGz(`raw/rev/${m}.json.gz`, { fetched: TODAY, ...r }); n++; fails = 0; if (n % 12 === 0) log('月營收已抓到', m); }
    catch (e) { fails++; log('月營收', m, '失敗', e.message); }
  }
  for (const [y, q] of quarterJobs()) {
    if (timeUp() || fails >= 5) break;
    try { const s = await S.mopsQuarter(y, q); writeGz(`raw/q/${y}-Q${q}.json.gz`, { fetched: TODAY, s }); n++; fails = 0; log('季報', `${y}Q${q}`, Object.keys(s).length, '家'); }
    catch (e) { fails++; log('季報', `${y}Q${q}`, '失敗', e.message); }
  }
  log('公開資訊觀測站本次', n, '份');
}

// ---- 集保（每週）、董監質押（每月）----
async function otherLane() {
  try {
    const h = await S.tdccHolders();
    if (h && !exists(`raw/tdcc/${h.date}.json.gz`)) { writeGz(`raw/tdcc/${h.date}.json.gz`, h.s); log('集保', h.date, Object.keys(h.s).length, '檔'); }
  } catch (e) { log('集保失敗', e.message); }
  const old = readJSON('raw/pledge.json', null);
  if (!old || old.fetched < addDays(TODAY, -6)) {
    try { const p = await S.pledge(); if (Object.keys(p.s).length) { writeJSON('raw/pledge.json', { fetched: TODAY, ...p }); log('董監質押', p.month, Object.keys(p.s).length, '家'); } }
    catch (e) { log('董監質押失敗', e.message); }
  }
}

function remaining() {
  let n = 0;
  const h = holidays();
  for (const mk of ['tw', 'tp']) {
    n += allDays.filter((d) => d < LAST && !have(mk, d) && !h[mk].has(d)).length;
    n += monthEnds(mk).filter((d) => !exists(xFile(d, mk))).length;
  }
  // 月營收、季報只算過去（已經該公布完）的
  n += revJobs().filter((m) => addMonths(m, 1) + '-16' <= TODAY && !exists(`raw/rev/${m}.json.gz`)).length;
  n += quarterJobs().filter(([y, q]) => !exists(`raw/q/${y}-Q${q}.json.gz`)).length;
  return n;
}

async function main() {
  log('抓資料', START, '~', LAST, `時間上限 ${MAX_MIN} 分鐘`);
  await Promise.all([marketLane('tw', 1), marketLane('tp', S.LANES.tp.conc), mopsLane(), otherLane()]);
  saveMeta(true);
  const left = remaining();
  console.log(`REMAINING ${left}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `remaining=${left}\n`);
}
main().catch((e) => { console.error(e); saveMeta(true); process.exit(1); });
