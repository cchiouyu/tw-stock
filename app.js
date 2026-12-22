import { DIM_NAMES, WEIGHTS } from './lib/score.js';
import { PRESETS, RANKS, DEFAULT_RISK, presetRisk, passes, runBacktest } from './lib/backtest.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (x, d = 1) => (x == null || !Number.isFinite(x) ? '—' : x.toFixed(d));
const pctS = (x, d = 1) => (x == null || !Number.isFinite(x) ? '—' : `${x > 0 ? '+' : ''}${x.toFixed(d)}%`);
const cls = (x) => (x > 0 ? 'up' : x < 0 ? 'down' : '');
const sCls = (s) => (s == null ? '' : s >= 65 ? 's-hi' : s >= 45 ? 's-mid' : 's-lo');

let SNAP = null, BT = null, BT_LOADED = false, MAP = new Map(), NEWS = null;
const LS = 'tw-stock-holdings-v1';
const loadHold = () => { try { return JSON.parse(localStorage.getItem(LS)) || []; } catch { return []; } };
const saveHold = (h) => localStorage.setItem(LS, JSON.stringify(h));

// ---------- 重大訊息提醒（只提醒，不算進分數、不進回測）----------
const NLS = 'tw-stock-news-days', NEWS_OPTS = [1, 3, 7, 14, 30];
const newsDays = () => { const v = Number(localStorage.getItem(NLS)); return NEWS_OPTS.includes(v) ? v : 7; };
const addDaysISO = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
function recentNews(code) {
  const a = NEWS?.s?.[code];
  if (!a) return [];
  const from = addDaysISO(NEWS.asOf, -(newsDays() - 1)); // 含資料最新那天，往前算 N 天
  return a.filter((x) => x[0] >= from);
}
function newsBadge(code) {
  const n = recentNews(code).length;
  return n ? `<span class="nb" data-detail="${esc(code)}" title="最近 ${newsDays()} 天有 ${n} 則重大訊息">重訊 ${n}</span>` : '';
}
function newsDaysSelect(id) {
  if (!NEWS) return '';
  return `<label class="nsel">最近 <select id="${id}">${NEWS_OPTS.map((d) => `<option value="${d}" ${d === newsDays() ? 'selected' : ''}>${d}</option>`).join('')}</select> 天有重大訊息的股票標「重訊」</label>`;
}
function bindNewsDays(id) {
  const el = $(`#${id}`);
  if (el) el.onchange = () => { localStorage.setItem(NLS, el.value); renderHold(); renderScreen(); };
}

