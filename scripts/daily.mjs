// 每天收盤後執行：抓證交所開放資料 → 算分數 → 寫 data/snapshot.json
// 資料來源：證交所 OpenAPI（行情、本益比、月營收、損益、營益分析）、證交所三大法人買賣超日報
import { readJSON, writeJSON, getJSON, num, rocDate, isCommon, sma, pct, round, sleep } from './util.mjs';
import { scoreStock, addIndustryStats } from '../lib/score.js';

const OA = 'https://openapi.twse.com.tw/v1';
const KEEP_DAYS = 130;  // 保留的每日收盤筆數
const FLOW_DAYS = 25;   // 保留的法人買賣超天數

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function main() {
  log('抓每日行情');
  const day = await getJSON(`${OA}/exchangeReport/STOCK_DAY_ALL`);
  const date = rocDate(day[0]?.Date);
  if (!date) throw new Error('行情資料沒有日期');
  log('資料日期', date, '筆數', day.length);

  const [bw, rev, eps, margin] = await Promise.all([
    getJSON(`${OA}/exchangeReport/BWIBBU_ALL`),
    getJSON(`${OA}/opendata/t187ap05_L`),
    getJSON(`${OA}/opendata/t187ap14_L`).catch(() => []),
    getJSON(`${OA}/opendata/t187ap17_L`).catch(() => []),
  ]);

  // ---- 每日收盤歷史（滾動保存） ----
  const closes = readJSON('closes.json', { dates: [], s: {} });
  // 回補資料（backfill.mjs 產生）合併進來
  const seed = readJSON('seed-closes.json', null);
  if (seed && !closes.seeded) {
    for (const [code, rows] of Object.entries(seed.s)) {
      const have = new Set((closes.s[code] || []).map((r) => r[0]));
      closes.s[code] = [...rows.filter((r) => !have.has(r[0])), ...(closes.s[code] || [])].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    }
    closes.seeded = seed.generated;
  }
  for (const r of day) {
    const code = r.Code?.trim();
    const c = num(r.ClosingPrice), v = num(r.TradeVolume);
    if (!code || c == null) continue;
    const list = (closes.s[code] ||= []);
    if (list.length && list[list.length - 1][0] === date) list[list.length - 1] = [date, c, v];
    else if (!list.length || list[list.length - 1][0] < date) list.push([date, c, v]);
    if (list.length > KEEP_DAYS) list.splice(0, list.length - KEEP_DAYS);
  }
  if (!closes.dates.includes(date)) closes.dates.push(date);
  closes.dates = closes.dates.slice(-KEEP_DAYS);
  writeJSON('closes.json', closes);

  // ---- 三大法人（證交所 T86），保留最近 FLOW_DAYS 個交易日；第一次執行會往回補 ----
  const flows = readJSON('flows.json', { dates: [], s: {} });
  const want = [];
  const d0 = new Date(date + 'T00:00:00Z');
  for (let i = 0; i < 40 && want.length < FLOW_DAYS; i++) {
    const d = new Date(d0 - i * 86400000);
    const wd = d.getUTCDay();
    if (wd === 0 || wd === 6) continue;
    const iso = d.toISOString().slice(0, 10);
    want.push(iso);
  }
  for (const iso of want) {
    if (flows.dates.includes(iso) || (flows.skip || []).includes(iso)) continue;
    const ymd = iso.replace(/-/g, '');
    try {
      const j = await getJSON(`https://www.twse.com.tw/rwd/zh/fund/T86?date=${ymd}&selectType=ALLBUT0999&response=json`, { tries: 2 });
      if (j.stat !== 'OK' || !Array.isArray(j.data)) { if (iso !== date) (flows.skip ||= []).push(iso); log('T86 無資料', iso); await sleep(3000); continue; }
      const F = j.fields || [];
      const idx = (re, dflt) => { const k = F.findIndex((x) => re.test(x)); return k >= 0 ? k : dflt; };
      const iF = idx(/^外陸資買賣超股數/, 4), iT = idx(/^投信買賣超股數/, 10), iD = idx(/^自營商買賣超股數$/, 11);
      for (const row of j.data) {
        const code = String(row[0]).trim();
        (flows.s[code] ||= {})[iso] = [num(row[iF]) ?? 0, num(row[iT]) ?? 0, num(row[iD]) ?? 0];
      }
      flows.dates.push(iso);
      log('T86', iso, j.data.length);
    } catch (e) { log('T86 失敗', iso, e.message); }
    await sleep(3000);
  }
  flows.dates = [...new Set(flows.dates)].sort().slice(-FLOW_DAYS);
  const keep = new Set(flows.dates);
  for (const code of Object.keys(flows.s)) {
    for (const d of Object.keys(flows.s[code])) if (!keep.has(d)) delete flows.s[code][d];
    if (!Object.keys(flows.s[code]).length) delete flows.s[code];
  }
  flows.skip = (flows.skip || []).filter((d) => d >= want[want.length - 1]);
  writeJSON('flows.json', flows);

  // ---- 整理每檔 ----
  const bwMap = new Map(bw.map((r) => [r.Code?.trim(), r]));
  const revMap = new Map(rev.map((r) => [String(r['公司代號']).trim(), r]));
  const epsMap = new Map(eps.map((r) => [String(r['公司代號']).trim(), r]));
  const mgMap = new Map(margin.map((r) => [String(r['公司代號']).trim(), r]));
  const fKey = (o, re) => { const k = Object.keys(o).find((x) => re.test(x)); return k ? o[k] : null; };
  const revMonth = rev[0] ? String(rev[0]['資料年月']).trim() : null; // 11511
  const fDates = flows.dates;

  const rows = [];
  for (const r of day) {
    const code = r.Code?.trim();
    if (!isCommon(code)) continue;
    const close = num(r.ClosingPrice);
    if (close == null) continue;
    const hist = closes.s[code] || [];
    const cs = hist.map((x) => x[1]);
    const vs = hist.map((x) => x[2] ?? 0);
    const b = bwMap.get(code) || {};
    const rv = revMap.get(code);
    const ep = epsMap.get(code);
    const mg = mgMap.get(code);
    const fl = flows.s[code] || {};
    const sumFlow = (n, k) => { let s = 0, have = 0; for (const d of fDates.slice(-n)) if (fl[d]) { s += fl[d][k]; have++; } return have ? s : null; };
    // 收盤歷史還沒累積到 n 天（剛開始用）時，用已有天數的平均量補齊；不然 20 天的買賣超除以 1 天的量，比例會放大 20 倍
    const volOnDates = (n) => { const want = fDates.slice(-n), set = new Set(want); let s = 0, k = 0; for (const x of hist) if (set.has(x[0])) { s += x[2] ?? 0; k++; } return k && s ? (s / k) * want.length : null; };
    const f = {
      code, name: r.Name?.trim(), ind: rv?.['產業別'] || ep?.['產業別'] || '其他',
      close, chg: num(r.Change), val: num(r.TradeValue), vol: num(r.TradeVolume),
      pe: num(b.PEratio) ?? (b.Code ? 0 : null), pb: num(b.PBratio), dy: num(b.DividendYield),
      revYoY: rv ? num(fKey(rv, /去年同月增減/)) : null,
      revMoM: rv ? num(fKey(rv, /上月比較增減/)) : null,
      revCumYoY: rv ? num(fKey(rv, /前期比較增減/)) : null,
      eps: ep ? num(fKey(ep, /每股盈餘/)) : null,
      epsQ: ep ? `${ep['年度']}Q${ep['季別']}` : null,
      gm: mg ? num(fKey(mg, /^毛利率/)) : null,
      om: mg ? num(fKey(mg, /^營業利益率/)) : null,
      ma20: sma(cs, 20), ma60: sma(cs, 60),
      ret20: cs.length > 20 ? pct(close, cs[cs.length - 21]) : null,
      ret60: cs.length > 60 ? pct(close, cs[cs.length - 61]) : null,
      high60: cs.length >= 20 ? Math.max(...cs.slice(-60)) : null,
      f20: sumFlow(20, 0), t20: sumFlow(20, 1), t5: sumFlow(5, 1), f5: sumFlow(5, 0),
      vol20: volOnDates(20), vol5: volOnDates(5),
      days: cs.length,
    };
    rows.push(f);
  }
  addIndustryStats(rows);

  const out = rows.map((f) => {
    const s = scoreStock(f);
    return {
      c: f.code, n: f.name, i: f.ind, p: f.close, ch: round(f.chg), v: f.val,
      pe: f.pe, pb: f.pb, dy: f.dy, ipe: round(f.indPE, 1), pr: round(s.peRel),
      ry: round(f.revYoY, 1), rm: round(f.revMoM, 1), rc: round(f.revCumYoY, 1), iry: round(f.indRevYoY, 1),
      eps: f.eps, eq: f.epsQ, gm: f.gm, om: f.om,
      m20: round(f.ma20), m60: round(f.ma60), g60: round(s.g60, 1), r20: round(f.ret20, 1), r60: round(f.ret60, 1), h60: f.high60,
      fr: round(s.fr != null ? s.fr * 100 : null, 2), tr: round(s.tr != null ? s.tr * 100 : null, 2),
      f20: f.f20, t20: f.t20, t5: f.t5,
      s: s.total, d: s.dims, cov: s.coverage, days: f.days,
    };
  });

  // 大盤溫度：0050 和季線的距離、全市場站上季線的比例
  const e = closes.s['0050'] || [];
  const ec = e.map((x) => x[1]);
  const above = out.filter((x) => x.g60 != null);
  const market = {
    etf: '0050', close: ec.at(-1) ?? null, ma60: round(sma(ec, 60)),
    ret20: ec.length > 20 ? round(pct(ec.at(-1), ec.at(-21)), 1) : null,
    breadth: above.length ? round((above.filter((x) => x.g60 > 0).length / above.length) * 100, 0) : null,
    breadthN: above.length,
  };

  writeJSON('snapshot.json', {
    date, generated: new Date().toISOString(), revMonth, flowDays: fDates.length, histDays: closes.dates.length,
    market, rows: out,
  });
  log('完成', out.length, '檔');
}

main().catch((e) => { console.error(e); process.exit(1); });
