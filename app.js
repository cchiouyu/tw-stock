import { DIM_NAMES, WEIGHTS } from './lib/score.js';
import { PRESETS, RANKS, passes, runBacktest, rowsOf } from './lib/backtest.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (x, d = 1) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(d));
const pctS = (x, d = 1) => (x == null || !Number.isFinite(x) ? '—' : `${x > 0 ? '+' : ''}${x.toFixed(d)}%`);
const cls = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : '');
const sCls = (s) => (s == null ? '' : s >= 65 ? 's-hi' : s >= 45 ? 's-mid' : 's-lo');

let SNAP = null, BT = null, MAP = new Map();
const LS = 'tw-stock-holdings-v1';
const loadHold = () => { try { return JSON.parse(localStorage.getItem(LS)) || []; } catch { return []; } };
const saveHold = (h) => localStorage.setItem(LS, JSON.stringify(h));

// ---------- 啟動 ----------
async function init() {
  if (!localStorage.getItem('tw-stock-welcome')) $('#welcome').showModal();
  $('#welcomeOk').onclick = () => { localStorage.setItem('tw-stock-welcome', '1'); $('#welcome').close(); };
  document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  try {
    SNAP = await (await fetch(`data/snapshot.json?t=${Date.now()}`)).json();
    MAP = new Map(SNAP.rows.map((r) => [r.c, r]));
  } catch { SNAP = null; }
  try { BT = await (await fetch(`data/backtest.json?t=${Date.now()}`)).json(); } catch { BT = null; }
  renderHeader();
  renderHold();
  renderScreen();
  renderBT();
  renderAbout();
  const t = location.hash.slice(1);
  if (['hold', 'screen', 'bt', 'about'].includes(t)) showTab(t);
}
function showTab(t) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  document.querySelectorAll('main section').forEach((s) => (s.hidden = s.id !== `tab-${t}`));
  history.replaceState(null, '', `#${t}`);
}

function renderHeader() {
  if (!SNAP) { $('#dataDate').textContent = '資料還沒準備好'; $('#market').hidden = true; return; }
  $('#dataDate').textContent = `資料日 ${SNAP.date}`;
  const m = SNAP.market || {};
  const g = m.close && m.ma60 ? (m.close / m.ma60 - 1) * 100 : null;
  const tone = g == null ? '資料累積中' : g > 0 ? (m.breadth >= 50 ? '偏多' : '指數強、個股分歧') : (m.breadth < 40 ? '偏弱' : '整理');
  $('#market').innerHTML = `大盤溫度：<b>${tone}</b>　0050 ${g == null ? '季線資料累積中' : `距季線 <span class="${cls(g)}">${pctS(g)}</span>`}　·　20 日 <span class="${cls(m.ret20)}">${pctS(m.ret20)}</span>　·　站上季線的股票 ${m.breadth == null ? '—' : m.breadth + '%'}`;
}

// ---------- 分數元件 ----------
function scoreBadge(s) { return `<span class="score ${sCls(s)}">${s ?? '—'}</span>`; }
function dimBars(d) {
  return `<div class="bars">${Object.keys(WEIGHTS).map((k) => `<span>${DIM_NAMES[k]}</span><div class="bar"><i style="width:${d?.[k] ?? 0}%"></i></div><span>${d?.[k] ?? '—'}</span>`).join('')}</div>`;
}