// ---------- 啟動 ----------
async function init() {
  if (!localStorage.getItem('tw-stock-welcome')) $('#welcome').showModal();
  $('#welcomeOk').onclick = () => { localStorage.setItem('tw-stock-welcome', '1'); $('#welcome').close(); };
  document.querySelectorAll('.tabs button').forEach((b) => (b.onclick = () => showTab(b.dataset.tab)));
  const newsP = fetch(`data/news.json?t=${Date.now()}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  try {
    SNAP = await (await fetch(`data/snapshot.json?t=${Date.now()}`)).json();
    MAP = new Map([...SNAP.rows, ...(SNAP.etfs || [])].map((r) => [r.c, r])); // ETF 只給持股和細節頁查，不進選股
  } catch { SNAP = null; }
  NEWS = await newsP;
  renderHeader();
  renderHold();
  renderScreen();
  renderBT();
  renderAbout();
  const t = location.hash.slice(1);
  if (['hold', 'screen', 'bt', 'about'].includes(t)) showTab(t);
  // 回測資料比較大，畫面出來以後再載
  try { const res = await fetch(`data/backtest.json?t=${Date.now()}`); BT = res.ok ? await res.json() : null; } catch { BT = null; }
  BT_LOADED = true;
  renderBT();
}
function showTab(t) {
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  document.querySelectorAll('main section').forEach((s) => (s.hidden = s.id !== `tab-${t}`));
  history.replaceState(null, '', `#${t}`);
}

function renderHeader() {
  if (!SNAP) { $('#dataDate').textContent = '資料還沒準備好'; $('#market').hidden = true; return; }
  const nTw = SNAP.rows.filter((r) => r.mk === 'tw').length, nTp = SNAP.rows.length - nTw;
  $('#dataDate').textContent = `資料日 ${SNAP.date}　上市 ${nTw}・上櫃 ${nTp} 檔`;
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
  if (!r) return [{ t: '找不到這檔的資料（只有上市櫃普通股和 0050）', l: 'warn' }];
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
  if (r.d52 != null && r.d52 <= -20) add(`比 52 週高點低 ${fmt(-r.d52)}%`, 'warn');
  if (r.tr != null) { if (r.tr <= -1) add('投信近 20 日明顯賣超', 'warn'); else if (r.tr >= 1) add('投信近 20 日買超', 'good'); }
  if (r.fr != null) { if (r.fr <= -5) add('外資近 20 日明顯賣超', 'warn'); else if (r.fr >= 5) add('外資近 20 日買超', 'good'); }
  if (r.rh === 1) add('月營收創 12 個月新高', 'good');
  if (r.pd === 1) add('營收比去年同季成長，獲利卻衰退', 'warn');
  if (r.gmy != null && r.omy != null) { if (r.gmy > 0 && r.omy > 0) add('毛利率、營益率都比去年同季高', 'good'); else if (r.gmy < 0 && r.omy < 0) add('毛利率、營益率都比去年同季低', 'warn'); }
  if (r.pr != null && r.pr > 1.5) add(`本益比是同業的 ${fmt(r.pr)} 倍`, 'warn');
  if (r.mu != null && r.mu > DEFAULT_RISK.maxMargin) add(`融資使用率 ${fmt(r.mu)}%，偏高`, 'warn');
  if (r.pl != null && r.pl > DEFAULT_RISK.maxPledge) add(`董監持股質押 ${fmt(r.pl)}%，偏高`, 'warn');
  if (r.v20 != null && r.v20 < DEFAULT_RISK.minVal20) add(`20 日均成交值只有 ${fmt(r.v20)} 百萬元，不好買賣`, 'warn');
  if (r.bs != null && r.bs >= 3) add(`千張大戶持股連 ${r.bs} 週增加`, 'good');
  if (!r.etf && (r.pe == null || r.pe <= 0)) add('近四季沒有獲利或沒有本益比', 'warn');
  if (weight > 0.3 && !r.etf) add(`占持股 ${fmt(weight * 100, 0)}%，部位集中`, 'warn'); // 0050 本身就分散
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
  if (hold.length && NEWS) html += `<div class="muted small" style="margin:0 2px 8px">${newsDaysSelect('h_nd')}</div>`;
  hold.forEach((h, i) => {
    const r = MAP.get(h.code);
    const w = total ? vals[i] / total : 0;
    const sig = signals(r, h, w);
    const v = verdict(r, sig);
    const pl = r && h.cost ? (r.p / h.cost - 1) * 100 : null;
    html += `<div class="card">
      <div class="row">${scoreBadge(r?.s)}<div><b>${esc(h.code)} ${esc(r?.n || '')}</b>${newsBadge(h.code)}<div class="muted small">${r ? `${r.p}${r.ch != null ? `（${r.ch > 0 ? '+' : ''}${r.ch}）` : ''}` : ''}　成本 ${h.cost ?? '—'}　${h.shares ?? 0} 股</div></div><div class="sp"></div><b class="${cls(pl)}">${pctS(pl)}</b></div>
      <div class="verdict sig ${v.l}" style="margin-top:8px">${v.t}</div>
      <div>${sig.map((s) => `<span class="sig ${s.l}">${esc(s.t)}</span>`).join('')}</div>
      ${r?.etf ? '<div class="muted small" style="margin-top:6px">ETF 不打分數，只看股價趨勢和法人買賣。</div>' : r ? dimBars(r.d) : ''}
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
  bindNewsDays('h_nd');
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
const yn = (b, t, f) => (b === 1 ? t : b === 0 ? f : '—');
function showDetail(code) {
  const r = MAP.get(code);
  const d = $('#detail');
  if (!r) { d.innerHTML = `<p>找不到 ${esc(code)} 的資料。</p><button class="btn" onclick="this.closest('dialog').close()">關閉</button>`; d.showModal(); return; }
  if (r.etf) return showEtf(r, d);
  const mkName = r.mk === 'tp' ? '上櫃' : '上市';
  const pp = (x) => (x == null ? '—' : `${x > 0 ? '+' : ''}${x.toFixed(1)} 個百分點`);
  const lots = (x) => (x == null ? '—' : `${x.toLocaleString()} 張`);
  d.innerHTML = `<div class="row">${scoreBadge(r.s)}<div><b>${r.c} ${esc(r.n)}</b><div class="muted small">${mkName}・${esc(r.i)}　收盤 ${r.p}</div></div><div class="sp"></div><button class="btn" id="dclose">關閉</button></div>
  ${dimBars(r.d)}
  ${newsSection(code)}
  <h3>營收（${esc(r.rmo || SNAP.revMonth || '')}）</h3><div class="kv"><b>月營收年增</b><span>${pctS(r.ry)}（同業中位數 ${pctS(r.iry)}）</span><b>近 3 個月年增</b><span>${pctS(r.ry3)}</span><b>月營收月增</b><span>${pctS(r.rm)}</span><b>今年累計年增</b><span>${pctS(r.rc)}</span>
  <b>12 個月新高</b><span>${yn(r.rh, '是', '不是')}</span><b>連續年增</b><span>${r.rs != null ? `${r.rs} 個月` : '—'}</span></div>
  <h3>獲利品質（${esc(r.eq || '—')} 單季）</h3><div class="kv"><b>毛利率</b><span>${fmt(r.gm)}%（比去年同季 ${pp(r.gmy)}）</span><b>營業利益率</b><span>${fmt(r.om)}%（比去年同季 ${pp(r.omy)}）</span>
  <b>ROE（近四季）</b><span>${r.roe != null ? fmt(r.roe) + '%' : '—'}</span><b>單季營收年增</b><span>${pctS(r.qry)}</span><b>營收成長但獲利衰退</b><span>${yn(r.pd, '是', '否')}</span><b>今年累計 EPS</b><span>${r.eps ?? '—'}</span></div>
  <h3>評價</h3><div class="kv"><b>本益比</b><span>${r.pe > 0 ? r.pe : '虧損或無資料'}（同業中位數 ${r.ipe ?? '—'}，${r.pr != null ? fmt(r.pr, 2) + ' 倍' : '—'}）</span><b>股價淨值比</b><span>${r.pb ?? '—'}</span><b>殖利率</b><span>${r.dy ?? '—'}%</span></div>
  <h3>籌碼</h3><div class="kv"><b>外資近 20 日</b><span class="${cls(r.fr)}">${lots(r.f20)}（占成交量 ${pctS(r.fr, 2)}）</span><b>投信近 20 日</b><span class="${cls(r.tr)}">${lots(r.t20)}（占成交量 ${pctS(r.tr, 2)}）</span><b>投信近 5 日</b><span>${lots(r.t5)}</span>
  <b>千張大戶持股</b><span>${r.bp != null ? `${fmt(r.bp, 2)}%（比上週 ${r.bd != null ? `${r.bd > 0 ? '+' : ''}${fmt(r.bd, 2)}` : '—'}，連增 ${r.bs ?? 0} 週）` : '—'}</span></div>
  <h3>趨勢和股價位置</h3><div class="kv"><b>月線 / 季線 / 年線</b><span>${r.m20 ?? '—'} / ${r.m60 ?? '—'} / ${r.m240 ?? '—'}</span><b>距季線 / 年線</b><span><span class="${cls(r.g60)}">${pctS(r.g60)}</span> / <span class="${cls(r.g240)}">${pctS(r.g240)}</span></span>
  <b>20 日 / 60 日漲跌</b><span>${pctS(r.r20)} / ${pctS(r.r60)}</span><b>52 週高點</b><span>${r.h52 ?? '—'}（目前距離 ${pctS(r.d52)}）</span><b>歷史天數</b><span>${r.days} 天</span></div>
  <h3>風險</h3><div class="kv"><b>融資使用率</b><span>${r.mu != null ? fmt(r.mu) + '%' : '—'}</span><b>董監持股質押</b><span>${r.pl != null ? fmt(r.pl) + '%' : '—'}</span><b>20 日均成交值</b><span>${r.v20 != null ? `${fmt(r.v20)} 百萬元` : '—'}</span></div>
  <p class="muted small">股價相關的均線、漲跌、52 週高點都已還原除權息。分數只依公開資料和固定規則計算，不是投資建議。</p>`;
  d.showModal();
  $('#dclose').onclick = () => d.close();
}

function newsSection(code) {
  if (!NEWS) return '';
  const n = newsDays(), a = recentNews(code);
  const list = a.length ? `<ul class="news">${a.map(([d, t, title]) => `<li><span class="muted small">${d.slice(5).replace('-', '/')} ${t}</span>　${esc(title)}</li>`).join('')}</ul>`
    : `<p class="muted small">最近 ${n} 天沒有重大訊息。</p>`;
  return `<h3>重大訊息（最近 ${n} 天，到 ${NEWS.asOf.slice(5).replace('-', '/')}）</h3>${list}<p class="muted small">只做提醒，不算進分數。完整內容請到公開資訊觀測站查詢。</p>`;
}

// ETF：只有股價趨勢和法人，沒有營收、財報、分數
function showEtf(r, d) {
  const lots = (x) => (x == null ? '—' : `${x.toLocaleString()} 張`);
  d.innerHTML = `<div class="row">${scoreBadge(null)}<div><b>${r.c} ${esc(r.n)}</b><div class="muted small">上市・ETF　收盤 ${r.p}</div></div><div class="sp"></div><button class="btn" id="dclose">關閉</button></div>
  <p class="muted small">ETF 沒有營收和財報，不打分數，也不會出現在選股名單裡。</p>
  <h3>趨勢和股價位置</h3><div class="kv"><b>月線 / 季線 / 年線</b><span>${r.m20 ?? '—'} / ${r.m60 ?? '—'} / ${r.m240 ?? '—'}</span><b>距季線 / 年線</b><span><span class="${cls(r.g60)}">${pctS(r.g60)}</span> / <span class="${cls(r.g240)}">${pctS(r.g240)}</span></span>
  <b>20 日 / 60 日漲跌</b><span>${pctS(r.r20)} / ${pctS(r.r60)}</span><b>52 週高點</b><span>${r.h52 ?? '—'}（目前距離 ${pctS(r.d52)}）</span></div>
  <h3>籌碼</h3><div class="kv"><b>外資近 20 日</b><span class="${cls(r.fr)}">${lots(r.f20)}（占成交量 ${pctS(r.fr, 2)}）</span><b>投信近 20 日</b><span class="${cls(r.tr)}">${lots(r.t20)}（占成交量 ${pctS(r.tr, 2)}）</span>
  <b>20 日均成交值</b><span>${r.v20 != null ? `${fmt(r.v20)} 百萬元` : '—'}</span></div>
  <p class="muted small">均線、漲跌、52 週高點都已還原配息和分割。</p>`;
  d.showModal();
  $('#dclose').onclick = () => d.close();
}

// ---------- 條件（選股、回測共用）----------
const toBt = (r) => ({ code: r.c, score: r.s, revYoY: r.ry, revYoY3: r.ry3, pe: r.pe, peRel: r.pr, pb: r.pb, dy: r.dy, g60: r.g60, ret60: r.r60, ret20: r.r20, fr: r.fr, tr: r.tr,
  gmYoY: r.gmy, omYoY: r.omy, roe: r.roe, pd: r.pd, rh: r.rh, rs: r.rs, d52: r.d52, g240: r.g240, mu: r.mu, pl: r.pl, v20: r.v20, bs: r.bs });
const opt = (v, cur, label) => `<option value="${v}" ${String(cur ?? '') === v ? 'selected' : ''}>${label}</option>`;
const ck = (id, on, label) => `<label class="ck"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}>${label}</label>`;
const numIn = (id, v, ph = '不限', step = 'any') => `<input type="number" step="${step}" inputmode="decimal" id="${id}" value="${v ?? ''}" placeholder="${ph}">`;
function filterControls(f, risk, p) {
  return `<div class="grid2">
    <label>最低總分${numIn(`${p}minScore`, f.minScore)}</label>
    <label>營收年增至少 %${numIn(`${p}minRevYoY`, f.minRevYoY)}</label>
    <label>本益比 ÷ 同業 最多${numIn(`${p}maxPeRel`, f.maxPeRel, '1 = 同業中位數')}</label>
    <label>殖利率至少 %${numIn(`${p}minDY`, f.minDY)}</label>
  </div>
  <div class="row" style="margin-top:6px">${ck(`${p}aboveMA60`, f.aboveMA60, '站上季線')}${ck(`${p}trustBuy`, f.trustBuy, '投信買超')}${ck(`${p}foreignBuy`, f.foreignBuy, '外資買超')}${ck(`${p}instBuy`, f.instBuy, '外資+投信合計買超')}</div>
  <h4 class="fh">獲利品質（最新一季，和去年同季比）</h4>
  <div class="row">${ck(`${p}gmUp`, f.gmUp, '毛利率提升')}${ck(`${p}omUp`, f.omUp, '營業利益率提升')}${ck(`${p}noProfitDown`, f.noProfitDown, '排除營收成長但獲利下滑')}</div>
  <div class="grid2"><label>ROE（近四季）至少 %${numIn(`${p}minROE`, f.minROE, '不限，例如 15')}</label></div>
  <h4 class="fh">營收創新高</h4>
  <div class="grid2"><label>條件<select id="${p}revHigh">${opt('', f.revHigh, '不限')}${opt('high', f.revHigh, '創 12 個月新高')}${opt('streak', f.revHigh, '連續年增')}${opt('either', f.revHigh, '兩者任一')}</select></label>
    <label>連續年增幾個月${numIn(`${p}revN`, f.revN ?? 3, '3', '1')}</label></div>
  <h4 class="fh">股價位置（已還原除權息）</h4>
  <div class="grid2"><label>條件<select id="${p}pos">${opt('', f.pos, '不限')}${opt('near', f.pos, '接近 52 週高點')}${opt('pullback', f.pos, '回檔 10～20% 但站上年線')}${opt('either', f.pos, '兩者任一')}</select></label>
    <label>「接近」是高點幾 % 內${numIn(`${p}nearPct`, f.nearPct ?? 5, '5')}</label></div>
  <h4 class="fh">大股東動向</h4>
  <div class="grid2"><label>千張大戶持股連續增加至少幾週${numIn(`${p}bigUp`, f.bigUp, '不限，例如 3', '1')}</label></div>
  <h4 class="fh">風險排除</h4>
  <div class="row">${ck(`${p}riskOn`, risk.on, '剔除下面任一項超過門檻的股票（沒有資料的不剔除）')}</div>
  <div class="grid2"><label>融資使用率高於 %${numIn(`${p}maxMargin`, risk.maxMargin, '不限')}</label><label>董監質押比例高於 %${numIn(`${p}maxPledge`, risk.maxPledge, '不限')}</label>
    <label>20 日均成交值低於（百萬元）${numIn(`${p}minVal20`, risk.minVal20, '不限')}</label></div>`;
}
function readFilters(p) {
  const n = (k) => { const v = $(`#${p}${k}`).value.trim(); return v === '' ? undefined : Number(v); };
  const c = (k) => $(`#${p}${k}`).checked || undefined;
  const sel = (k) => $(`#${p}${k}`).value || undefined;
  const revHigh = sel('revHigh'), pos = sel('pos');
  const filters = {
    minScore: n('minScore'), minRevYoY: n('minRevYoY'), maxPeRel: n('maxPeRel'), minDY: n('minDY'),
    aboveMA60: c('aboveMA60'), trustBuy: c('trustBuy'), foreignBuy: c('foreignBuy'), instBuy: c('instBuy'),
    gmUp: c('gmUp'), omUp: c('omUp'), noProfitDown: c('noProfitDown'), minROE: n('minROE'),
    revHigh, revN: revHigh ? n('revN') ?? 3 : undefined, pos, nearPct: pos ? n('nearPct') ?? 5 : undefined, bigUp: n('bigUp'),
  };
  for (const k in filters) if (filters[k] === undefined) delete filters[k];
  const risk = { on: !!$(`#${p}riskOn`).checked, maxMargin: n('maxMargin') ?? null, maxPledge: n('maxPledge') ?? null, minVal20: n('minVal20') ?? null };
  return { filters, risk };
}
function rankSelect(id, v) { return `<select id="${id}">${Object.entries(RANKS).map(([k, r]) => `<option value="${k}" ${k === v ? 'selected' : ''}>${r.name}</option>`).join('')}</select>`; }
// 依最新快照套條件
function pickNow(filters, risk, rank, extra = () => true) {
  const key = RANKS[rank]?.key || RANKS.score.key;
  return (SNAP?.rows || []).filter(extra).map((r) => ({ r, b: toBt(r) })).filter((x) => passes(x.b, filters, risk) && key(x.b) != null)
    .sort((a, b) => key(b.b) - key(a.b));
}
// 表格最後一欄依條件換成相關的數字
function extraCol(f, rank) {
  if (f.bigUp != null) return ['大戶<br>連增', (r) => (r.bs != null ? `${r.bs} 週` : '—')];
  if (f.pos) return ['距 52<br>週高', (r) => pctS(r.d52, 0)];
  if (f.revHigh) return ['營收<br>連增', (r) => (r.rs != null ? `${r.rs} 月` : '—')];
  if (rank === 'roe' || f.gmUp || f.omUp || f.minROE != null) return ['ROE', (r) => (r.roe != null ? `${fmt(r.roe, 0)}%` : '—')];
  return ['投信<br>20 日', (r) => `<span class="${cls(r.tr)}">${pctS(r.tr, 2)}</span>`];
}

// ---------- 選股 ----------
let SC = { preset: 'score', filters: {}, risk: { ...DEFAULT_RISK }, rank: 'score', ind: '', mk: '' };
function renderScreen() {
  const el = $('#tab-screen');
  if (!SNAP) { el.innerHTML = `<div class="empty">還沒有每日資料。</div>`; return; }
  const inds = [...new Set(SNAP.rows.map((r) => r.i))].sort();
  el.innerHTML = `<div class="card"><div class="muted small">常用條件（和「回測」頁同一組，可以先看哪組過去比較有效）</div>
    <div>${PRESETS.map((p) => `<button class="chip ${SC.preset === p.id ? 'on' : ''}" data-p="${p.id}">${p.name}</button>`).join('')}</div>
    ${SC.preset !== 'custom' ? `<div class="muted small">${esc(PRESETS.find((p) => p.id === SC.preset)?.desc || '')}</div>` : ''}
    <details style="margin-top:6px" ${SC.preset === 'custom' ? 'open' : ''}><summary>自訂條件</summary>${filterControls(SC.filters, SC.risk, 's_')}
    <div class="grid2" style="margin-top:6px"><label>排序<span>${rankSelect('s_rank', SC.rank)}</span></label>
    <label>市場<select id="s_mk">${opt('', SC.mk, '上市＋上櫃')}${opt('tw', SC.mk, '上市')}${opt('tp', SC.mk, '上櫃')}</select></label>
    <label>產業<select id="s_ind"><option value="">全部</option>${inds.map((i) => `<option ${i === SC.ind ? 'selected' : ''}>${esc(i)}</option>`).join('')}</select></label></div>
    <div class="row" style="margin-top:8px"><button class="primary" id="s_go">套用</button></div></details></div>
    <div id="s_out"></div>`;
  el.querySelectorAll('[data-p]').forEach((b) => (b.onclick = () => { const p = PRESETS.find((x) => x.id === b.dataset.p); SC = { ...SC, preset: p.id, filters: { ...p.filters }, risk: presetRisk(p), rank: p.rank }; renderScreen(); }));
  $('#s_go').onclick = () => { SC = { preset: 'custom', ...readFilters('s_'), rank: $('#s_rank').value, ind: $('#s_ind').value, mk: $('#s_mk').value }; renderScreen(); };
  const list = pickNow(SC.filters, SC.risk, SC.rank, (r) => (!SC.ind || r.i === SC.ind) && (!SC.mk || r.mk === SC.mk));
  const top = list.slice(0, 50);
  const [xh, xv] = extraCol(SC.filters, SC.rank);
  const riskTxt = SC.risk.on ? `已套用風險排除（融資使用率 > ${SC.risk.maxMargin ?? '不限'}%、董監質押 > ${SC.risk.maxPledge ?? '不限'}%、20 日均成交值 < ${SC.risk.minVal20 ?? 0} 百萬元剔除）` : '沒有套用風險排除';
  $('#s_out').innerHTML = `<div class="muted small">符合 ${list.length} 檔${list.length > 50 ? '，列出前 50' : ''}。${riskTxt}。點一列看細節。</div>
  ${NEWS ? `<div class="muted small" style="margin-top:4px">${newsDaysSelect('s_nd')}</div>` : ''}
  <div class="card scroll"><table><thead><tr><th>股票</th><th>總分</th><th>營收<br>年增</th><th>本益比<br>/同業</th><th>距<br>季線</th><th>${xh}</th></tr></thead><tbody>
  ${top.map(({ r }) => `<tr data-c="${r.c}"><td>${r.c} ${esc(r.n)}<div class="muted small">${r.mk === 'tp' ? '上櫃・' : ''}${esc(r.i)}${newsBadge(r.c)}</div></td><td><b>${r.s ?? '—'}</b></td><td class="${cls(r.ry)}">${pctS(r.ry, 0)}</td><td>${r.pe > 0 ? r.pe : '虧損'} / ${r.pr != null ? fmt(r.pr, 2) : '—'}</td><td class="${cls(r.g60)}">${pctS(r.g60, 0)}</td><td>${xv(r)}</td></tr>`).join('')}
  </tbody></table>${top.length ? '' : '<div class="empty">沒有符合的股票，放寬一點條件試試。</div>'}</div>
  <p class="muted small">名單是條件篩選的結果，不是推薦買進。缺資料的股票只有在勾了需要那項資料的條件時才會被排除。</p>`;
  $('#s_out').querySelectorAll('tr[data-c]').forEach((tr) => (tr.onclick = () => showDetail(tr.dataset.c)));
  bindNewsDays('s_nd');
}

// ---------- 回測 ----------
let BC = { filters: {}, risk: { ...DEFAULT_RISK }, rank: 'score', topN: 10, cost: 0.3 };
const pc = (x, d = 1) => (x == null ? '—' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(d)}%`);
function renderBT() {
  const el = $('#tab-bt');
  if (!BT_LOADED) { el.innerHTML = `<div class="empty">回測資料載入中…</div>`; return; }
  if (!BT) {
    const h = SNAP?.hist;
    el.innerHTML = `<div class="empty">歷史資料回補中${h ? `（已完成 ${h.pct}%，要從 ${h.latest} 往回補到 ${h.start}）` : ''}。<br>回補在背景自動進行，補完會自動算出各組條件的回測結果。</div>`;
    return;
  }
  const ms = BT.months.filter((m) => (BT.data[m] || []).some((a) => a[1] != null));
  const pr = BT.presetResults || [];
  const dr = DEFAULT_RISK;
  el.innerHTML = `<div class="note">每月底從當時 20 日均成交值前 ${BT.universe} 名的上市櫃普通股（當時的名單，不是今天的）依條件選股、等權持有一個月，期間 ${ms[0]} 到 ${ms[ms.length - 1]}。過去有效不代表以後有效。</div>
  <div class="card scroll"><h3>常用條件比較</h3><div class="muted small">同期 0050 年化 ${pc(pr[0]?.bench)}</div><table><thead><tr><th>條件</th><th>年化</th><th>最大<br>回落</th><th>贏 0050<br>月份</th><th>前半段<br>超額</th><th>後半段<br>超額</th></tr></thead><tbody>
  ${pr.map((r) => { const p = PRESETS.find((x) => x.id === r.id); const both = r.h1 > 0 && r.h2 > 0;
    return r.noData ? `<tr data-p="${r.id}"><td>${p?.name || r.id}</td><td colspan="5" class="muted">歷史資料不足（${r.months - r.empty} / ${r.months} 個月選得到股票）</td></tr>`
      : `<tr data-p="${r.id}"><td>${both ? '★ ' : ''}${p?.name || r.id}</td><td class="${cls(r.cagr)}">${pc(r.cagr)}</td><td>${pc(r.mdd)}</td><td>${fmt(r.win * 100, 0)}%</td><td class="${cls(r.h1)}">${pc(r.h1)}</td><td class="${cls(r.h2)}">${pc(r.h2)}</td></tr>`; }).join('')}
  </tbody></table><p class="muted small">「前半段 / 後半段超額」是把期間切兩半，各自比 0050 年化多賺多少。★ = 兩段都贏，條件比較可能真的有用；只有一段贏，可能只是運氣。點一列可以載入那組條件。</p>
  <p class="muted small">所有組合都預設套用風險排除：融資使用率 > ${dr.maxMargin}%、20 日均成交值 < ${dr.minVal20} 百萬元剔除（董監質押只有最新資料，回測時沒有歷史可用）。集保大戶資料只能免費取得最新一週，${SNAP?.tdccFirst ? `從 ${SNAP.tdccFirst} 起` : ''}每週累積，要累積夠才會有回測結果。</p></div>
  <div class="card"><h3>自訂回測</h3>${filterControls(BC.filters, BC.risk, 'b_')}
  <div class="grid2" style="margin-top:6px"><label>排序<span>${rankSelect('b_rank', BC.rank)}</span></label><label>每月持有幾檔<input type="number" id="b_topN" value="${BC.topN}"></label>
  <label>單邊交易成本 %<input type="number" step="0.05" id="b_cost" value="${BC.cost}"></label></div>
  <div class="row" style="margin-top:8px"><button class="primary" id="b_go">跑回測</button></div></div>
  <div id="b_out"></div>`;
  el.querySelectorAll('tr[data-p]').forEach((tr) => (tr.onclick = () => { const p = PRESETS.find((x) => x.id === tr.dataset.p); BC = { ...BC, filters: { ...p.filters }, risk: presetRisk(p), rank: p.rank, topN: p.topN }; renderBT(); runBT(); }));
  $('#b_go').onclick = () => { BC = { ...readFilters('b_'), rank: $('#b_rank').value, topN: Number($('#b_topN').value) || 10, cost: Number($('#b_cost').value) || 0 }; runBT(); };
}
function runBT() {
  const r = runBacktest(BT, { filters: BC.filters, risk: BC.risk, rank: BC.rank, topN: BC.topN, cost: BC.cost / 100 });
  const now = pickNow(BC.filters, BC.risk, BC.rank).slice(0, BC.topN);
  const n = r.months.length;
  $('#b_out').innerHTML = `<div class="card">${r.emptyMonths >= n ? '<p class="muted">這組條件在回測期間每個月都沒有股票符合（可能是需要的資料還沒有歷史）。</p>' : `${r.emptyMonths > n / 2 ? `<p class="sig warn">只有 ${n - r.emptyMonths} / ${n} 個月選得到股票，其他月份當作空手，結果參考價值低。</p>` : ''}<div class="grid2">
    <div><div class="muted small">年化報酬</div><b class="${cls(r.cagr)}">${pc(r.cagr)}</b></div><div><div class="muted small">0050 年化</div><b>${pc(r.bench.cagr)}</b></div>
    <div><div class="muted small">最大回落</div><b>${pc(r.mdd)}</b></div><div><div class="muted small">贏 0050 的月份</div><b>${fmt(r.winRate * 100, 0)}%</b></div>
    <div><div class="muted small">前半段（${r.halves.first.from}～）</div><b class="${cls(r.halves.first.cagr - r.halves.first.bench)}">超額 ${pc(r.halves.first.cagr - r.halves.first.bench)}</b></div>
    <div><div class="muted small">後半段（${r.halves.second.from}～）</div><b class="${cls(r.halves.second.cagr - r.halves.second.bench)}">超額 ${pc(r.halves.second.cagr - r.halves.second.bench)}</b></div>
    </div>${r.emptyMonths ? `<p class="muted small">有 ${r.emptyMonths} 個月沒有股票符合，那幾個月當作空手。</p>` : ''}
    ${chart(r.curve, r.bench.curve, r.months)}<div class="muted small">藍線：這組條件　灰線：0050</div>`}</div>
    <div class="card"><h3>這組條件用最新資料（${SNAP?.date || '—'}）選出</h3>${now.length ? now.map(({ r: x }) => `<span class="chip" data-c="${x.c}">${x.c} ${esc(x.n)}</span>`).join('') : '<div class="muted">沒有符合的股票</div>'}
    <p class="muted small">從全部上市櫃股票選，和「選股」頁一樣。不是推薦買進。</p></div>`;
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
  const dr = DEFAULT_RISK;
  $('#tab-about').innerHTML = `<div class="card"><h3>分數怎麼算</h3>
  <p>每檔股票依五個面向各打 0–100 分，再加權成總分（缺資料的面向不算，權重由其他面向分攤）：</p>
  <ul>
  <li><b>基本面 30%</b>：最新月營收年增率、近三個月年增、今年累計年增、最新一季營業利益率。</li>
  <li><b>評價 20%</b>：本益比和同產業中位數相比、股價淨值比、殖利率。虧損公司本益比分數為 0。</li>
  <li><b>產業 10%</b>：同產業的營收年增中位數、近 20 日漲跌中位數，看產業景氣和題材熱度。</li>
  <li><b>籌碼 20%</b>：外資、投信近 20 日買賣超占成交量的比例，加上投信近 5 日動向。</li>
  <li><b>趨勢 20%</b>：股價和月線、季線的距離，20 日和 60 日漲跌。離季線超過 35% 會扣分（追高風險）。</li>
  </ul>
  <p>上方的「大盤溫度」用 0050 和季線的距離、全市場站上季線的比例，粗略看整體市場的風險。</p>
  <p>持股健檢也可以加 0050，但 ETF 沒有營收和財報，不打分數，只看股價趨勢和法人買賣。其他 ETF 目前沒有資料。</p></div>
  <div class="card"><h3>篩選條件</h3><ul>
  <li><b>獲利品質</b>：最新一季的單季毛利率、營業利益率是否比去年同季高；ROE = 近四季歸屬母公司淨利 ÷ 平均歸屬母公司權益；「營收成長但獲利下滑」= 單季營收比去年同季高，營業利益（金融業用淨利）卻比較低。</li>
  <li><b>營收創新高</b>：最新月營收是近 12 個月最高；或月營收連續 N 個月比去年同月高。</li>
  <li><b>股價位置</b>：用還原除權息後的股價，收盤在 52 週（250 個交易日）最高點的 5% 以內；或從最高點回檔 10～20%，但還在 240 日均線（年線）之上。</li>
  <li><b>大股東動向</b>：集保股權分散表裡持有 1,000 張以上的大戶，持股比例連續 N 週增加。</li>
  <li><b>風險排除</b>（預設開啟）：融資使用率 > ${dr.maxMargin}%、董監持股質押比例 > ${dr.maxPledge}%、20 日平均成交值 < ${dr.minVal20} 百萬元的股票剔除。門檻可以改，也可以關掉。</li>
  <li>某檔股票缺某項資料（例如剛上市還沒有 52 週股價）時，只有勾了需要那項資料的條件才會被排除；風險排除缺資料時不剔除。</li></ul></div>
  <div class="card"><h3>資料來源和更新</h3><ul>
  <li>每日行情、三大法人、本益比、融資融券、除權息和減資參考價：臺灣證券交易所（上市）、證券櫃檯買賣中心（上櫃）的每日全部股票資料。</li>
  <li>月營收、季報（綜合損益表、資產負債表）：公開資訊觀測站彙總表。</li>
  <li>千張大戶：臺灣集中保管結算所股權分散表（每週）。董監持股質押：證交所、櫃買中心開放資料（每月）。</li>
  <li>重大訊息：公開資訊觀測站每日重大訊息（上市、上櫃），保留最近 30 天。「持股健檢」和「選股」名單上，最近 N 天（預設 7 天，可以改）有公告的股票會標「重訊」，細節裡列出公告日期和標題。<b>只做提醒，不算進分數，也不放進回測。</b></li>
  <li>每個交易日晚上自動更新，只補當天的資料；已經抓過的日期不會重抓。全部是免費公開資料。</li></ul></div>
  <div class="card"><h3>回測要注意</h3><ul>
  <li>回測範圍是每個月底「當時」20 日均成交值前 500 名的上市櫃普通股，包含後來下市的公司，避免只挑今天還活著的大公司（倖存者偏差）。</li>
  <li>只用當時已經公布的資料：月營收用上個月的（每月 10 日前公布）；季報照法定期限才算公布（第一季 5/16、第二季 8/15（金融業 9/1）、第三季 11/15、年報隔年 4/1）；本益比、融資、法人都用月底當天以前的。</li>
  <li>報酬用交易所公告的參考價還原除權息、減資、變更面額、分割。有現金增資的除權當作不參加認購（保守，少算認購權的價值）。</li>
  <li>董監質押和集保大戶沒有免費的歷史資料：質押在回測裡不套用；大戶條件從開始收集後每週累積，累積夠才會有回測結果。</li>
  <li>條件試越多組，越容易找到「剛好在過去有效」的組合。看前後兩段是否都贏 0050，比只看總報酬可靠。</li>
  <li>交易成本預設單邊 0.3%，沒有算滑價。</li></ul></div>
  <div class="card"><h3>重要</h3><p>這是個人參考工具，只整理公開資料和依規則打分數，<b>不是投資建議</b>，也不連券商、不能下單。資料可能延遲或有錯，請以官方公告為準。</p></div>`;
}

init();
