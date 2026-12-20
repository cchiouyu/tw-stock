// 共用評分邏輯：Node 端（每日更新、回測資料）和瀏覽器端都用這一份。
// 每個面向 0–100 分，缺資料的面向不計，權重改由其他面向分攤。

export const WEIGHTS = { fund: 30, val: 20, ind: 10, flow: 20, trend: 20 };
export const DIM_NAMES = { fund: '基本面', val: '評價', ind: '產業', flow: '籌碼', trend: '趨勢' };

// x 從 a 到 b 線性對應 0→100（a 可以大於 b，代表越小越好）
export function lin(x, a, b) {
  if (x == null || !Number.isFinite(x)) return null;
  const t = (x - a) / (b - a);
  return Math.round(Math.max(0, Math.min(1, t)) * 100);
}

// 多個 [分數, 權重]，忽略 null
function mix(parts) {
  let s = 0, w = 0;
  for (const [v, k] of parts) if (v != null) { s += v * k; w += k; }
  return w ? Math.round(s / w) : null;
}

const ratio = (a, b) => (a != null && b ? a / b : null);

/**
 * f 的欄位（都可缺）：
 *  revYoY, revCumYoY, revYoY3 (%)  營收年增率
 *  om (%) 營業利益率
 *  pe, pb, dy, indPE（同產業本益比中位數）
 *  indRevYoY (%), indRet20 (%)
 *  f20, t20, t5（外資/投信買賣超股數）, vol20, vol5（成交股數合計）
 *  close, ma20, ma60, ret20, ret60 (%)
 */
export function scoreStock(f) {
  const peRel = f.pe > 0 && f.indPE > 0 ? f.pe / f.indPE : null;
  const fund = mix([
    [lin(f.revYoY, -20, 40), 0.4],
    [lin(f.revYoY3 ?? null, -20, 40), 0.2],
    [lin(f.revCumYoY, -20, 40), 0.25],
    [lin(f.om, 0, 25), 0.15],
  ]);
  const val = f.pe == null && f.pb == null ? null : mix([
    [f.pe != null ? (f.pe > 0 ? (peRel != null ? lin(peRel, 2, 0.6) : lin(f.pe, 40, 10)) : 0) : null, 0.6],
    [lin(f.pb, 6, 1), 0.2],
    [lin(f.dy, 0, 6), 0.2],
  ]);
  const ind = mix([
    [lin(f.indRevYoY, -10, 30), 0.5],
    [lin(f.indRet20, -10, 10), 0.5],
  ]);
  const fr = ratio(f.f20, f.vol20), tr = ratio(f.t20, f.vol20), t5r = ratio(f.t5, f.vol5);
  const flow = mix([
    [fr != null ? lin(fr * 100, -10, 10) : null, 0.4],
    [tr != null ? lin(tr * 100, -3, 3) : null, 0.4],
    [t5r != null ? lin(t5r * 100, -3, 3) : null, 0.2],
  ]);
  const g60 = f.ma60 ? (f.close / f.ma60 - 1) * 100 : null;
  const g20 = f.ma20 ? (f.close / f.ma20 - 1) * 100 : null;
  let trend = mix([
    [lin(g60, -15, 15), 0.4],
    [lin(g20, -8, 8), 0.2],
    [lin(f.ret60, -20, 30), 0.2],
    [lin(f.ret20, -10, 15), 0.2],
  ]);
  // 離季線太遠（漲太多）扣分：追高風險
  if (trend != null && g60 != null && g60 > 35) trend = Math.max(0, trend - Math.round((g60 - 35) * 2));

  const dims = { fund, val, ind, flow, trend };
  let s = 0, w = 0;
  for (const k in WEIGHTS) if (dims[k] != null) { s += dims[k] * WEIGHTS[k]; w += WEIGHTS[k]; }
  const total = w ? Math.round(s / w) : null;
  return { total, dims, coverage: w, peRel, g60, g20, fr, tr };
}

export function median(arr) {
  const a = arr.filter((x) => Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const m = a.length >> 1;
  return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
}

// 依產業算中位數本益比、平均營收年增、平均 20 日漲幅，寫回每筆 f
export function addIndustryStats(rows) {
  const by = {};
  for (const r of rows) (by[r.ind || '其他'] ||= []).push(r);
  for (const list of Object.values(by)) {
    const pe = median(list.map((r) => (r.pe > 0 && r.pe < 200 ? r.pe : NaN)));
    const rev = median(list.map((r) => (r.revYoY != null && Math.abs(r.revYoY) < 300 ? r.revYoY : NaN)));
    const r20 = median(list.map((r) => r.ret20 ?? NaN));
    for (const r of list) { r.indPE = pe; r.indRevYoY = rev; r.indRet20 = r20; r.indN = list.length; }
  }
  return rows;
}
