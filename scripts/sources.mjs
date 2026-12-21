// 各資料來源的抓取和解析。全部是免費、一次拿到「某一天（某一月、某一季）全部股票」的整批資料。
//   證交所（上市）：每日收盤行情 MI_INDEX、三大法人 T86、本益比 BWIBBU_d、融資融券 MI_MARGN、除權息 TWT49U
//   櫃買中心（上櫃）：每日收盤行情、三大法人、本益比、融資融券、除權息
//   公開資訊觀測站：月營收彙總表、綜合損益彙總表、資產負債彙總表（上市、上櫃各一份）
//   集保結算所：股權分散表（只有最新一週）
//   證交所、櫃買 OpenAPI：董監事持股和設質（只有最新一個月）
import { num, sleep, rocAny } from './util.mjs';

const UA = 'Mozilla/5.0 tw-stock-checkup';
const log = (...a) => console.log(new Date().toISOString(), ...a);

// 每個網站各自限速：gap = 兩次請求開始的最短間隔，conc = 同時最多幾個，timeout = 一次請求最多等多久
export class Lane {
  constructor(name, gap, conc = 1, timeout = 120000) { Object.assign(this, { name, gap, conc, timeout, active: 0, next: 0, waiters: [] }); }
  async run(fn) {
    while (this.active >= this.conc) await new Promise((r) => this.waiters.push(r));
    this.active++;
    try {
      const wait = this.next - Date.now();
      this.next = Math.max(Date.now(), this.next) + this.gap;
      if (wait > 0) await sleep(wait);
      return await fn();
    } finally { this.active--; this.waiters.shift()?.(); }
  }
}
export const LANES = {
  tw: new Lane('證交所', Number(process.env.TW_GAP_MS ?? 2300)), // 證交所限制每 5 秒最多 3 次
  // 櫃買大多 1 秒內回，但約四分之一會卡住不回（新舊網址都一樣）：等 15 秒就放棄重試，
  // 同時多開幾個，卡住幾個也不會整條停住；兩次請求的最短間隔不變，所以不會抓得比較兇
  tp: new Lane('櫃買', Number(process.env.TP_GAP_MS ?? 1200), Number(process.env.TP_CONC ?? 6), 15000),
  mops: new Lane('公開資訊觀測站', Number(process.env.MOPS_GAP_MS ?? 4500)),
  other: new Lane('其他', 1000),
};

// 抓網址。被擋（回 HTML、429）就等久一點再試
async function get(lane, url, { body, tries = 4, timeout = lane.timeout, raw = false } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await lane.run(async () => {
        const res = await fetch(url, {
          method: body ? 'POST' : 'GET', body,
          headers: { 'User-Agent': UA, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}) },
          signal: AbortSignal.timeout(timeout),
        });
        if (res.status === 429 || res.status === 403) { const e = new Error(`HTTP ${res.status}`); e.block = true; throw e; }
        if (res.status === 404) { const e = new Error('HTTP 404'); e.final = true; throw e; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = Buffer.from(await res.arrayBuffer());
        if (raw) return buf;
        const text = buf.toString('utf8');
        try { return JSON.parse(text); } catch { const e = new Error(`不是 JSON：${text.slice(0, 80)}`); e.block = /<html|請勿|頻繁/i.test(text); throw e; }
      });
    } catch (e) {
      last = e;
      if (e.final) break; // 404 不用重試
      log('重試', lane.name, i + 1, e.message, url.slice(0, 120));
      await sleep(e.block ? 60000 * (i + 1) : 5000 * (i + 1));
    }
  }
  throw last;
}

