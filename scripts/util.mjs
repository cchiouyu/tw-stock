import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const DATA = path.join(ROOT, 'data');
export const sleep = (ms) => new Promise((r) => setTimeout(r, process.env.GAP_MS === "0" ? 0 : ms));

export function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8')); } catch { return fallback; }
}
// 先寫暫存檔再改名：中途被中斷也不會留下寫一半的檔案（不然會被當成已經抓過）
function writeAtomic(p, data) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(`${p}.tmp`, data);
  fs.renameSync(`${p}.tmp`, p);
}
export function writeJSON(file, obj) {
  writeAtomic(path.join(DATA, file), JSON.stringify(obj));
}

// 數字字串轉數字："1,234" "-0.18" "--" ""
export function num(s) {
  if (s == null) return null;
  if (typeof s === 'number') return Number.isFinite(s) ? s : null;
  const t = String(s).replace(/,/g, '').trim();
  if (!t || t === '--' || t === '-' || t === 'N/A') return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

// 民國日期 1151218 → 2026-12-18
export function rocDate(s) {
  const t = String(s).trim();
  if (!/^\d{7}$/.test(t)) return null;
  const y = Number(t.slice(0, 3)) + 1911;
  return `${y}-${t.slice(3, 5)}-${t.slice(5, 7)}`;
}

// 一般股票：四碼數字（排除 ETF、權證、特別股）
export const isCommon = (code) => /^[1-9]\d{3}$/.test(code);

export const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);

// ---- 原始資料存檔（gzip JSON）----
import zlib from 'node:zlib';
export function readGz(file, fallback = null) {
  try { return JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DATA, file))).toString('utf8')); } catch { return fallback; }
}
export function writeGz(file, obj) {
  writeAtomic(path.join(DATA, file), zlib.gzipSync(JSON.stringify(obj), { level: 9 }));
}
export const exists = (file) => fs.existsSync(path.join(DATA, file));
export const listDir = (dir) => { try { return fs.readdirSync(path.join(DATA, dir)); } catch { return []; } };

// 台灣時間的今天（YYYY-MM-DD）和現在幾點
export function twNow() {
  const t = new Date(Date.now() + 8 * 3600000);
  return { date: t.toISOString().slice(0, 10), hour: t.getUTCHours() + t.getUTCMinutes() / 60 };
}
export const addDays = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
export const isWeekday = (iso) => { const w = new Date(iso + 'T00:00:00Z').getUTCDay(); return w > 0 && w < 6; };
// 民國 113/07/01、113年07月01日 → 2024-07-01
export function rocAny(s) {
  if (/^\d{7}$/.test(String(s).trim())) return rocDate(s);
  const m = String(s).match(/(\d{2,3})\D+(\d{1,2})\D+(\d{1,2})/);
  return m ? `${+m[1] + 1911}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : null;
}
// '2024-11' + 2 → '2025-01'
export function addMonths(ym, n) {
  let [y, m] = ym.split('-').map(Number);
  m += n;
  y += Math.floor((m - 1) / 12);
  m = ((((m - 1) % 12) + 12) % 12) + 1;
  return `${y}-${String(m).padStart(2, '0')}`;
}
