import fs from 'node:fs';
import path from 'node:path';

export const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
export const DATA = path.join(ROOT, 'data');
export const sleep = (ms) => new Promise((r) => setTimeout(r, process.env.GAP_MS === "0" ? 0 : ms));

export function readJSON(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8')); } catch { return fallback; }
}
export function writeJSON(file, obj) {
  const p = path.join(DATA, file);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, JSON.stringify(obj));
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

export async function getJSON(url, { tries = 3, wait = 5000 } = {}) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 tw-stock-checkup', Accept: 'application/json' } });
      if (res.status === 402 || res.status === 429) { last = new Error(`rate limited ${res.status}`); last.rate = true; await sleep(wait * 6); continue; }
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      const text = await res.text();
      return JSON.parse(text);
    } catch (e) { last = e; await sleep(wait); }
  }
  throw last;
}

// 一般股票：四碼數字（排除 ETF、權證、特別股）
export const isCommon = (code) => /^[1-9]\d{3}$/.test(code);

export function sma(arr, n) {
  if (arr.length < n) return null;
  let s = 0;
  for (let i = arr.length - n; i < arr.length; i++) s += arr[i];
  return s / n;
}
export function pct(a, b) { return a != null && b ? (a / b - 1) * 100 : null; }
export const round = (x, d = 2) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