const ymd = (iso) => iso.replace(/-/g, '');
const slash = (iso) => encodeURIComponent(iso.replace(/-/g, '/'));
const field = (fields, re, dflt = -1) => { const k = (fields || []).findIndex((x) => re.test(String(x).trim())); return k >= 0 ? k : dflt; };
const tableWith = (j, re) => (j.tables || []).find((t) => (t.fields || []).some((f) => re.test(String(f).trim())) && (t.data || []).length);
const keep = (code) => /^[1-9]\d{3}$/.test(code) || code === '0050';
const lots = (shares) => (shares == null ? null : Math.round(shares / 1000)); // 股 → 張
const thousand = (v) => (v == null ? null : Math.round(v / 1000));            // 元 → 千元

// ---------------- 證交所 ----------------
// 每日收盤行情。回傳 null = 沒開市；ref = 當天的參考價（漲跌是相對參考價算的；除權息日標 X，參考價要另外查）
export async function twQuotes(iso) {
  const j = await get(LANES.tw, `https://www.twse.com.tw/rwd/zh/afterTrading/MI_INDEX?date=${ymd(iso)}&type=ALLBUT0999&response=json`);
  if (j.stat !== 'OK') return null;
  const t = tableWith(j, /^證券代號$/);
  if (!t) return null;
  const F = t.fields, iC = field(F, /^證券代號$/), iN = field(F, /^證券名稱$/), iP = field(F, /^收盤價$/), iV = field(F, /^成交股數$/),
    iA = field(F, /^成交金額$/), iS = field(F, /^漲跌\(\+\/-\)$/), iD = field(F, /^漲跌價差$/);
  const rows = [];
  for (const r of t.data) {
    const code = String(r[iC]).trim();
    if (!keep(code)) continue;
    const close = num(r[iP]);
    if (close == null) continue; // 當天沒成交
    const sign = String(r[iS]);
    const d = num(r[iD]) ?? 0;
    const x = sign.includes('X');
    const ref = x ? null : +(close - (sign.includes('-') ? -d : sign.includes('+') ? d : 0)).toFixed(4);
    rows.push({ code, name: String(r[iN]).trim(), close, ref, x, vol: lots(num(r[iV])), val: thousand(num(r[iA])) });
  }
  return rows;
}
// 三大法人買賣超（張）。Map code → [外資, 投信]
export async function twInst(iso) {
  const j = await get(LANES.tw, `https://www.twse.com.tw/rwd/zh/fund/T86?date=${ymd(iso)}&selectType=ALLBUT0999&response=json`);
  if (j.stat !== 'OK' || !Array.isArray(j.data)) return null;
  const F = j.fields || [];
  const iF = field(F, /^外(陸)?資買賣超股數/, 4), iT = field(F, /^投信買賣超股數/, 10);
  const m = new Map();
  for (const r of j.data) { const c = String(r[0]).trim(); if (keep(c)) m.set(c, [lots(num(r[iF]) ?? 0), lots(num(r[iT]) ?? 0)]); }
  return m;
}
// 月底才抓：本益比、淨值比、殖利率、融資使用率
export async function twExtra(iso) {
  const out = { pe: {}, pb: {}, dy: {}, mu: {} };
  const j = await get(LANES.tw, `https://www.twse.com.tw/rwd/zh/afterTrading/BWIBBU_d?date=${ymd(iso)}&selectType=ALL&response=json`);
  if (j.stat === 'OK') {
    const F = j.fields || [], iC = field(F, /^證券代號$/, 0), iPE = field(F, /^本益比$/), iPB = field(F, /^股價淨值比$/), iDY = field(F, /^殖利率/);
    for (const r of j.data || []) {
      const c = String(r[iC]).trim(); if (!keep(c)) continue;
      // 證交所本益比 0 或 '-' 表示虧損
      out.pe[c] = num(r[iPE]) ?? 0; out.pb[c] = num(r[iPB]); out.dy[c] = num(r[iDY]);
    }
  }
  const m = await get(LANES.tw, `https://www.twse.com.tw/rwd/zh/marginTrading/MI_MARGN?date=${ymd(iso)}&selectType=ALL&response=json`);
  const t = m.stat === 'OK' && tableWith(m, /^代號$/);
  if (t) {
    const F = t.fields, iBal = field(F, /^今日餘額$/), iLim = field(F, /限額$/);
    for (const r of t.data) {
      const c = String(r[0]).trim(); if (!keep(c)) continue;
      const bal = num(r[iBal]), lim = num(r[iLim]);
      if (bal != null && lim > 0) out.mu[c] = +((bal / lim) * 100).toFixed(2);
    }
  }
  return out;
}
// 除權息參考價有兩欄：「除權息參考價」假設股東照認購價參加現金增資（新股要幾週後才拿得到，而且要另外繳錢），
// 「減除股利參考價」只扣現金和股票股利，等於不認購、放棄認購權，也是交易所開盤競價的基準。
// 用減除股利參考價比較保守：不會在除權當天算出還拿不到的增資獲利（曾經有一天 +62% 的例子），
// 代價是有現金增資的股票少算認購權的價值（通常 1～3%）。現金增資除權日跌停是用除權息參考價算的，所以可能跌超過 10%。
const exRefCol = (F) => { const k = field(F, /^減除股利參考價$/); return k >= 0 ? k : field(F, /^除權息參考價$/, 4); };
// 不比價（X）那天的參考價：除權息、減資恢復買賣、變更面額恢復買賣、ETF 分割四張表合併。{ 'YYYY-MM-DD': { code: ref } }
export async function twExRight(from, to) {
  const out = {};
  for (const [url, refCol] of [
    [`https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate=${ymd(from)}&endDate=${ymd(to)}&response=json`, exRefCol],
    [`https://www.twse.com.tw/rwd/zh/reducation/TWTAUU?startDate=${ymd(from)}&endDate=${ymd(to)}&response=json`, (F) => field(F, /^恢復買賣參考價$/, 4)],
    [`https://www.twse.com.tw/rwd/zh/change/TWTB8U?startDate=${ymd(from)}&endDate=${ymd(to)}&response=json`, (F) => field(F, /^恢復買賣參考價$/, 4)],
    [`https://www.twse.com.tw/rwd/zh/split/TWTCAU?startDate=${ymd(from)}&endDate=${ymd(to)}&response=json`, (F) => field(F, /^恢復買賣參考價$/, 5)], // ETF 分割
  ]) {
    const j = await get(LANES.tw, url);
    if (j.stat !== 'OK') continue;
    const F = j.fields || [], iD = field(F, /^(資料日期|恢復買賣日期)$/, 0), iC = field(F, /^(股票|ETF)代號$/, 1), iR = refCol(F);
    for (const r of j.data || []) { const d = rocAny(r[iD]), c = String(r[iC]).trim(), ref = num(r[iR]); if (d && keep(c) && ref) (out[d] ||= {})[c] = ref; }
  }
  return out;
}

