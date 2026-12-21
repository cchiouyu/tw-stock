// 從 data/raw/news/ 整理出網頁用的 data/news.json：最近 30 天每檔股票的重大訊息（發言日期、時間、主旨）。
// 只做提醒：分數（build.mjs、lib/score.js）和回測都不會讀這個檔案。
// 用法：node scripts/build-news.mjs
import { readGz, writeJSON, listDir, addDays } from './util.mjs';

const DAYS = 30;
const log = (...a) => console.log(new Date().toISOString(), ...a);
const pages = listDir('raw/news').map((f) => f.match(/^(\d{4}-\d{2}-\d{2})\.json\.gz$/)?.[1]).filter(Boolean).sort();
const asOf = pages.at(-1);
if (!asOf) { log('還沒有重大訊息資料'); process.exit(0); }
const from = addDays(asOf, -(DAYS - 1));
const seen = new Set(), s = {};
let n = 0, fetched = null;
for (const d of pages.filter((d) => d >= from)) {
  const page = readGz(`raw/news/${d}.json.gz`);
  if (d === asOf) fetched = page?.fetched;
  for (const [c, , date, time, title] of page?.s || []) {
    if (date < from) continue;
    const k = `${c}|${date}|${time}|${title}`; // 相鄰兩天的頁面會重複前一天 17:30 以後的訊息
    if (seen.has(k)) continue;
    seen.add(k); n++;
    (s[c] ||= []).push([date, time, title]);
  }
}
for (const a of Object.values(s)) a.sort((x, y) => (y[0] + y[1]).localeCompare(x[0] + x[1]));
writeJSON('news.json', { asOf, from, days: DAYS, fetched, n, s });
log('重大訊息', from, '~', asOf, n, '則', Object.keys(s).length, '檔');