// ---------- 持股健檢 ----------
function signals(r, h, weight) {
  const out = [];
  if (!r) return [{ t: '找不到這檔的資料（目前只有上市股票）', l: 'warn' }];
  const add = (t, l) => out.push({ t, l });
  if (h.stop && h.cost && r.p <= h.cost * (1 - h.stop / 100)) add(`已到你設的停損（成本下跌 ${h.stop}%）`, 'bad');
  if (h.target) {
    if (r.p >= h.target) add(`已超過你的目標價 ${h.target}`, 'info');
    else if (r.p >= h.target * 0.95) add(`接近目標價 ${h.target}（差 ${fmt((h.target / r.p - 1) * 100)}%）`, 'info');
  }
  if (r.ry != null) {
    if (r.ry < 0) add(`月營收年減 ${fmt(-r.ry)}%`, 'warn');
    else if (r.ry >= 20) add(`月營收年增 ${fmt(r.ry)}%`, 'good');
  }
  if (r.rc != null && r.rc < 0) add(`今年累計營收衰退 ${fmt(-r.rc)}%`, 'warn');
  if (r.g60 != null) r.g60 < 0 ? add(`跌破季線 ${fmt(-r.g60)}%`, 'warn') : r.g60 > 35 ? add(`離季線 +${fmt(r.g60)}%，漲多`, 'warn') : add('站上季線', 'good');
  if (r.h60 && r.p < r.h60 * 0.8) add(`比 60 日高點低 ${fmt((1 - r.p / r.h60) * 100)}%`, 'warn');
  if (r.tr != null) { if (r.tr <= -1) add('投信近 20 日明顯賣超', 'warn'); else if (r.tr >= 1) add('投信近 20 日買超', 'good'); }
  if (r.fr != null) { if (r.fr <= -5) add('外資近 20 日明顯賣超', 'warn'); else if (r.fr >= 5) add('外資近 20 日買超', 'good'); }
  if (r.pr != null && r.pr > 1.5) add(`本益比是同業的 ${fmt(r.pr)} 倍`, 'warn');
  if (r.pe == null || r.pe <= 0) add('近四季沒有獲利或沒有本益比', 'warn');
  if (weight > 0.3) add(`占持股 ${fmt(weight * 100, 0)}%，部位集中`, 'warn');
  return out;
}
function verdict(r, sig) {
  if (!r) return { t: '—', l: '' };
  const bad = sig.filter((s) => s.l === 'bad').length, warn = sig.filter((s) => s.l === 'warn').length;
  if (bad || warn >= 3 || (r.s != null && r.s < 35)) return { t: '訊號偏弱：值得重新檢查當初買的理由', l: 'bad' };
  if (warn >= 1 || (r.s != null && r.s < 50)) return { t: '訊號中性：有幾點要留意', l: 'warn' };
  return { t: '訊號偏強：目前條件沒有轉壞', l: 'good' };
}