// ---------------- 櫃買中心 ----------------
export async function tpQuotes(iso) {
  const j = await get(LANES.tp, `https://www.tpex.org.tw/www/zh-tw/afterTrading/otc?date=${slash(iso)}&type=EW&response=json`);
  const t = (j.tables || [])[0];
  if (!t || !(t.data || []).length) return null;
  const F = t.fields.map((x) => String(x).trim()), iC = field(F, /^代號$/, 0), iN = field(F, /^名稱$/, 1), iP = field(F, /^收盤$/, 2), iS = field(F, /^漲跌$/, 3),
    iV = field(F, /^成交股數$/), iA = field(F, /成交金額/);
  const rows = [];
  for (const r of t.data) {
    const code = String(r[iC]).trim();
    if (!keep(code)) continue;
    const close = num(r[iP]);
    if (close == null) continue;
    const chg = num(String(r[iS]).replace(/^\+/, '').trim());
    const x = chg == null && /除/.test(String(r[iS]));
    rows.push({ code, name: String(r[iN]).trim(), close, ref: chg != null ? +(close - chg).toFixed(4) : null, x, vol: lots(num(r[iV])), val: thousand(num(r[iA])) });
  }
  return rows;
}
export async function tpInst(iso) {
  const j = await get(LANES.tp, `https://www.tpex.org.tw/www/zh-tw/insti/dailyTrade?type=Daily&sect=EW&date=${slash(iso)}&response=json`);
  const t = (j.tables || []).find((x) => (x.data || []).length);
  if (!t) return null;
  const F = (t.fields || []).map((x) => String(x).trim());
  // 新版 24 欄：外資(不含自營) 2-4、外資自營 5-7、外資合計 8-10、投信 11-13…；舊版 16 欄有欄名
  let iF = 4, iT = 13;
  if (F.length < 24) { iF = field(F, /^外資及陸資(淨買|買賣超)股數/, 4); iT = field(F, /^投信(淨買|買賣超)股數/, 7); }
  const m = new Map();
  for (const r of t.data) { const c = String(r[0]).trim(); if (keep(c)) m.set(c, [lots(num(r[iF]) ?? 0), lots(num(r[iT]) ?? 0)]); }
  return m;
}
export async function tpExtra(iso) {
  const out = { pe: {}, pb: {}, dy: {}, mu: {} };
  const j = await get(LANES.tp, `https://www.tpex.org.tw/www/zh-tw/afterTrading/peQryDate?date=${slash(iso)}&response=json`);
  const t = (j.tables || []).find((x) => (x.data || []).length);
  if (t) {
    const F = t.fields.map((x) => String(x).trim()), iPE = field(F, /^本益比$/), iPB = field(F, /^股價淨值比$/), iDY = field(F, /^殖利率/);
    for (const r of t.data) { const c = String(r[0]).trim(); if (!keep(c)) continue; out.pe[c] = num(r[iPE]) ?? 0; out.pb[c] = num(r[iPB]); out.dy[c] = num(r[iDY]); }
  }
  const m = await get(LANES.tp, `https://www.tpex.org.tw/www/zh-tw/margin/balance?date=${slash(iso)}&response=json`);
  const t2 = (m.tables || []).find((x) => (x.data || []).length);
  if (t2) {
    const F = t2.fields.map((x) => String(x).trim()), iU = field(F, /^資使用率/), iBal = field(F, /^資餘額$/), iLim = field(F, /^資限額$/);
    for (const r of t2.data) {
      const c = String(r[0]).trim(); if (!keep(c)) continue;
      const u = num(r[iU]), bal = num(r[iBal]), lim = num(r[iLim]);
      const v = u ?? (bal != null && lim > 0 ? (bal / lim) * 100 : null);
      if (v != null) out.mu[c] = +v.toFixed(2);
    }
  }
  return out;
}
export async function tpExRight(from, to) {
  const j = await get(LANES.tp, `https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate=${slash(from)}&endDate=${slash(to)}&response=json`, { timeout: 120000 }); // 一整年，比較慢
  const out = {};
  const t = (j.tables || [])[0];
  if (!t) return out;
  const F = t.fields.map((x) => String(x).trim()), iD = field(F, /^除權息日期$/, 0), iC = field(F, /^代號$/, 1), iR = exRefCol(F);
  for (const r of t.data || []) { const d = rocAny(r[iD]), c = String(r[iC]).trim(), ref = num(r[iR]); if (d && keep(c) && ref) (out[d] ||= {})[c] = ref; }
  return out;
}

