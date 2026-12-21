// 用假資料取代網路，測試整條流程（fetch.mjs → build.mjs）。網址和格式照證交所、櫃買、公開資訊觀測站、集保的真實回應。
// 環境變數 TODAY 決定「今天」；集保只給今天以前最新的一週（跟真的一樣只能拿到最新一週）。
const TODAY = process.env.TODAY || '2026-12-18';
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const TW = Array.from({ length: 40 }, (_, i) => String(1101 + i * 37));
const TP = Array.from({ length: 30 }, (_, i) => String(3105 + i * 53));
const INDS = ['半導體業', '電子零組件業', '水泥工業', '航運業', '生技醫療業'];
const indOf = (c) => (c === TW[3] ? '金融保險業（其中金控公司係控股公司）' : INDS[+c % 5]);
// 特殊情況
const EV = {
  delist: [TP[5], '2022-06-30'],      // 上櫃公司下市：回測期間要留著，下市後消失
  listed: [TW[7], '2023-03-01'],      // 新上市
  move: [TP[9], '2024-05-31'],        // 上櫃轉上市：之後在證交所交易
  reduce: [TW[1], '2024-08-26', '2024-09-02', 1.25], // 減資：停止買賣一週，恢復買賣參考價 ×1.25
  noTrade: [TW[11], '2023-10-16', 3], // 連續 3 天跌停沒成交，之後開低（真的跌了，不是除權）
  unknown: [TW[13], '2022-04-06', 0.5], // 查不到參考價又腰斬：當作沒有登記到的減資，報酬記 0
};
const holidays = new Set(['2018-02-15', '2019-02-05', '2020-01-24', '2021-02-11', '2022-01-31', '2023-01-23', '2024-02-09', '2025-01-28', '2026-02-16', '2026-07-10']);
const bdays = [];
for (let t = Date.parse('2017-12-01'); t <= Date.parse(TODAY); t += 86400000) {
  const d = new Date(t).toISOString().slice(0, 10), w = new Date(t).getUTCDay();
  if (w && w < 6 && !holidays.has(d) && !d.endsWith('-01-01')) bdays.push(d);
}
const bi = new Map(bdays.map((d, i) => [d, i]));
// 每天每檔：{ p 收盤, r 參考價（null = 不比價）, x 不比價 X, v 股, a 元, mk }
const S = {}, MK = {}, exTable = { tw: [], tp: [], reduce: [] };
for (const c of [...TW, ...TP, '0050']) {
  let p = 30 + rnd() * 200, last = null, prevMk = null;
  const drift = (rnd() - 0.45) * 0.0015, vol = (2e5 + rnd() * 3e6) * (c === '0050' ? 10 : 1);
  const exYears = new Set();
  S[c] = {};
  for (const d of bdays) {
    if (c === EV.delist[0] && d > EV.delist[1]) break;
    if (c === EV.listed[0] && d < EV.listed[1]) continue;
    if (c === EV.reduce[0] && d >= EV.reduce[1] && d < EV.reduce[2]) continue;
    const nt = bi.get(EV.noTrade[1]);
    if (c === EV.noTrade[0] && bi.get(d) >= nt && bi.get(d) < nt + EV.noTrade[2]) continue;
    const mk = c === EV.move[0] && d > EV.move[1] ? 'tw' : TP.includes(c) ? 'tp' : 'tw';
    let ref = last, x = false, fixed = false;
    if (last == null) { ref = null; x = mk === 'tw'; fixed = true; }
    else if (c === '0050' && d === '2025-06-18') ref = +(last / 4).toFixed(2); // ETF 分割：證交所照分割後的參考價算漲跌
    else if (c === EV.reduce[0] && d === EV.reduce[2]) { ref = +(last * EV.reduce[3]).toFixed(2); x = true; exTable.reduce.push([d, c, last, ref]); }
    else if (c === EV.noTrade[0] && bi.get(d) === nt + EV.noTrade[2]) { ref = null; x = true; p = last * 0.9 ** 3; fixed = true; }
    else if (c === EV.unknown[0] && d === EV.unknown[1]) { ref = null; x = true; p = last * EV.unknown[2]; fixed = true; }
    else if (c === EV.move[0] && mk === 'tw' && prevMk === 'tp') { ref = null; x = true; }
    else if (last > 10 && !exYears.has(d.slice(0, 4)) && d.slice(4) >= (mk === 'tw' ? '-07-15' : '-08-01')) {
      // 每年 7/15（上市）、8/1（上櫃）以後第一個交易日除息 2 元
      exYears.add(d.slice(0, 4)); ref = +(last - 2).toFixed(2); x = true; exTable[mk].push([d, c, last, ref]);
    }
    if (!fixed) p = (ref ?? last) * (1 + drift + (rnd() - 0.5) * 0.06);
    p = Math.max(1, +p.toFixed(2));
    const v = Math.round(vol * (0.5 + rnd()));
    S[c][d] = { p, r: ref, x, v, a: Math.round(v * p), mk };
    last = p; prevMk = mk;
  }
}
const day = (c, d) => S[c]?.[d] || null;
const roc = (iso) => `${+iso.slice(0, 4) - 1911}`;
const rocSlash = (iso) => `${roc(iso)}/${iso.slice(5, 7)}/${iso.slice(8, 10)}`;
const iso8 = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
const isoSlash = (s) => s.replace(/\//g, '-');
const fmtN = (x) => Math.round(x).toLocaleString('en-US');
const json = (o) => new Response(JSON.stringify(o), { status: 200 });
const html = (s) => new Response(s, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
const NO = { stat: '很抱歉，沒有符合條件的資料!' };
const ALL = [...TW, ...TP, '0050'];
const codesOn = (mk, d) => ALL.filter((c) => day(c, d)?.mk === mk);
const opened = (d) => bi.has(d) && d <= TODAY;

// 月營收：每檔有自己的成長率和季節性；TP[3] 有幾個月沒申報
const REV = {};
for (const c of [...TW, ...TP]) {
  const g = ((+c % 11) - 4) * 0.004, base = 5e5 + (+c % 97) * 2e4;
  REV[c] = {};
  for (let y = 2016; y <= 2026; y++) for (let m = 1; m <= 12; m++) {
    const t = (y - 2016) * 12 + m;
    REV[c][`${y}-${String(m).padStart(2, '0')}`] = Math.round(base * Math.pow(1 + g, t) * (1 + 0.15 * Math.sin((m + (+c % 5)) / 2)) * (0.9 + rnd() * 0.2));
  }
}
const revAt = (c, ym) => (c === TP[3] && ym >= '2024-03' && ym <= '2024-05' ? null : REV[c]?.[ym]);
// 季報：單季營收 = 三個月營收；毛利率、營益率每季變動；檔案給今年累計（千元）
function quarterOf(c, y, q) {
  let rev = 0;
  for (let m = q * 3 - 2; m <= q * 3; m++) rev += REV[c][`${y}-${String(m).padStart(2, '0')}`];
  const gm = 0.2 + (+c % 7) * 0.03 + 0.04 * Math.sin(y * 4 + q + +c), om = gm * 0.5;
  return { rev, gp: rev * gm, op: rev * om, ni: rev * om * 0.8, eq: rev * 6 * (1 + (y - 2016) * 0.05) };
}
function cumQuarter(c, y, q) {
  const o = { rev: 0, gp: 0, op: 0, ni: 0 };
  for (let k = 1; k <= q; k++) { const s = quarterOf(c, y, k); for (const f in o) o[f] += s[f]; }
  return { ...o, eps: +(o.ni / 1e5).toFixed(2), eq: quarterOf(c, y, q).eq };
}
// 集保：今天以前最近的週五；偶數代號的千張大戶比例每週增加
function tdccWeek() {
  let t = Date.parse(TODAY) - 86400000;
  while (new Date(t).getUTCDay() !== 5) t -= 86400000;
  const wk = Math.floor(t / 604800000) % 100;
  return { d: new Date(t).toISOString().slice(0, 10), rows: [...TW, ...TP].map((c) => [c, +(30 + (+c % 40) + (+c % 2 ? -0.1 : 0.1) * wk).toFixed(2)]) };
}
// 重大訊息：每天幾則（週日沒有）；17:30 以後的也會出現在隔天的頁面；今天的頁面只到 18:00（還沒過完）。6999 是興櫃，要被排除
const NEWS_T = ['公告本公司董事會決議發放現金股利', '代子公司ABC Holding\nCo., Ltd.公告取得機器設備', '公告本公司11月營收\n&amp;獲利說明', '澄清媒體報導'];
function newsOn(d) {
  if (new Date(d).getUTCDay() === 0) return [];
  const di = Math.floor(Date.parse(d) / 864e5), out = [];
  for (const c of [...TW, ...TP, '6999']) {
    const k = (+c + di * 13) % 17;
    if (k > 1 && c !== '6999') continue;
    out.push([c === '6999' ? 'rotc' : TW.includes(c) ? 'sii' : 'otc', c, d, k === 0 ? '14:05:00' : '19:30:00', NEWS_T[(+c + di) % 4]]);
  }
  return out;
}
const newsPage = (d) => [...newsOn(addD(d, -1)).filter((x) => x[3] >= '17:30'), ...newsOn(d).filter((x) => d !== TODAY || x[3] < '18:00')];
const addD = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const table = (H, rows) => `<table class='hasBorder'><tr>${H.map((h) => `<th>${h}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((x) => `<td>${x}</td>`).join('')}</tr>`).join('')}</table>`;

globalThis.fetch = async (u, init = {}) => {
  const url = new URL(String(u)), p = url.pathname, q = url.searchParams;
  // ---- 證交所 ----
  if (p.endsWith('/afterTrading/MI_INDEX')) {
    const d = iso8(q.get('date'));
    if (!opened(d)) return json(NO);
    const rows = codesOn('tw', d).map((c) => {
      const o = day(c, d), ch = o.r != null ? o.p - o.r : 0;
      const sign = o.x || o.r == null ? '<p>X</p>' : ch > 0 ? '<p style= color:red>+</p>' : ch < 0 ? '<p style= color:green>-</p>' : '<p> </p>';
      return [c, 'N' + c, fmtN(o.v), '100', fmtN(o.a), '', '', '', o.p.toFixed(2), sign, (o.x ? 0 : Math.abs(ch)).toFixed(2), '', '', '', '', '0.00'];
    });
    return json({ stat: 'OK', tables: [{ title: '大盤', fields: ['指數'], data: [['x']] }, { fields: ['證券代號', '證券名稱', '成交股數', '成交筆數', '成交金額', '開盤價', '最高價', '最低價', '收盤價', '漲跌(+/-)', '漲跌價差', '最後揭示買價', '最後揭示買量', '最後揭示賣價', '最後揭示賣量', '本益比'], data: rows }] });
  }
  if (p.endsWith('/fund/T86')) {
    const d = iso8(q.get('date'));
    if (!opened(d) || d === '2026-12-11') return json(NO); // 這天法人資料缺
    return json({ stat: 'OK', fields: ['證券代號', '證券名稱', 'a', 'b', '外陸資買賣超股數(不含外資自營商)', 'c', 'd', 'e', 'f', 'g', '投信買賣超股數', '自營商買賣超股數'],
      data: codesOn('tw', d).map((c) => { const o = day(c, d); return [c, 'N', '0', '0', fmtN(o.v * Math.sin(+c + Date.parse(d) / 8.64e8) * 0.1), '0', '0', '0', '0', '0', fmtN(o.v * Math.cos(+c * 3 + Date.parse(d) / 2e9) * 0.03), '0']; }) });
  }
  if (p.endsWith('/BWIBBU_d')) {
    const d = iso8(q.get('date'));
    if (!opened(d)) return json(NO);
    return json({ stat: 'OK', fields: ['證券代號', '證券名稱', '收盤價', '殖利率(%)', '股利年度', '本益比', '股價淨值比', '財報年/季'],
      data: codesOn('tw', d).filter((c) => c !== '0050').map((c, i) => [c, 'N', '', String((i % 6) + 0.5), '114', i % 9 === 0 ? '-' : String(8 + ((i * 7 + +d.slice(5, 7)) % 40)), String(1 + (i % 5)), '114/3']) });
  }
  if (p.endsWith('/MI_MARGN')) {
    const d = iso8(q.get('date'));
    if (!opened(d)) return json(NO);
    return json({ stat: 'OK', tables: [{ title: '信用交易統計', fields: ['項目'], data: [['x']] }, { fields: ['代號', '名稱', '買進', '賣出', '現金償還', '前日餘額', '今日餘額', '次一營業日限額', '買進', '賣出', '現券償還', '前日餘額', '今日餘額', '次一營業日限額', '資券互抵', '註記'],
      data: codesOn('tw', d).map((c) => [c, 'N', '0', '0', '0', '0', fmtN(+c % 13 === 0 ? 4500 : 300 + (+c % 50) * 10), '10,000', '0', '0', '0', '0', '0', '10,000', '0', '']) }] });
  }
  if (p.endsWith('/TWT49U')) {
    const a = iso8(q.get('startDate')), b = iso8(q.get('endDate'));
    // 代號除以 4 整除的同時現金增資：除權息參考價比較低（把認購權算進去），交易和報酬要用減除股利參考價
    return json({ stat: 'OK', fields: ['資料日期', '股票代號', '股票名稱', '除權息前收盤價', '除權息參考價', '權值+息值', '權/息', '漲停價格', '跌停價格', '開盤競價基準', '減除股利參考價'],
      data: exTable.tw.filter(([d]) => d >= a && d <= b).map(([d, c, before, ref]) => [`${roc(d)}年${d.slice(5, 7)}月${d.slice(8, 10)}日`, c, 'N', String(before), String(+c % 4 === 0 ? +(ref * 0.7).toFixed(2) : ref), '2', '權息', '', '', String(ref), String(ref)]) });
  }
  if (p.endsWith('/TWTAUU')) {
    const a = iso8(q.get('startDate')), b = iso8(q.get('endDate'));
    return json({ stat: 'OK', fields: ['恢復買賣日期', '股票代號', '名稱', '停止買賣前收盤價格', '恢復買賣參考價', '漲停價格', '跌停價格'],
      data: exTable.reduce.filter(([d]) => d >= a && d <= b).map(([d, c, before, ref]) => [rocSlash(d), c, 'N', String(before), String(ref), '', '']) });
  }
  if (p.endsWith('/TWTB8U') || p.endsWith('/TWTCAU')) return json({ stat: 'OK', fields: ['恢復買賣日期', '股票代號', '名稱', '停止買賣前收盤價格', '恢復買賣參考價'], data: [] });
  // ---- 櫃買 ----
  if (p.endsWith('/afterTrading/otc')) {
    const d = isoSlash(q.get('date'));
    if (!opened(d)) return json({ tables: [{ totalCount: 0, data: [] }] });
    return json({ tables: [{ fields: ['代號', '名稱', '收盤 ', '漲跌', '開盤', '最高', '最低', '均價', '成交股數  ', '成交金額(元)', '成交筆數'],
      data: codesOn('tp', d).map((c) => { const o = day(c, d); const ch = o.x ? '除息' : o.r == null ? '---' : `${o.p >= o.r ? '+' : ''}${(o.p - o.r).toFixed(2)}`; return [c, 'N' + c, o.p.toFixed(2), ch, '', '', '', '', fmtN(o.v), fmtN(o.a), '10']; }) }] });
  }
  if (p.endsWith('/insti/dailyTrade')) {
    const d = isoSlash(q.get('date'));
    if (!opened(d)) return json({ tables: [{ data: [] }] });
    return json({ tables: [{ fields: Array.from({ length: 24 }, (_, i) => `f${i}`), data: codesOn('tp', d).map((c) => { const o = day(c, d); const r = Array(24).fill('0'); r[0] = c; r[1] = 'N'; r[4] = fmtN(o.v * Math.sin(+c + Date.parse(d) / 9e8) * 0.08); r[13] = fmtN(o.v * Math.cos(+c + Date.parse(d) / 3e9) * 0.03); return r; }) }] });
  }
  if (p.endsWith('/peQryDate')) {
    const d = isoSlash(q.get('date'));
    return json({ tables: [{ fields: ['股票代號', '名稱', '本益比', '每股股利', '股利年度', '殖利率(%)', '股價淨值比', '財報年/季'], data: codesOn('tp', d).map((c, i) => [c, 'N', i % 7 === 0 ? 'N/A' : String(10 + ((i * 5) % 35)), '1', '114', String((i % 5) + 1), String(1 + (i % 4)), '114/3']) }] });
  }
  if (p.endsWith('/margin/balance')) {
    const d = isoSlash(q.get('date'));
    return json({ tables: [{ fields: ['代號', '名稱', '前資餘額(張)', '資買', '資賣', '現償', '資餘額', '資屬證金', '資使用率(%)', '資限額'], data: codesOn('tp', d).map((c) => [c, 'N', '0', '0', '0', '0', '100', '0', +c % 11 === 0 ? '41.50' : '5.20', '1000']) }] });
  }
  if (p.endsWith('/bulletin/exDailyQ')) {
    const a = isoSlash(q.get('startDate')), b = isoSlash(q.get('endDate'));
    return json({ tables: [{ fields: ['除權息日期', '代號', '名稱', '除權息前收盤價', '除權息參考價', '權值', '息值', '權值+息值', '權/息', '漲停價', '跌停價', '開始交易基準價', '減除股利參考價'],
      data: exTable.tp.filter(([d]) => d >= a && d <= b).map(([d, c, before, ref]) => [rocSlash(d), c, 'N', String(before), String(+c % 4 === 0 ? +(ref * 0.7).toFixed(2) : ref), '0', '2', '2', '權息', '', '', String(ref), String(ref)]) }] });
  }
  // ---- 公開資訊觀測站 ----
  const m = p.match(/\/nas\/t21\/(sii|otc)\/t21sc03_(\d+)_(\d+)_([01])\.html$/);
  if (m) {
    if (m[4] === '1') return new Response('nf', { status: 404 }); // 沒有外國公司
    const ym = `${+m[2] + 1911}-${m[3].padStart(2, '0')}`, ly = `${+m[2] + 1910}-${m[3].padStart(2, '0')}`;
    const list = (m[1] === 'sii' ? TW : TP).filter((c) => revAt(c, ym) != null && !(c === EV.delist[0] && ym > EV.delist[1].slice(0, 7)) && !(c === EV.listed[0] && ym < '2022-01'));
    const byInd = {};
    for (const c of list) (byInd[indOf(c)] ||= []).push(c);
    return html(Object.entries(byInd).map(([ind, cs]) => `<table><tr><th align=left>產業別：${ind}</th></tr></table><table>${cs.map((c) => `<tr><td>${c}</td><td>N${c}</td><td>${fmtN(revAt(c, ym))}</td><td>0</td><td>${fmtN(REV[c][ly])}</td></tr>`).join('')}</table>`).join(''));
  }
  if (p.endsWith('/ajax_t163sb04') || p.endsWith('/ajax_t163sb05')) {
    const b = new URLSearchParams(String(init.body || '')), y = +b.get('year') + 1911, qq = +b.get('season');
    const list = (b.get('TYPEK') === 'sii' ? TW : TP).filter((c) => !(c === EV.delist[0] && y > 2022));
    const fin = list.filter((c) => indOf(c).startsWith('金融')), gen = list.filter((c) => !fin.includes(c));
    if (p.endsWith('sb04')) {
      const H = ['公司代號', '公司名稱', '營業收入', '營業成本', '營業毛利（毛損）', '營業毛利（毛損）淨額', '營業費用', '營業利益（損失）', '淨利（淨損）歸屬於母公司業主', '基本每股盈餘（元）'];
      const HF = ['公司代號', '公司名稱', '淨收益', '繼續營業單位稅前損益', '淨利（損）歸屬於母公司業主', '基本每股盈餘（元）'];
      return html(table(H, gen.map((c) => { const o = cumQuarter(c, y, qq); return [c, 'N', ...[o.rev, o.rev - o.gp, o.gp, o.gp, o.gp - o.op, o.op, o.ni].map(fmtN), o.eps]; }))
        + table(HF, fin.map((c) => { const o = cumQuarter(c, y, qq); return [c, 'N', ...[o.rev, o.ni * 1.2, o.ni].map(fmtN), o.eps]; })));
    }
    return html(table(['公司代號', '公司名稱', '資產總計', '負債總計', '歸屬於母公司業主之權益合計', '權益總計'], list.map((c) => { const o = cumQuarter(c, y, qq); return [c, 'N', ...[o.eq * 3, o.eq * 2, o.eq, o.eq * 1.05].map(fmtN)]; })));
  }
  if (p.endsWith('/ajax_t05st02')) {
    const b = new URLSearchParams(String(init.body || ''));
    const d = `${+b.get('year') + 1911}-${b.get('month').padStart(2, '0')}-${b.get('day').padStart(2, '0')}`;
    const rows = newsPage(d);
    if (!rows.length) return html(`<center>查無${b.get('year')}/${b.get('month')}/${b.get('day')}之重大訊息資料</center>`);
    return html(`<table>${rows.map(([mk, c, dd, t, title], i) => `<tr><td>${dd}</td><td><form action='/mops/web/ajax_t05st02' method='post' name='${mk}_fm${i}' id='${mk}_fm${i}'><input type='hidden' name='pgname' value='t05st02'>`
      + [`N${c}`, c, dd.replace(/-/g, ''), t.replace(/:/g, ''), title, '1', '12', dd.replace(/-/g, ''), '1.事實發生日:\n說明'].map((v, k) => `<input type='hidden' name='h${i}${k}' value='${v}'>`).join('') + `</form></td></tr>`).join('')}</table>`);
  }
  // ---- 集保、董監質押 ----
  if (url.hostname === 'opendata.tdcc.com.tw') {
    const w = tdccWeek(), d8 = w.d.replace(/-/g, '');
    return new Response('\uFEFF資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%\n' + w.rows.flatMap(([c, pct]) => [`${d8},${c},1,100,1000,${(100 - pct).toFixed(2)}`, `${d8},${c},15,10,99999,${pct}`]).join('\n'), { status: 200 });
  }
  if (p.endsWith('/t187ap11_L') || p.endsWith('/mopsfin_t187ap11_O')) {
    return json((p.endsWith('_L') ? TW : TP).flatMap((c) => [{ 資料年月: '11511', 公司代號: c, 職稱: '董事長', 目前持股: '1000000', 設質股數: +c % 9 === 0 ? '600000' : '0' }, { 資料年月: '11511', 公司代號: c, 職稱: '董事', 目前持股: '500000', 設質股數: '0' }]));
  }
  return new Response('nf', { status: 404 });
};