function renderHold() {
  const el = $('#tab-hold');
  const hold = loadHold();
  const vals = hold.map((h) => (MAP.get(h.code)?.p || h.cost || 0) * (h.shares || 0));
  const total = vals.reduce((s, x) => s + x, 0);
  const costTotal = hold.reduce((s, h) => s + (h.cost || 0) * (h.shares || 0), 0);
  let html = '';
  if (!SNAP) html += `<div class="note">還沒有每日資料。第一次部署後，等每天的自動更新跑完就會出現。</div>`;
  if (hold.length) {
    html += `<div class="card row"><div><div class="muted small">持股市值</div><b>${Math.round(total).toLocaleString()}</b></div><div class="sp"></div><div><div class="muted small">未實現損益</div><b class="${cls(total - costTotal)}">${Math.round(total - costTotal).toLocaleString()}（${pctS(costTotal ? (total / costTotal - 1) * 100 : null)}）</b></div></div>`;
  }
  hold.forEach((h, i) => {
    const r = MAP.get(h.code);
    const w = total ? vals[i] / total : 0;
    const sig = signals(r, h, w);
    const v = verdict(r, sig);
    const pl = r && h.cost ? (r.p / h.cost - 1) * 100 : null;
    html += `<div class="card">
      <div class="row">${scoreBadge(r?.s)}<div><b>${esc(h.code)} ${esc(r?.n || '')}</b><div class="muted small">${r ? `${r.p}（${r.ch > 0 ? '+' : ''}${r.ch ?? ''}）` : ''}　成本 ${h.cost ?? '—'}　${h.shares ?? 0} 股</div></div><div class="sp"></div><b class="${cls(pl)}">${pctS(pl)}</b></div>
      <div class="verdict sig ${v.l}" style="margin-top:8px">${v.t}</div>
      <div>${sig.map((s) => `<span class="sig ${s.l}">${esc(s.t)}</span>`).join('')}</div>
      ${r ? dimBars(r.d) : ''}
      ${h.note ? `<div class="note">買進理由：${esc(h.note)}</div>` : ''}
      <div class="row" style="margin-top:8px"><button class="btn" data-detail="${esc(h.code)}">看細節</button><button class="btn" data-edit="${i}">編輯</button><div class="sp"></div><button class="btn" data-del="${i}">刪除</button></div>
    </div>`;
  });
  if (!hold.length) html += `<div class="empty">還沒有持股。在下面輸入股票代號、股數和成本，就會幫你打分數和列出要留意的地方。<br>持股只存在這支手機的瀏覽器裡，不會上傳。</div>`;
  html += holdForm();
  html += `<details class="card"><summary>備份或搬到別的裝置</summary><p class="muted small">複製下面的文字存起來，換手機時貼回來按「匯入」。</p><textarea id="hjson" rows="4">${esc(JSON.stringify(hold))}</textarea><div class="row"><button class="btn" id="himport">匯入</button></div></details>`;
  el.innerHTML = html;
  el.querySelectorAll('[data-del]').forEach((b) => (b.onclick = () => { const h = loadHold(); if (!confirm(`刪除 ${h[b.dataset.del].code}？`)) return; h.splice(b.dataset.del, 1); saveHold(h); renderHold(); }));
  el.querySelectorAll('[data-edit]').forEach((b) => (b.onclick = () => { renderHold(); fillForm(loadHold()[b.dataset.edit], b.dataset.edit); }));
  el.querySelectorAll('[data-detail]').forEach((b) => (b.onclick = () => showDetail(b.dataset.detail)));
  $('#hsave').onclick = saveForm;
  $('#himport').onclick = () => { try { const a = JSON.parse($('#hjson').value); if (!Array.isArray(a)) throw 0; saveHold(a); renderHold(); } catch { alert('格式不對'); } };
  $('#hcode').oninput = () => { const r = MAP.get($('#hcode').value.trim()); $('#hname').textContent = r ? r.n : ''; };
}
function holdForm() {
  return `<div class="card" id="hform"><h3 id="hformTitle">新增持股</h3><input type="hidden" id="hidx">
    <div class="grid2">
      <label><span>股票代號 <span id="hname"></span></span><input id="hcode" inputmode="numeric" placeholder="例如 3017"></label>
      <label>股數<input id="hshares" type="number" inputmode="numeric" placeholder="1000 = 一張"></label>
      <label>平均成本<input id="hcost" type="number" inputmode="decimal" step="any"></label>
      <label>目標價（選填）<input id="htarget" type="number" inputmode="decimal" step="any"></label>
      <label>停損 %（選填）<input id="hstop" type="number" inputmode="decimal" placeholder="例如 15"></label>
    </div>
    <label style="margin-top:8px">當初買進的理由（選填，之後回頭檢查用）<textarea id="hnote" rows="2" placeholder="例如：AI 伺服器散熱需求、營收連續成長"></textarea></label>
    <div class="row" style="margin-top:8px"><button class="primary" id="hsave">儲存</button></div></div>`;
}
function fillForm(h, i) {
  $('#hformTitle').textContent = `編輯 ${h.code}`;
  $('#hidx').value = i; $('#hcode').value = h.code; $('#hshares').value = h.shares ?? ''; $('#hcost').value = h.cost ?? '';
  $('#htarget').value = h.target ?? ''; $('#hstop').value = h.stop ?? ''; $('#hnote').value = h.note ?? '';
  $('#hform').scrollIntoView({ behavior: 'smooth' });
}
function saveForm() {
  const n = (id) => { const v = $(id).value.trim(); return v === '' ? null : Number(v); };
  const code = $('#hcode').value.trim().toUpperCase();
  if (!code) return alert('請輸入股票代號');
  const h = { code, shares: n('#hshares'), cost: n('#hcost'), target: n('#htarget'), stop: n('#hstop'), note: $('#hnote').value.trim() };
  const all = loadHold();
  const i = $('#hidx').value;
  if (i !== '') all[i] = h; else all.push(h);
  saveHold(all);
  renderHold();
}