// ---------------- 公開資訊觀測站 ----------------
// 頁面可能是 Big5 或 UTF-8
function decode(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch { return new TextDecoder('big5').decode(buf); }
}
const strip = (s) => s.replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();
function rowsOf(html) {
  return [...html.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => ({ at: m.index, cells: [...m[1].matchAll(/<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi)].map((c) => strip(c[1])) }));
}

// 月營收彙總表：{ code: [當月營收, 去年當月營收] }（千元）、產業別
export async function mopsRevenue(year, month) {
  const roc = year - 1911, s = {}, ind = {};
  for (const mk of ['sii', 'otc']) for (const kind of [0, 1]) { // 0 國內公司、1 國外（KY）公司
    const buf = await get(LANES.mops, `https://mopsov.twse.com.tw/nas/t21/${mk}/t21sc03_${roc}_${month}_${kind}.html`, { raw: true }).catch((e) => { if (kind === 1) return null; throw e; });
    if (!buf) continue;
    const html = decode(buf);
    const marks = [...html.matchAll(/產業別：([^<\s&]+)/g)].map((m) => [m.index, m[1]]);
    for (const { at, cells } of rowsOf(html)) {
      if (!/^\d{4}$/.test(cells[0] || '')) continue;
      const cur = num(cells[2]), ly = num(cells[4]);
      if (cur == null) continue;
      s[cells[0]] = [cur, ly];
      let name = null; for (const [i, n] of marks) { if (i < at) name = n; else break; }
      if (name) ind[cells[0]] = name;
    }
  }
  return { s, ind };
}

