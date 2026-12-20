// 把 data/hist/*.json 合併成瀏覽器用的 data/backtest.json，並產生 seed-closes.json
import fs from 'node:fs';
import path from 'node:path';
import { DATA, readJSON, writeJSON, round } from './util.mjs';
import { scoreStock, addIndustryStats } from '../lib/score.js';
import { PRESETS, runBacktest } from '../lib/backtest.js';

const COLS = ['code', 'ret1', 'score', 'revYoY', 'revYoY3', 'pe', 'peRel', 'pb', 'dy', 'g60', 'ret60', 'ret20', 'fr', 'tr'];

function main() {
  const uni = readJSON('universe.json', null);
  const snap = readJSON('snapshot.json', { rows: [] });
  if (!uni) { console.log('還沒有 universe.json，先跑 backfill'); return; }
  const indOf = new Map(snap.rows.map((r) => [r.c, r.i]));
  const nameOf = new Map(snap.rows.map((r) => [r.c, r.n]));
  const byMonth = {}, bench = { '0050': {} }, seed = { generated: new Date().toISOString(), s: {} };
  let n = 0;
  for (const id of uni.codes) {
    const h = readJSON(`hist/${id}.json`, null);
    if (!h) continue;
    n++;
    if (h.seed?.length) seed.s[id] = h.seed;
    for (const [m, f] of Object.entries(h.months)) {
      if (id === '0050') { if (f.ret1 != null) bench['0050'][m] = f.ret1; continue; }
      (byMonth[m] ||= []).push({ code: id, ind: indOf.get(id) || '其他', ...f });
    }
  }
  const months = Object.keys(byMonth).sort();
  const data = {};
  for (const m of months) {
    const rows = addIndustryStats(byMonth[m]);
    data[m] = rows.map((f) => {
      const s = scoreStock(f);
      return [f.code, f.ret1 != null ? round(f.ret1, 4) : null, s.total, round(f.revYoY, 1), round(f.revYoY3, 1), f.pe, round(s.peRel), f.pb, f.dy,
        round(s.g60, 1), round(f.ret60, 1), round(f.ret20, 1), s.fr != null ? round(s.fr * 100, 2) : null, s.tr != null ? round(s.tr * 100, 2) : null];
    });
  }
  const full = months.filter((m) => data[m].some((r) => r[1] != null));
  const latest = months[months.length - 1];
  const names = Object.fromEntries(uni.codes.map((c) => [c, nameOf.get(c) || c]));
  const bt = { generated: new Date().toISOString(), rule: uni.rule, stocks: n, cols: COLS, months: [...full, ...(full.includes(latest) ? [] : [latest])], data, bench, names };
  // 預先算好每組預設條件的結果，App 一打開就能比較
  bt.presetResults = PRESETS.map((p) => {
    const r = runBacktest(bt, p);
    return { id: p.id, cagr: round(r.cagr, 4), mdd: round(r.mdd, 4), win: round(r.winRate, 3), bench: round(r.bench.cagr, 4),
      h1: round(r.halves.first.cagr - r.halves.first.bench, 4), h2: round(r.halves.second.cagr - r.halves.second.bench, 4) };
  });
  writeJSON('backtest.json', bt);
  writeJSON('seed-closes.json', seed);
  console.log('回測資料', n, '檔', months.length, '個月');
  console.table(bt.presetResults);
}
main();