// ---------- 細節 ----------
function showDetail(code) {
  const r = MAP.get(code);
  const d = $('#detail');
  if (!r) { d.innerHTML = `<p>找不到 ${esc(code)} 的資料。</p><button class="btn" onclick="this.closest('dialog').close()">關閉</button>`; d.showModal(); return; }
  d.innerHTML = `<div class="row">${scoreBadge(r.s)}<div><b>${r.c} ${esc(r.n)}</b><div class="muted small">${esc(r.i)}　收盤 ${r.p}</div></div><div class="sp"></div><button class="btn" id="dclose">關閉</button></div>
  ${dimBars(r.d)}
  <h3>基本面</h3><div class="kv"><b>月營收年增</b><span>${pctS(r.ry)}（同業中位數 ${pctS(r.iry)}）</span><b>月營收月增</b><span>${pctS(r.rm)}</span><b>今年累計年增</b><span>${pctS(r.rc)}</span><b>毛利率 / 營益率</b><span>${fmt(r.gm)}% / ${fmt(r.om)}%</span><b>今年累計 EPS</b><span>${r.eps ?? '—'}（${esc(r.eq || '')}）</span></div>
  <h3>評價</h3><div class="kv"><b>本益比</b><span>${r.pe > 0 ? r.pe : '虧損或無資料'}（同業中位數 ${r.ipe ?? '—'}，${r.pr != null ? fmt(r.pr, 2) + ' 倍' : '—'}）</span><b>股價淨值比</b><span>${r.pb ?? '—'}</span><b>殖利率</b><span>${r.dy ?? '—'}%</span></div>
  <h3>籌碼（近 20 日，占成交量）</h3><div class="kv"><b>外資</b><span class="${cls(r.fr)}">${pctS(r.fr, 2)}（${(r.f20 ?? 0).toLocaleString()} 股）</span><b>投信</b><span class="${cls(r.tr)}">${pctS(r.tr, 2)}（${(r.t20 ?? 0).toLocaleString()} 股）</span><b>投信近 5 日</b><span>${(r.t5 ?? 0).toLocaleString()} 股</span></div>
  <h3>趨勢</h3><div class="kv"><b>月線 / 季線</b><span>${r.m20 ?? '—'} / ${r.m60 ?? '—'}</span><b>距季線</b><span class="${cls(r.g60)}">${pctS(r.g60)}</span><b>20 日 / 60 日漲跌</b><span>${pctS(r.r20)} / ${pctS(r.r60)}</span><b>歷史天數</b><span>${r.days} 天${r.days < 60 ? '（季線資料還在累積）' : ''}</span></div>
  <p class="muted small">分數只依公開資料和固定規則計算，不是投資建議。</p>`;
  d.showModal();
  $('#dclose').onclick = () => d.close();
}