// 綜合損益表、資產負債表彙總（上市+上櫃），損益是「今年累計」，單位千元
// 回傳 { code: [營收, 毛利, 營業利益, 歸屬母公司淨利, 每股盈餘(累計), 歸屬母公司權益, 一般業?1:0] }
export async function mopsQuarter(year, q) {
  const roc = year - 1911, out = {};
  const body = (type, mk) => `encodeURIComponent=1&step=1&firstin=1&off=1&isQuery=Y&TYPEK=${mk}&year=${roc}&season=0${q}`;
  for (const mk of ['sii', 'otc']) {
    const is = decode(await get(LANES.mops, 'https://mopsov.twse.com.tw/mops/web/ajax_t163sb04', { body: body('is', mk), raw: true }));
    for (const tbl of is.split(/<table[^>]*class=.hasBorder/i).slice(1)) {
      const rows = rowsOf(tbl.split(/<\/table>/i)[0]);
      if (!rows.length) continue;
      const H = rows[0].cells;
      const at = (re) => H.findIndex((h) => re.test(h));
      const iRev = at(/^(營業收入|收益|淨收益|收入)$/), iGp = H.indexOf('營業毛利（毛損）淨額') >= 0 ? H.indexOf('營業毛利（毛損）淨額') : at(/^營業毛利（毛損）$/),
        iOp = at(/^營業利益(（損失）)?$/), iNi = at(/^淨利（(淨)?損）歸屬於母公司業主$/), iEps = at(/^基本每股盈餘/);
      const general = iGp >= 0 ? 1 : 0;
      for (const { cells } of rows.slice(1)) {
        if (!/^\d{4}$/.test(cells[0] || '')) continue;
        const v = (i) => (i >= 0 ? num(cells[i]) : null);
        out[cells[0]] = [v(iRev), v(iGp), v(iOp), v(iNi), v(iEps), null, general];
      }
    }
    const bs = decode(await get(LANES.mops, 'https://mopsov.twse.com.tw/mops/web/ajax_t163sb05', { body: body('bs', mk), raw: true }));
    for (const tbl of bs.split(/<table[^>]*class=.hasBorder/i).slice(1)) {
      const rows = rowsOf(tbl.split(/<\/table>/i)[0]);
      if (!rows.length) continue;
      const H = rows[0].cells;
      let iEq = H.findIndex((h) => /^歸屬於母公司業主(之)?權益(合計|總計)$/.test(h));
      if (iEq < 0) iEq = H.findIndex((h) => /^權益(總計|總額|合計)$/.test(h));
      if (iEq < 0) continue;
      for (const { cells } of rows.slice(1)) {
        if (!/^\d{4}$/.test(cells[0] || '')) continue;
        (out[cells[0]] ||= [null, null, null, null, null, null, 0])[5] = num(cells[iEq]);
      }
    }
  }
  return out;
}

