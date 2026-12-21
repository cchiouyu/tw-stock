// 用假資料取代網路，測試整條流程
const codes = Array.from({ length: 60 }, (_, i) => String(1101 + i * 37));
const inds = ['半導體業', '電子零組件業', '水泥工業', '金融保險業', '航運業'];
let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
const bdays = []; for (let d = new Date('2018-06-01'); d <= new Date('2026-12-18'); d = new Date(+d + 86400000)) { const w = d.getUTCDay(); if (w && w < 6) bdays.push(d.toISOString().slice(0, 10)); }
const series = {};
for (const c of [...codes, '0050']) { let p = 50 + rnd() * 200; const drift = (rnd() - 0.45) * 0.002; series[c] = bdays.map((d) => { p *= 1 + drift + (rnd() - 0.5) * 0.04; return { date: d, stock_id: c, close: +p.toFixed(2), Trading_Volume: Math.round(1e6 + rnd() * 5e6) }; }); }
// 測試還原分割：0050 在 2025-06-18 一拆四、1138 在 2024-09-02 減資（參考價 ×1.25）。spread = 收盤 − 參考價
const corp = { '0050': ['2025-06-18', 0.25], '1138': ['2024-09-02', 1.25] };
for (const [c, s] of Object.entries(series)) {
  const ev = corp[c];
  if (ev) for (const x of s) if (x.date >= ev[0]) x.close = +(x.close * ev[1]).toFixed(2);
  s.forEach((x, i) => { const ref = i ? s[i - 1].close * (ev && x.date >= ev[0] && s[i - 1].date < ev[0] ? ev[1] : 1) : x.close; x.spread = +(x.close - ref).toFixed(2); });
}
// 測試興櫃：1212 在 2023-03-01 上市，之前是興櫃（沒有漲跌幅限制，有幾天 ±30%），上市第 3 天又漲 25%。
// 本益比從上市才有；法人資料興櫃時就有（FinMind 也是這樣）。這些大漲跌都是真的，不能當成分割。
const LISTED = { '1212': '2023-03-01' };
{
  const s = series['1212'], L = LISTED['1212'], li = s.findIndex((x) => x.date >= L);
  const jumps = [[li - 400, 1.3], [li - 250, 0.7], [li - 90, 1.35], [li + 2, 1.25]];
  for (const [j, f] of jumps) for (let k = j; k < s.length; k++) s[k].close = +(s[k].close * f).toFixed(2);
  s.forEach((x, i) => { x.spread = +(x.close - (i ? s[i - 1].close : x.close)).toFixed(2); });
  s.at(-1).Trading_Volume = 9e7; // 確保在回補名單裡
}
const roc = (iso) => `${+iso.slice(0, 4) - 1911}${iso.slice(5, 7)}${iso.slice(8, 10)}`;
const last = bdays.at(-1);
const json = (o) => new Response(JSON.stringify(o), { status: 200 });
globalThis.fetch = async (u) => {
  const url = new URL(String(u));
  const p = url.pathname;
  if (p.endsWith('STOCK_DAY_ALL')) return json([...codes, '0050'].map((c) => { const s = series[c].at(-1); return { Date: roc(last), Code: c, Name: 'N' + c, TradeVolume: String(s.Trading_Volume), TradeValue: String(Math.round(s.Trading_Volume * s.close)), ClosingPrice: String(s.close), Change: '0.50' }; }));
  if (p.endsWith('BWIBBU_ALL')) return json(codes.map((c, i) => ({ Date: roc(last), Code: c, PEratio: i % 9 === 0 ? '-' : String(8 + (i * 7) % 40), DividendYield: String((i % 6) + 0.5), PBratio: String(1 + (i % 5)) })));
  if (p.endsWith('t187ap05_L')) return json(codes.map((c, i) => ({ '資料年月': '11511', '公司代號': c, '產業別': inds[i % 5], '營業收入-去年同月增減(%)': String((i * 13) % 80 - 25), '營業收入-上月比較增減(%)': '3.2', '累計營業收入-前期比較增減(%)': String((i * 7) % 50 - 15) })));
  if (p.endsWith('t187ap14_L')) return json(codes.map((c) => ({ '年度': '115', '季別': '3', '公司代號': c, '產業別': '?', '基本每股盈餘(元)': '3.21' })));
  if (p.endsWith('t187ap17_L')) return json(codes.map((c, i) => ({ '公司代號': c, '毛利率(%)(營業毛利)/(營業收入)': String(20 + i % 30), '營業利益率(%)(營業利益)/(營業收入)': String(5 + i % 20) })));
  if (p.endsWith('/fund/T86')) {
    const d = url.searchParams.get('date'); const iso = `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`;
    if (!bdays.includes(iso) || iso === '2026-12-11') return json({ stat: '很抱歉，沒有符合條件的資料!' });
    return json({ stat: 'OK', fields: ['證券代號', '證券名稱', 'a', 'b', '外陸資買賣超股數(不含外資自營商)', 'c', 'd', 'e', 'f', 'g', '投信買賣超股數', '自營商買賣超股數'], data: codes.map((c, i) => [c, 'N', '0', '0', String(((i * 31) % 200 - 100) * 1000), '0', '0', '0', '0', '0', String(((i * 17) % 60 - 30) * 1000), '0']) });
  }
  if (p.endsWith('/api/v4/data')) {
    const ds = url.searchParams.get('dataset'), id = url.searchParams.get('data_id'), st = url.searchParams.get('start_date');
    const s = series[id] || [];
    let data = [];
    if (ds === 'TaiwanStockPrice') data = s.filter((x) => x.date >= st);
    if (ds === 'TaiwanStockDividendResult') data = ['2019-07-15', '2020-07-15', '2021-07-15', '2022-07-15', '2023-07-17', '2024-07-15', '2025-07-15', '2026-07-15'].map((d) => { const x = s.find((y) => y.date >= d); return { date: x.date, before_price: x.close, after_price: x.close - 2 }; });
    if (ds === 'TaiwanStockMonthRevenue') { const ci = codes.indexOf(id); for (let y = 2017; y <= 2026; y++) for (let m = 1; m <= 12; m++) { if (y === 2026 && m > 11) break; data.push({ date: `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`, revenue: Math.round(1e9 * (1 + ci * 0.01) * Math.pow(1 + ((ci % 7) - 2) * 0.01, (y - 2017) * 12 + m) * (1 + rnd() * 0.1)), revenue_year: y, revenue_month: m }); } }
    if (ds === 'TaiwanStockPER') data = s.filter((x, k) => x.date >= st && x.date >= (LISTED[id] || '') && (k % 5 === 0 || x.date === LISTED[id])).map((x) => ({ date: x.date, PER: 10 + (x.close % 30), PBR: 1 + (x.close % 4), dividend_yield: 3 }));
    if (ds === 'TaiwanStockInstitutionalInvestorsBuySell') data = s.filter((x) => x.date >= st).flatMap((x) => [{ date: x.date, name: 'Foreign_Investor', buy: Math.round(rnd() * 1e6), sell: Math.round(rnd() * 1e6) }, { date: x.date, name: 'Investment_Trust', buy: Math.round(rnd() * 1e5), sell: Math.round(rnd() * 1e5) }]);
    return json({ msg: 'success', status: 200, data });
  }
  return new Response('nf', { status: 404 });
};