// ---------- 選股 ----------
const toBt = (r) => ({ code: r.c, score: r.s, revYoY: r.ry, pe: r.pe, peRel: r.pr, pb: r.pb, dy: r.dy, g60: r.g60, ret60: r.r60, ret20: r.r20, fr: r.fr, tr: r.tr });
let SC = { preset: 'score', filters: {}, rank: 'score', minVal: 1, ind: '' };
function filterControls(f, prefix) {
  return `<div class="grid2">
    <label>最低總分<input type="number" id="${prefix}minScore" value="${f.minScore ?? ''}" placeholder="不限"></label>
    <label>營收年增至少 %<input type="number" id="${prefix}minRevYoY" value="${f.minRevYoY ?? ''}" placeholder="不限"></label>
    <label>本益比 ÷ 同業 最多<input type="number" step="0.1" id="${prefix}maxPeRel" value="${f.maxPeRel ?? ''}" placeholder="不限，1 = 同業中位數"></label>
    <label>殖利率至少 %<input type="number" step="0.5" id="${prefix}minDY" value="${f.minDY ?? ''}" placeholder="不限"></label>
  </div>
  <div class="row" style="margin-top:6px">
    <label class="ck"><input type="checkbox" id="${prefix}aboveMA60" ${f.aboveMA60 ? 'checked' : ''}>站上季線</label>
    <label class="ck"><input type="checkbox" id="${prefix}trustBuy" ${f.trustBuy ? 'checked' : ''}>投信買超</label>
    <label class="ck"><input type="checkbox" id="${prefix}foreignBuy" ${f.foreignBuy ? 'checked' : ''}>外資買超</label>
    <label class="ck"><input type="checkbox" id="${prefix}instBuy" ${f.instBuy ? 'checked' : ''}>外資+投信合計買超</label>
  </div>`;
}
function readFilters(prefix) {
  const n = (k) => { const v = $(`#${prefix}${k}`).value.trim(); return v === '' ? undefined : Number(v); };
  const c = (k) => $(`#${prefix}${k}`).checked || undefined;
  return { minScore: n('minScore'), minRevYoY: n('minRevYoY'), maxPeRel: n('maxPeRel'), minDY: n('minDY'), aboveMA60: c('aboveMA60'), trustBuy: c('trustBuy'), foreignBuy: c('foreignBuy'), instBuy: c('instBuy') };
}
function rankSelect(id, v) { return `<select id="${id}">${Object.entries(RANKS).map(([k, r]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${r.name}</option>`).join('')}</select>`; }

function renderScreen() {
  const el = $('#tab-screen');
  if (!SNAP) { el.innerHTML = `<div class="empty">還沒有每日資料。</div>`; return; }
  const inds = [...new Set(SNAP.rows.map((r) => r.i))].sort();
  el.innerHTML = `<div class="card"><div class="muted small">常用條件（和「回測」頁同一組，可以先看哪組過去比較有效）</div>
    <div>${PRESETS.map((p) => `<button class="chip ${SC.preset === p.id ? 'on' : ''}" data-p="${p.id}">${p.name}</button>`).join('')}</div>
    <details style="margin-top:6px" ${SC.preset === 'custom' ? 'open' : ''}><summary>自訂條件</summary>${filterControls(SC.filters, 's_')}
    <div class="grid2" style="margin-top:6px"><label>排序<span>${rankSelect('s_rank', SC.rank)}</span></label>
    <label>每日成交值至少（億）<input type="number" step="0.5" id="s_minVal" value="${SC.minVal}"></label>
    <label>產業<select id="s_ind"><option value="">全部</option>${inds.map((i) => `<option ${i === SC.ind ? 'selected' : ''}>${esc(i)}</option>`).join('')}</select></label></div>
    <div class="row" style="margin-top:8px"><button class="primary" id="s_go">套用</button></div></details></div>
    <div id="s_out"></div>`;
  el.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => { const p = PRESETS.find((x) => x.id === b.dataset.p); SC = { ...SC, preset: p.id, filters: { ...p.filters }, rank: p.rank }; renderScreen(); }));
  $('#s_go').onclick = () => { SC = { preset: 'custom', filters: readFilters('s_'), rank: $('#s_rank').value, minVal: Number($('#s_minVal').value || 0), ind: $('#s_ind').value }; renderScreen(); };
  const key = RANKS[SC.rank].key;
  const list = SNAP.rows.filter((r) => (r.v || 0) >= SC.minVal * 1e8 && (!SC.ind || r.i === SC.ind))
    .map((r) => ({ r, b: toBt(r) })).filter((x) => passes(x.b, SC.filters) && key(x.b) != null)
    .sort((a, b) => key(b.b) - key(a.b));
  const top = list.slice(0, 50);
  $('#s_out').innerHTML = `<div class="muted small">符合 ${list.length} 檔${list.length > 50 ? '，列出前 50' : ''}。點一列看細節。</div>
  <div class="card scroll"><table><thead><tr><th>股票</th><th>總分</th><th>營收<br>年增</th><th>本益比<br>/同業</th><th>距<br>季線</th><th>投信<br>20 日</th></tr></thead><tbody>
  ${top.map(({ r }) => `<tr data-c="${r.c}"><td>${r.c} ${esc(r.n)}<div class="muted small">${esc(r.i)}</div></td><td><b>${r.s ?? '—'}</b></td><td class="${cls(r.ry)}">${pctS(r.ry, 0)}</td><td>${r.pe > 0 ? r.pe : '虧損'} / ${r.pr != null ? fmt(r.pr, 2) : '—'}</td><td class="${cls(r.g60)}">${pctS(r.g60, 0)}</td><td class="${cls(r.tr)}">${pctS(r.tr, 2)}</td></tr>`).join('')}
  </tbody></table>${top.length ? '' : '<div class="empty">沒有符合的股票，放寬一點條件試試。</div>'}</div>
  <p class="muted small">名單是條件篩選的結果，不是推薦買進。成交值門檻是為了排除很難買賣的冷門股。</p>`;
  $('#s_out').querySelectorAll('tr[data-c]').forEach((tr) => (tr.onclick = () => showDetail(tr.dataset.c)));
}

// ---------- 回測 ----------
let BC = { filters: {}, rank: 'score', topN: 10, cost: 0.3 };
const pc = (x, d = 1) => (x == null ? '—' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);
function renderBT() {
  const el = $('#tab-bt');
  if (!BT) { el.innerHTML = `<div class="empty">歷史資料還在準備。第一次要跑「回補歷史資料」（大約 2 到 3 小時，自動進行），跑完這裡就會出現各組條件的回測結果。</div>`; return; }
  const ms = BT.months.filter((m) => (BT.data[m] || []).some((a) => a[1] != null));
  const pr = BT.presetResults || [];
  el.innerHTML = `<div class="note">用 ${BT.stocks} 檔股票（${esc(BT.rule)}）在 ${ms[0]} 到 ${ms[ms.length - 1]} 每月底依條件選股、等權持有一個月。過去有效不代表以後有效。</div>
  <div class="card scroll"><h3>常用條件比較</h3><div class="muted small">同期 0050 年化 ${pc(pr[0]?.bench)}</div><table><thead><tr><th>條件</th><th>年化</th><th>最大<br>回落</th><th>贏 0050<br>月份</th><th>前半段<br>超額</th><th>後半段<br>超額</th></tr></thead><tbody>
  ${pr.map((r) => { const p = PRESETS.find((x) => x.id === r.id); return `<tr data-p="${r.id}"><td>${p?.name || r.id}</td><td class="${cls(r.cagr)}">${pc(r.cagr)}</td><td>${pc(r.mdd)}</td><td>${fmt(r.win * 100, 0)}%</td><td class="${cls(r.h1)}">${pc(r.h1)}</td><td class="${cls(r.h2)}">${pc(r.h2)}</td></tr>`; }).join('')}
  </tbody></table><p class="muted small">「前半段 / 後半段超額」是把期間切兩半，各自比 0050 多賺多少。兩段都贏，條件比較可能是真的有用；只有一段贏，可能只是運氣。點一列可以載入那組條件。</p></div>
  <div class="card"><h3>自訂回測</h3>${filterControls(BC.filters, 'b_')}
  <div class="grid2" style="margin-top:6px"><label>排序<span>${rankSelect('b_rank', BC.rank)}</span></label><label>每月持有幾檔<input type="number" id="b_topN" value="${BC.topN}"></label>
  <label>單邊交易成本 %<input type="number" step="0.05" id="b_cost" value="${BC.cost}"></label></div>
  <div class="row" style="margin-top:8px"><button class="primary" id="b_go">跑回測</button></div></div>
  <div id="b_out"></div>`;
  el.querySelectorAll('tr[data-p]').forEach((tr) => (tr.onclick = () => { const p = PRESETS.find((x) => x.id === tr.dataset.p); BC = { ...BC, filters: { ...p.filters }, rank: p.rank, topN: p.topN }; renderBT(); runBT(); }));
  $('#b_go').onclick = () => { BC = { filters: readFilters('b_'), rank: $('#b_rank').value, topN: Number($('#b_topN').value) || 10, cost: Number($('#b_cost').value) || 0 }; runBT(); };
}
function runBT() {
  const r = runBacktest(BT, { filters: BC.filters, rank: BC.rank, topN: BC.topN, cost: BC.cost / 100 });
  const last = BT.months[BT.months.length - 1];
  const key = RANKS[BC.rank].key;
  const now = rowsOf(BT, last).filter((x) => passes(x, BC.filters) && key(x) != null).sort((a, b) => key(b) - key(a)).slice(0, BC.topN);
  $('#b_out').innerHTML = `<div class="card"><div class="grid2">
    <div><div class="muted small">年化報酬</div><b class="${cls(r.cagr)}">${pc(r.cagr)}</b></div><div><div class="muted small">0050 年化</div><b>${pc(r.bench.cagr)}</b></div>
    <div><div class="muted small">最大回落</div><b>${pc(r.mdd)}</b></div><div><div class="muted small">贏 0050 的月份</div><b>${fmt(r.winRate * 100, 0)}%</b></div>
    <div><div class="muted small">前半段（${r.halves.first.from}～）</div><b class="${cls(r.halves.first.cagr - r.halves.first.bench)}">超額 ${pc(r.halves.first.cagr - r.halves.first.bench)}</b></div>
    <div><div class="muted small">後半段（${r.halves.second.from}～）</div><b class="${cls(r.halves.second.cagr - r.halves.second.bench)}">超額 ${pc(r.halves.second.cagr - r.halves.second.bench)}</b></div>
    </div>${r.emptyMonths ? `<p class="muted small">有 ${r.emptyMonths} 個月沒有股票符合，那幾個月當作空手。</p>` : ''}
    ${chart(r.curve, r.bench.curve, r.months)}<div class="muted small">藍線：這組條件　灰線：0050</div></div>
    <div class="card"><h3>這組條件最新選出（${last}）</h3>${now.length ? now.map((x) => `<span class="chip" data-c="${x.code}">${x.code} ${esc(BT.names?.[x.code] || '')}</span>`).join('') : '<div class="muted">沒有符合的股票</div>'}
    <p class="muted small">只限回測的 ${BT.stocks} 檔，完整名單請到「選股」頁。</p></div>`;
  $('#b_out').querySelectorAll('[data-c]').forEach((b) => (b.onclick = () => showDetail(b.dataset.c)));
}
function chart(a, b, months) {
  const all = [...a, ...b], lo = Math.min(1, ...all), hi = Math.max(...all);
  const W = 600, H = 200, P = 6;
  const y = (v) => H - P - ((Math.log(v) - Math.log(lo)) / (Math.log(hi) - Math.log(lo) || 1)) * (H - 2 * P);
  const x = (i) => P + (i / Math.max(1, a.length - 1)) * (W - 2 * P);
  const path = (s) => s.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><line x1="0" x2="${W}" y1="${y(1)}" y2="${y(1)}" stroke="#334155" stroke-dasharray="4"/><path d="${path(b)}" fill="none" stroke="#94a3b8" stroke-width="2"/><path d="${path(a)}" fill="none" stroke="#38bdf8" stroke-width="2.5"/></svg><div class="row muted small"><span>${months[0]}</span><div class="sp"></div><span>${months[months.length - 1]}</span></div>`;
}