// 每日重大訊息（t05st02）：[代號, 市場, 發言日期, 發言時間, 主旨]，只留上市（sii）、上櫃（otc）
// 某一天的頁面也包含前一天 17:30 以後的訊息，所以相鄰兩天會重複，合併時要去掉
const ent = (s) => String(s ?? '').replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
export async function mopsNews(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  const body = `encodeURIComponent=1&step=1&step00=0&firstin=1&off=1&TYPEK=all&year=${y - 1911}&month=${m}&day=${d}`;
  const html = decode(await get(LANES.mops, 'https://mopsov.twse.com.tw/mops/web/ajax_t05st02', { body, raw: true }));
  if (/查無.*重大訊息/.test(html)) return [];
  if (!/pgname' value='t05st02'/.test(html)) { const e = new Error(`不是重大訊息頁面：${html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 80)}`); e.block = true; throw e; }
  const out = [];
  for (const [, kind, form] of html.matchAll(/<form[^>]*name='(sii|otc)_fm\d+'[^>]*>([\s\S]*?)<\/form>/g)) {
    const f = {}; // 欄位 hN0 名稱、hN1 代號、hN2 日期、hN3 時間、hN4 主旨（N 是第幾則）
    for (const [, k, v] of form.matchAll(/name='h\d*(\d)' value='([^']*)'/g)) f[k] = v;
    const c = (f[1] || '').trim(), dt = (f[2] || '').trim(), tm = (f[3] || '').trim().padStart(6, '0');
    if (!keep(c) || c === '0050' || !/^\d{8}$/.test(dt)) continue;
    // 主旨會被斷行：英文字中間補空白，中文直接接起來
    const title = ent(f[4]).replace(/([\x21-\x7e])[ \t]*\r?\n[ \t]*(?=[\x21-\x7e])/g, '$1 ').replace(/\s*\r?\n\s*/g, '').replace(/\s+/g, ' ').trim();
    out.push([c, kind === 'sii' ? 'tw' : 'tp', `${dt.slice(0, 4)}-${dt.slice(4, 6)}-${dt.slice(6, 8)}`, `${tm.slice(0, 2)}:${tm.slice(2, 4)}`, title]);
  }
  return out;
}

// ---------------- 集保、董監質押 ----------------
// 集保股權分散表最新一週：{ date, s: { code: 千張以上大戶持股比例% } }
export async function tdccHolders() {
  const buf = await get(LANES.other, 'https://opendata.tdcc.com.tw/getOD.ashx?id=1-5', { raw: true });
  const text = decode(buf).replace(/^\uFEFF/, '');
  const s = {};
  let date = null;
  for (const line of text.split(/\r?\n/).slice(1)) {
    const [d, code, level, , , pct] = line.split(',');
    if (!code || level !== '15') continue; // 第 15 級 = 1,000,001 股以上
    const c = code.trim();
    if (!keep(c)) continue;
    date ||= `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
    s[c] = num(pct);
  }
  return date ? { date, s } : null;
}
// 董監事設質比例 = 董監設質股數合計 ÷ 董監目前持股合計（%）
export async function pledge() {
  const out = { month: null, s: {} };
  for (const url of ['https://openapi.twse.com.tw/v1/opendata/t187ap11_L', 'https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap11_O']) {
    const arr = await get(LANES.other, url, { timeout: 300000 });
    const sum = {};
    for (const r of arr || []) {
      const c = String(r['公司代號'] || '').trim(); if (!keep(c)) continue;
      const h = num(r['目前持股']) ?? 0, p = num(r['設質股數']) ?? 0;
      const a = (sum[c] ||= [0, 0]); a[0] += h; a[1] += p;
      out.month ||= String(r['資料年月'] || '').trim() || null;
    }
    for (const [c, [h, p]] of Object.entries(sum)) out.s[c] = h > 0 ? +((p / h) * 100).toFixed(2) : 0;
  }
  return out;
}