// ---------- 說明 ----------
function renderAbout() {
  $('#tab-about').innerHTML = `<div class="card"><h3>分數怎麼算</h3>
  <p>每檔股票依五個面向各打 0–100 分，再加權成總分（缺資料的面向不算，權重由其他面向分攤）：</p>
  <ul>
  <li><b>基本面 30%</b>：最新月營收年增率、近三個月年增、今年累計年增、營業利益率。</li>
  <li><b>評價 20%</b>：本益比和同產業中位數相比、股價淨值比、殖利率。虧損公司本益比分數為 0。</li>
  <li><b>產業 10%</b>：同產業的營收年增中位數、近 20 日漲跌中位數，看產業景氣和題材熱度。</li>
  <li><b>籌碼 20%</b>：外資、投信近 20 日買賣超占成交量的比例，加上投信近 5 日動向。</li>
  <li><b>趨勢 20%</b>：股價和月線、季線的距離，20 日和 60 日漲跌。離季線超過 35% 會扣分（追高風險）。</li>
  </ul>
  <p>上方的「大盤溫度」用 0050 和季線的距離、全市場站上季線的比例，粗略看整體市場的風險。</p></div>
  <div class="card"><h3>資料來源和更新</h3><ul>
  <li>每日：臺灣證券交易所 OpenAPI（收盤行情、本益比/殖利率/淨值比、月營收、綜合損益、營益分析）和三大法人買賣超日報。每個交易日晚上自動更新。</li>
  <li>回測：FinMind 的歷史股價、除權息、月營收、本益比、法人買賣超，每月更新一次。報酬已還原除權息。</li>
  <li>目前只有上市股票，上櫃股票之後再加。</li></ul></div>
  <div class="card"><h3>回測要注意</h3><ul>
  <li>回測名單是「今天」成交值前 150 名，等於事先知道哪些公司後來變大，結果會比實際好看（倖存者偏差）。</li>
  <li>月營收假設每月 10 日前公布，用上個月的營收在月底選股。</li>
  <li>條件試越多組，越容易找到「剛好在過去有效」的組合。看前後兩段是否都贏 0050，比只看總報酬可靠。</li>
  <li>交易成本預設單邊 0.3%，沒有算滑價。</li></ul></div>
  <div class="card"><h3>重要</h3><p>這是個人參考工具，只整理公開資料和依規則打分數，<b>不是投資建議</b>，也不連券商、不能下單。資料可能延遲或有錯，請以官方公告為準。</p></div>`;
}

init();
