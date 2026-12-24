/* 成品油抽盘工作台 */
const $ = id => document.getElementById(id);
const r2 = x => Math.round((x + 1e-9) * 100) / 100;
const fmt = x => (x == null || isNaN(x)) ? '' : Number(x).toLocaleString('zh-CN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const fmtP = x => (x == null || isNaN(x)) ? '—' : fmt(x);   // 期末待定显示破折号（不冒充 0）
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const OIL_ORDER = ['0#', '92#', '95#'];
// 分区显示名：把"东（北）/西（南）"统一合并成带斜杠的"东/北""西/南"。
// 南沙这类南北向站写成"东区/西区"不合适，用斜杠同时保留两个方位叫法。
function zoneLabel(side) {
  const s = String(side || '');
  if (s.includes('西') || s.includes('南')) return '西/南';
  if (s.includes('东') || s.includes('北')) return '东/北';
  return s;
}
let PUMP_IN = false;   // 是否已导入流水（期末泵码已定）；读取阶段 false，期末数据一律留空
let AUDIT_TIME = '';   // 全局统一盘点时刻（normTime 格式，精确到秒）；默认=流水末笔时间，人工改过则为修正值
let FLOW_LAST_TIME = ''; // 导入流水的末笔交易时间（原始基准，不随改时刻重取而变，用于识别"人工修正"）
// 按站缓存本次作业的填写状态：换站时保存旧站、回来时恢复，避免"对面站数据消失"。
// 只缓存用户填的期末库存 L 与入库核对剔除状态；流水泵码/照片等派生数据不缓存。
let STATION_DRAFT = {};   // 站名 -> {LVALUES:{...}, IN_EXCLUDES:[...], AUDIT_TIME:''}
let CUR_STATION = '';     // 当前已加载站名（用于换站时归档旧站草稿）
// 液位仪读数 L 持久化（localStorage，按 站+会计月+快照日）：刷新/重开浏览器后仍在，
// 不再"一刷新液位仪读数全清零"；快照日一变自动换键（与期初拆分调整同一失效口径）。
function lStoreKey(station) {
  const acct = (STATIC && STATIC.acct_month) || '';
  const day = (DATA && DATA.meta && DATA.meta.snapshot_day != null) ? DATA.meta.snapshot_day : '';
  return `pandian_l_v1:${station}:${acct}:${day}`;
}
function saveLStore() {
  if (window.__snapMode) return;          // 快照模式只读，不写正常作业缓存
  if (!CUR_STATION || !DATA) return;
  try {
    const k = lStoreKey(CUR_STATION);
    if (Object.keys(LVALUES).length) localStorage.setItem(k, JSON.stringify(LVALUES));
    else localStorage.removeItem(k);
    // 清掉本站历史日期的残留键，避免 localStorage 越积越多
    const pre = `pandian_l_v1:${CUR_STATION}:`;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const kk = localStorage.key(i);
      if (kk && kk.startsWith(pre) && kk !== k) localStorage.removeItem(kk);
    }
  } catch (e) {}
}
function loadLStore(station) {
  if (window.__snapMode) return null;
  try { return JSON.parse(localStorage.getItem(lStoreKey(station)) || 'null'); } catch (e) { return null; }
}
function saveDraft() {
  if (!CUR_STATION || !DATA) return;
  STATION_DRAFT[CUR_STATION] = {
    L: JSON.parse(JSON.stringify(LVALUES)),
    EX: Array.from(IN_EXCLUDES),
    AT: AUDIT_TIME
  };
  saveLStore();
}
function loadDraft(station) {
  const d = STATION_DRAFT[station];
  const ls = loadLStore(station);
  // 本机持久化的读数优先（刷新后还在）；无持久化再看本次会话的站内草稿
  LVALUES = ls ? ls : (d ? JSON.parse(JSON.stringify(d.L || {})) : {});
  IN_EXCLUDES = new Set(d && d.EX ? d.EX : []);
  AUDIT_TIME = (d && d.AT) ? d.AT : '';   // 换站恢复本站记忆时刻；无记忆则清空，默认由新站流水末笔回填
}
let RAW_FLOW = null;   // 缓存原始流水 {kind:'xlsx',wb} / {kind:'json',j}，供改时刻后自动重取
let API = '';                      // 可选实时 API（腾讯云/本机）；空=纯 GitHub 数据包模式
let STATIC = null;                 // GitHub 数据包 {generated_at, stations:{站名:{meta,sides}}}
let DATA = null, STATIONS = [], EXPANDED = new Set();
let JUST_OPENED = null;               // 刚展开的节点 → 其子行播放入场动画
const DATA_URL = 'data/pandian_data.json?v=20261224w';   // 同仓库相对路径（本地与 Pages 均可用）

/* ---------- 初始化 ---------- */
async function ping() {
  const dot = $('apiDot'), st = $('apiState');
  // 1) 优先检测可选 API
  if (API) {
    dot.className = 'dot'; st.textContent = '检测 API…';
    try {
      const r = await fetch(API + '/api/stations', {signal: AbortSignal.timeout(4000)});
      const j = await r.json();
      if (j.stations) {
        dot.className = 'dot on'; st.textContent = `实时 API · ${j.stations.length} 站`;
        STATIONS = j.stations.map(s => s.name);
        fillStationSel();
        return 'api';
      }
    } catch (e) { /* 落入静态包 */ }
  }
  // 2) GitHub 数据包模式
  dot.className = 'dot'; st.textContent = '正在读取数据…';
  try {
    const r = await fetch(DATA_URL, {signal: AbortSignal.timeout(8000)});
    if (!r.ok) throw new Error('HTTP ' + r.status);
    STATIC = await r.json();
    const names = Object.keys(STATIC.stations || {});
    if (!names.length) throw new Error('数据包为空');
    STATIONS = names;
    fillStationSel();
    dot.className = 'dot on';
    st.textContent = `${names.length} 站 · ${STATIC.generated_at || ''} 抓取`;
    return 'static';
  } catch (e) {
    dot.className = 'dot off'; st.textContent = '数据未加载（数据包缺失）';
    return null;
  }
}
function fillStationSel() {
  const sel = $('station');
  sel.innerHTML = STATIONS.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  if (STATIONS.length) sel.value = STATIONS[0];
}
$('apiBase').addEventListener('change', e => { API = e.target.value.replace(/\/$/, '').trim(); ping(); });

/* 从日期算会计日号：26→26 … 31→31，1→1 … 25→25（仅可选 API 用） */
function acctDay(dateStr) { return new Date(dateStr + 'T00:00:00').getDate(); }

/* ---------- 读取抽盘数据 ---------- */
function showSteps() {
  // 读到数据后依次展开 02/03/04 三张大卡片
  ['cardStep2','cardStep3','cardStep4'].forEach(id => { const el = $(id); if (el) el.style.display = ''; });
}
function showDataNote(m) {
  // 期初/进货数据来源：金山在线日报截至日号 N 的逐日累计（抽盘随时抽取，不预设"请求日号"）。
  const acct = STATIC && STATIC.acct_month ? STATIC.acct_month : '';
  const topAcct = $('topAcctMonth'); if (topAcct) topAcct.textContent = acct || '—';
  const day = m.snapshot_day != null ? m.snapshot_day : (STATIC && STATIC.snapshot_day);
  const base = (acct && day != null) ? `${acct} 会计月 · 截至 ${day} 日` : '';
  const gen = STATIC && STATIC.generated_at ? `　数据抓取于 ${STATIC.generated_at}` : '';
  // 盘点时刻：默认取流水末笔；若与页面所选不一致，说明操作者做了人工修正（中性提示，不报错）
  const effM = AUDIT_TIME || ((PUMP_IN && FLOW_TIME && FLOW_TIME !== '上传时刻' && FLOW_TIME !== '预处理时刻') ? FLOW_TIME : '');
  const corrected = effM && FLOW_LAST_TIME && effM !== FLOW_LAST_TIME;
  const moment = effM
    ? `　·　盘点时刻 <b style="color:#3ECF8E">${esc(effM)}</b>（${corrected
        ? `人工修正 · 流水末笔 ${esc(FLOW_LAST_TIME)}`
        : (FLOW_LAST_TIME ? '取自流水末笔' : '页面设定')}）`
    : `　·　盘点时刻 <b style="color:#8892A6">导入流水后自动取末笔时间</b>`;
  $('dataNoteText').innerHTML = `会计月 <b style="color:#FFA11B">${esc(acct || '—')}</b>　·　期初基准 <b style="color:#FFA11B">${esc(base)}</b>${gen}${moment}`;
}
async function fetchData() {
  const station = $('station').value;
  const msg = $('fetchMsg');
  if (!station) { msg.className = 'fetch-msg err'; msg.textContent = '请先选择油站'; return; }
  msg.className = 'fetch-msg'; msg.textContent = '正在读取…';

  // 模式一：实时 API（可选；默认日号取数据包快照日）
  if (API) {
    const snapDay = (STATIC && STATIC.snapshot_day) || 9;
    try {
      const r = await fetch(API + '/api/fetch', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({station, day: snapDay, hh: 12, mm: 0})
      });
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      if (!j.ok || !j.data) throw new Error(j.detail || '返回数据为空');
      saveDraft();   // 归档旧站草稿，换站不丢已填数据
      DATA = j.data;
      DATA.meta.snapshot = DATA.meta.snapshot || `${snapDay} 日 12:00`;
      DATA.meta.station_name = station;
      msg.className = 'fetch-msg ok';
      msg.textContent = `✅ 已读取 ${station}（实时 API）`;
      afterLoad();
      return;
    } catch (e) {
      msg.className = 'fetch-msg err';
      msg.textContent = '⚠ API 读取失败：' + (e.message || '') + '，已回退到数据包';
    }
  }

  // 模式二：GitHub 数据包（主通道，默认）
  if (!STATIC) { try { const r = await fetch(DATA_URL); STATIC = await r.json(); } catch (e) {} }
  const snap = STATIC && STATIC.stations && STATIC.stations[station];
  if (!snap) {
    msg.className = 'fetch-msg err';
    msg.textContent = `❌ 数据包中没有「${station}」，请等下一次抓取推送后重试。`;
    return;
  }
  saveDraft();   // 归档旧站草稿，换站不丢已填数据
  DATA = JSON.parse(JSON.stringify(snap));
  DATA.meta.station_name = station;
  msg.className = 'fetch-msg ok';
  msg.textContent = `✅ 已读取 ${station} · ${DATA.meta.data_note || '数据正常'}`;
  afterLoad();
}
function afterLoad() {
  EXPANDED.clear();
  CUR_STATION = (DATA.meta.station_name || DATA.meta.station || '');
  // 用户手填的期末库存 L 与入库核对剔除状态按站恢复——换站不再清空（"对面站数据消失"修复）。
  // 若该站此前没填过，loadDraft 会给出干净的 {} / 空 Set。
  loadDraft(CUR_STATION);
  // 派生数据仍清空：泵码/流水/照片对应具体站与时刻，换站后必须重新导入，不能沿用。
  PUMP_IN = false;
  FLOW_PUMPS = {}; FLOW_TIME = ''; FLOW_SALE_SUMS = {}; FLOW_CUT_TIME = '';
  FLOW_EXCL = {n:0, vol:0, byNote:{}}; FLOW_SVC_INC = {n:0, vol:0};
  FLOW_FILE_NAMES = [];
  FLOW_LAST_TIME = '';   // 换站后流水末笔基准清空，等新站流水导入重新确定
  RAW_FLOW = null;
  PHOTOS = []; RECOG = [];
  PHOTO_SIDE = '东（北）';
  const sp = $('sidePicker');
  if (sp) {
    sp.querySelectorAll('.sp-btn').forEach(b => b.classList.toggle('active', b.dataset.side === PHOTO_SIDE));
  }
  // 抹掉数据包自带的期末泵码快照——读取阶段期末一律为空，只能由导入流水产生；
  // 但保留为 __snapI（日报期末泵码），仅在流水末笔泵码明显无效（如泵码列缺失回填销量）时回退兜底
  for (const side of Object.keys(DATA.sides)) {
    for (const t of tanksOf(side)) { t.__side = side; for (const g of (t.guns || [])) {
      g.__snapI = (g.I != null && isFinite(Number(g.I))) ? Number(g.I) : null;
      g.I = null;
    } }
  }
  const fr = $('flowResult'); if (fr) fr.style.display = 'none';
  const rr = $('recogResult'); if (rr) rr.style.display = 'none';
  const pg = $('photoGrid'); if (pg) pg.innerHTML = '';
  const fl = $('flowList'); if (fl) fl.innerHTML = '';
  restoreDAdj();   // 记录自动拆分期初 + 恢复本站当日的手工拆分调整（localStorage）
  showSteps();
  showDataNote(DATA.meta || {});
  renderDash();
  window.__sheetScroll = false; genSheet(); window.__sheetScroll = true;
  loadUploads();
  $('cardStep2').scrollIntoView({behavior:'smooth', block:'start'});
}
$('btnFetch').addEventListener('click', fetchData);

/* ---------- 汇总 ---------- */
function tanksOf(side) { return Array.isArray(DATA.sides[side]) ? DATA.sides[side] : []; }
// 期末未取（未导入流水 / 该枪周期不符）时返回 null，显示"—"，绝不拿快照 I 或 0 冒充期末
function gunJ(g) {
  if (!(PUMP_IN && g.I != null)) return null;
  // 换主板/换品号枪：旧表段走字 g.Jprev（数据包给）+ 新表段 (I−H)；普通枪 Jprev 缺省 0
  // g.__jOld 仅在导入流水末笔仍是旧表读数时（换板当日新表未起字）临时替代 Jprev
  const jp = (g.__jOld != null) ? g.__jOld : (Number(g.Jprev) || 0);
  return r2(jp + g.I - (g.H || 0));
}
// 入库核对剔除状态（总览/卡片/抽盘表/打印统一口径）：被手动剔除当天进货时 Eadj=E−cut
function cutState(side, t, j, gg) {
  const key = side + '|' + t.tank;
  const E = r2(t.E || 0), E_today = r2(t.E_today || 0);
  let Eadj = E, cut = 0, manualCut = false;
  if (IN_EXCLUDES.has(key) && E_today > 0) {
    // 进货不能为负：最多把当月进货剔到 0
    cut = Math.min(E_today, Math.max(0, E));
    Eadj = r2(Math.max(0, E - cut));
    // 账面结存不能为负：若剔除后账面<0，少剔 |kMan| 使账面刚好为 0
    const kMan = PUMP_IN ? r2((t.D || 0) + Eadj + (t.F || 0) + gg - j) : null;
    if (kMan != null && kMan < 0) {
      cut = r2(Math.max(0, cut + kMan));
      Eadj = r2(Math.max(0, E - cut));
    }
    manualCut = true;
  }
  return {E, E_today, Eadj, cut, manualCut};
}
// 账面结存（罐级）——与 tankCalc 同口径（含入库核对剔除），供总览 KPI/卡片/分区合计使用
function tankK(t, side) {
  if (!PUMP_IN) return null;
  side = side || t.__side || '';
  let j = 0, gg = 0;
  (t.guns || []).forEach(g => { j += gunJ(g) || 0; gg += (g.G || 0); });
  const cs = cutState(side, t, j, gg);
  let K = r2((t.D || 0) + cs.Eadj + (t.F || 0) + gg - j);
  if (cs.manualCut && K < 0) K = 0;
  return K;
}

/* ---------- 四数口径结算（用户 2026-12-23 拍板：M 永远 = L − K，无自动修正） ----------
   J = I − H（期末泵码 − 期初泵码，倒挂按百万位补齐）
   K = D + E + F + 回罐G − ΣJ（账面结存）
   M = L − K（盘盈亏）
   系统不自动改数、不以日报损溢 SY 替代 M。若当天进货晚于抽盘时刻，
   由操作员通过「入库核对」按钮逐笔手动剔除当天进货：Eadj = E − 当天进货，
   K / M 仍按上面两式重算。 */
// 【入库核对 · 多轮剔除】记录被操作者手动剔除"当天入库"的罐 key。
// 每点一次"剔除一笔入库"剔除一个当天有进货的罐；只有一笔则一次剔完；可反复点。
let IN_EXCLUDES = new Set();
function tankCalc(side, t) {
  const key = side + '|' + t.tank;
  let j = 0, gg = 0;
  (t.guns || []).forEach(g => { j += gunJ(g) || 0; gg += (g.G || 0); });
  const cs = cutState(side, t, j, gg);
  let K = PUMP_IN ? r2((t.D || 0) + cs.Eadj + (t.F || 0) + gg - j) : null;
  const manualCut = cs.manualCut, cut = cs.cut;
  if (manualCut && K != null && K < 0) K = 0;   // 极端兜底：剔除后账面不为负
  const reason = manualCut ? `入库核对：已手动剔除本罐当天入库 ${fmt(cut)} L（从进列扣除，账面与损益同步重算；账面不为负）` : '';
  const L = LVALUES[key] != null ? LVALUES[key] : null;
  return {K, M: (L != null && K != null) ? r2(L - K) : null,
          Eadj: cs.Eadj, E_today: cs.E_today, cut, manualCut, reason};
}
/* ---------- 入库核对：多轮逐笔剔除当天入库（全站通用） ----------
   默认信任系统拉取的当天入库（进列不动）；不确定时点"剔除一笔"，
   每点一次剔除一个"当天有进货"的罐；只有一笔则一次剔完；可反复点多轮。
   剔除后进列=月累计进货−当天进货，账面/损益用四数口径同步重算。 */
function inboundCands() {
  if (!DATA) return [];
  const out = [];
  for (const side of Object.keys(DATA.sides)) for (const t of tanksOf(side)) {
    const v = r2(t.E_today || 0);
    if (v > 0) out.push({key: `${side}|${t.tank}`, side, t, label: `${zoneLabel(side)} ${t.tank}（${t.oil}）`, v});
  }
  return out;   // 保持抽盘表顺序（西/南→东/北，按表内罐序）
}
function renderInboundBar() {
  const bar = $('inboundBar'); if (!bar) return;
  const all = inboundCands();
  if (!all.length) { bar.style.display = 'none'; return; }
  bar.style.display = 'flex';
  const left = all.filter(x => !IN_EXCLUDES.has(x.key));
  const cutN = all.length - left.length;
  let h = `<div class="ib-title">🧾 入库核对 <span class="ib-sub">逐笔剔除盘后入库 · 可多轮</span></div>`;
  h += `<div class="ib-stat">当天有进货 <b>${all.length}</b> 罐 · 已剔除 <b>${cutN}</b> 罐 · 待核 <b>${left.length}</b> 罐</div>`;
  h += `<div class="ib-btns">`;
  h += `<button type="button" class="btn btn-sm" id="btnCutOne"${left.length ? '' : ' disabled'}>⊖ 剔除一笔入库</button>`;
  h += `<button type="button" class="btn btn-sm btn-ghost" id="btnCutAll"${left.length ? '' : ' disabled'}>⊖⊖ 全部剔除</button>`;
  h += `<button type="button" class="btn btn-sm btn-ghost" id="btnCutReset"${cutN ? '' : ' disabled'}>↺ 恢复</button>`;
  h += `</div>`;
  if (left.length) h += `<div class="ib-next">下一笔：<b>${esc(left[0].label)}</b> ${fmt(left[0].v)} L</div>`;
  bar.innerHTML = h;
  const b1 = $('btnCutOne'), b2 = $('btnCutAll'), b3 = $('btnCutReset');
  if (b1) b1.onclick = () => { const c = inboundCands().filter(x => !IN_EXCLUDES.has(x.key)); if (c.length) { IN_EXCLUDES.add(c[0].key); refreshAfterCut(); } };
  if (b2) b2.onclick = () => { inboundCands().forEach(x => IN_EXCLUDES.add(x.key)); refreshAfterCut(); };
  if (b3) b3.onclick = () => { IN_EXCLUDES.clear(); refreshAfterCut(); };
}
function refreshAfterCut() {
  renderDash();        // 总览 KPI/卡片与抽盘表同口径（含剔除），避免"屏幕合计 vs 打印"不一致
  genSheet();          // 重算进列/账面/盈亏并重绘抽盘表
  renderInboundBar();  // 刷新工具条计数（genSheet 不重建工具条）
}
/* ---------- 期初拆分调整（仅多罐组：同类油品罐之间挪量，合计锁定不变） ----------
   适用对象：数据包按「日报期初 × V20温度修正权重」做了拆分的多罐组（如 0# 每侧 2~3 罐）。
   操作：在弹层里直接改各罐"目标期初"，或"补差"一键配平；合计必须等于锁定值才能应用。
   结果：直接改 DATA 里各罐 D，账面 K / 盈亏 M / 总览卡 / 打印件同步重算；期初格打 ✎调整 标记。
   持久化：localStorage 按 站+会计月+快照日 存，刷新/换站回来仍在；快照日一变自动失效。 */
function dAdjStoreKey() {
  const acct = (STATIC && STATIC.acct_month) || '';
  const day = (DATA && DATA.meta && DATA.meta.snapshot_day != null) ? DATA.meta.snapshot_day : '';
  const st = (DATA && DATA.meta && (DATA.meta.station_name || DATA.meta.station)) || '';
  return `pandian_dadj_v1:${st}:${acct}:${day}`;
}
function splitGroups() {
  if (!DATA) return [];
  const out = [];
  for (const side of Object.keys(DATA.sides)) {
    const groups = {};
    tanksOf(side).forEach(t => (groups[t.oil] = groups[t.oil] || []).push(t));
    const oils = OIL_ORDER.slice();
    Object.keys(groups).forEach(o => { if (oils.indexOf(o) < 0) oils.push(o); });
    oils.forEach(oil => {
      const ts = groups[oil];
      if (ts && ts.length > 1) {
        out.push({side, oil, zi: zoneLabel(side), tanks: ts,
                  total: r2(ts.reduce((a, t) => a + (t.__Dauto != null ? t.__Dauto : (t.D || 0)), 0))});
      }
    });
  }
  return out;
}
function restoreDAdj() {
  if (!DATA) return;
  for (const side of Object.keys(DATA.sides)) for (const t of tanksOf(side)) {
    t.__Dauto = r2(Number(t.D) || 0);
    t.__dMan = false;
  }
  let raw = null;
  try { raw = localStorage.getItem(dAdjStoreKey()); } catch (e) {}
  if (!raw) return;
  try {
    const saved = JSON.parse(raw) || {};
    for (const g of splitGroups()) {
      const keys = g.tanks.map(t => `${g.side}|${t.tank}`);
      if (!keys.some(k => saved[k] != null)) continue;
      const vals = keys.map(k => Number(saved[k]));
      const ok = vals.every(v => isFinite(v) && v >= 0) && Math.abs(r2(vals.reduce((a, v) => a + v, 0)) - g.total) <= 0.01;
      if (!ok) { keys.forEach(k => delete saved[k]); continue; }
      g.tanks.forEach((t, i) => { t.D = r2(vals[i]); t.__dMan = Math.abs(t.D - t.__Dauto) > 0.004; });
    }
  } catch (e) {}
}
function saveDAdj() {
  if (!DATA) return;
  try {
    const st = {};
    for (const g of splitGroups()) {
      if (!g.tanks.some(t => t.__dMan)) continue;   // 整组存：未改的那几罐也存，刷新后才能按组校验恢复
      g.tanks.forEach(t => { st[`${g.side}|${t.tank}`] = r2(t.D); });
    }
    if (Object.keys(st).length) localStorage.setItem(dAdjStoreKey(), JSON.stringify(st));
    else localStorage.removeItem(dAdjStoreKey());
  } catch (e) {}
}
function renderDSplitBar() {
  const bar = $('dsplitBar'); if (!bar) return;
  if (!DATA) { bar.style.display = 'none'; return; }
  const gs = splitGroups();
  if (!gs.length) { bar.style.display = 'none'; return; }
  bar.style.display = 'flex';
  const adjN = gs.filter(g => g.tanks.some(t => t.__dMan)).length;
  let h = `<div class="ib-title">⇄ 期初拆分调整 <span class="ib-sub">仅多罐组 · 罐间挪量、合计锁定不变 · 结果计入抽盘表与打印件</span></div><div class="ib-btns">`;
  gs.forEach((g, i) => {
    const adj = g.tanks.some(t => t.__dMan);
    h += `<button type="button" class="btn btn-sm${adj ? '' : ' btn-ghost'}" data-g="${i}">${adj ? '✎ ' : ''}${esc(g.zi)} ${esc(g.oil)}（${g.tanks.length}罐）</button>`;
  });
  h += `</div><div class="ib-next">已手动调整 <b>${adjN}</b> 组 / 共 ${gs.length} 组</div>`;
  bar.innerHTML = h;
  bar.querySelectorAll('button[data-g]').forEach(b => { b.onclick = () => openDSplit(+b.dataset.g); });
}
function openDSplit(gi) {
  const g = splitGroups()[gi]; if (!g) return;
  const dlg = $('dsplitModal'); if (!dlg) return;
  dlg.dataset.g = gi;
  $('dsplitTitle').textContent = `期初拆分调整 · ${g.zi} ${g.oil}（${g.tanks.length} 罐）`;
  let rows = '';
  g.tanks.forEach((t, i) => {
    const auto = t.__Dauto != null ? t.__Dauto : (t.D || 0);
    const cur = r2(t.D != null ? t.D : auto);
    rows += `<tr data-i="${i}"><td class="dm-tank">${esc(t.tank)}</td><td class="dm-auto">${fmt(auto)}</td><td class="dm-delta" id="dmD-${i}">${(cur - auto >= 0.005 ? '+' : '') + fmt(cur - auto)}</td><td><input class="dm-in" type="number" step="0.01" min="0" inputmode="decimal" value="${cur.toFixed(2)}" data-i="${i}"></td></tr>`;
  });
  $('dsplitBody').innerHTML = `<table class="dm-table"><thead><tr><th>罐号</th><th>系统自动拆分</th><th>手工调拨</th><th>目标期初（L，可直接改）</th></tr></thead><tbody>${rows}</tbody></table>
    <div class="dm-foot"><div class="dm-sum">合计 <b id="dmSum">—</b> L / 锁定 <b>${fmt(g.total)}</b> L　·　<span id="dmGap" class="dm-gap">—</span></div>
    <div class="dm-fix"><label>差额一键补到</label><select id="dmTo">${g.tanks.map((t, i) => `<option value="${i}">${esc(t.tank)}</option>`).join('')}</select><button type="button" class="btn btn-sm btn-ghost" id="dmFix">↳ 补差</button></div></div>
    <div class="dm-hint">只允许同类油品罐之间挪量：合计恒等于锁定的 ${fmt(g.total)} L，且各罐不得为负。改完点「应用到抽盘表」，期初、账面结存、盈亏与打印件同步刷新（期初格带 ✎调整 标记）。系统自动拆分 = 日报期初按 V20 罐表 11-25 液位仪读数经交班温度 β 修正后的权重摊分。</div>`;
  dlg.style.display = 'flex';
  dlg.classList.add('show');
  dlg.querySelectorAll('.dm-in').forEach(el => el.addEventListener('input', updateDSplitCalc));
  $('dmFix').onclick = () => {
    const gi2 = +dlg.dataset.g, gg = splitGroups()[gi2];
    const ins = Array.from(dlg.querySelectorAll('.dm-in'));
    const vals = ins.map(el => { const v = parseFloat(el.value); return isFinite(v) ? v : 0; });
    const i = +$('dmTo').value;
    const gap = r2(gg.total - vals.reduce((a, v) => a + v, 0));
    const nv = r2(vals[i] + gap);
    if (nv < 0) { const ge = $('dmGap'); ge.textContent = `差额 ${gap > 0 ? '+' : ''}${fmt(gap)} 不能全补到 ${gg.tanks[i].tank}（会变负）`; ge.className = 'dm-gap bad'; return; }
    ins[i].value = nv.toFixed(2);
    updateDSplitCalc();
  };
  $('btnDApply').onclick = () => applyDSplit(+dlg.dataset.g);
  $('btnDReset').onclick = () => resetDSplit(+dlg.dataset.g);
  $('btnDCancel').onclick = closeDSplit;
  $('btnDClose').onclick = closeDSplit;
  updateDSplitCalc();
}
function dsplitVals() {
  const ins = Array.from(($('dsplitBody') || document).querySelectorAll('.dm-in'));
  return ins.map(el => { const v = parseFloat(String(el.value).replace(/,/g, '')); return isFinite(v) ? v : 0; });
}
function updateDSplitCalc() {
  const dlg = $('dsplitModal'); if (!dlg) return;
  const g = splitGroups()[+dlg.dataset.g]; if (!g) return;
  const vals = dsplitVals();
  const sum = r2(vals.reduce((a, v) => a + v, 0));
  const gap = r2(g.total - sum);
  const neg = Array.from($('dsplitBody').querySelectorAll('.dm-in')).some(el => parseFloat(el.value) < 0);
  const sumEl = $('dmSum'); if (sumEl) sumEl.textContent = fmt(sum);
  const ge = $('dmGap');
  const ok = Math.abs(gap) <= 0.01 && !neg;
  if (ge) {
    ge.textContent = ok ? '✓ 合计与锁定一致' : (neg ? '存在负数，不允许' : `差额 ${gap > 0 ? '+' : ''}${fmt(gap)} L（未平）`);
    ge.className = 'dm-gap ' + (ok ? 'ok' : 'bad');
  }
  g.tanks.forEach((t, i) => {
    const auto = t.__Dauto != null ? t.__Dauto : 0;
    const dv = r2(vals[i] - auto);
    const el = $(`dmD-${i}`);
    if (el) { el.textContent = (dv >= 0.005 ? '+' : '') + fmt(dv); el.className = 'dm-delta ' + (dv > 0.004 ? 'pos' : (dv < -0.004 ? 'neg' : '')); }
  });
  const b = $('btnDApply'); if (b) b.disabled = !ok;
}
function applyDSplit(gi) {
  const g = splitGroups()[gi]; if (!g) return;
  const vals = dsplitVals();
  const sum = r2(vals.reduce((a, v) => a + v, 0));
  if (Math.abs(sum - g.total) > 0.01 || vals.some(v => v < 0)) { updateDSplitCalc(); return; }
  g.tanks.forEach((t, i) => { t.D = r2(vals[i]); t.__dMan = Math.abs(t.D - t.__Dauto) > 0.004; });
  saveDAdj(); closeDSplit(); refreshAfterDAdj();
}
function resetDSplit(gi) {
  const g = splitGroups()[gi]; if (!g) return;
  g.tanks.forEach(t => { t.D = t.__Dauto; t.__dMan = false; });
  saveDAdj(); closeDSplit(); refreshAfterDAdj();
}
function closeDSplit() {
  const dlg = $('dsplitModal'); if (dlg) { dlg.style.display = 'none'; dlg.classList.remove('show'); }
}
function refreshAfterDAdj() {
  renderDash();
  window.__sheetScroll = false; genSheet(); window.__sheetScroll = true;
}
function sumAll() {
  let D = 0, E = 0, F = 0, G = 0, J = 0, K = 0, guns = 0, tanks = 0;
  for (const side of Object.keys(DATA.sides)) {
    for (const t of tanksOf(side)) {
      tanks++;
      D += t.D || 0; E += t.E || 0; F += t.F || 0;
      (t.guns || []).forEach(g => { G += g.G || 0; J += gunJ(g) || 0; guns++; });
      K += tankK(t, side) || 0;
    }
  }
  return {D: r2(D), E: r2(E), F: r2(F), G: r2(G), J: PUMP_IN ? r2(J) : null, K: PUMP_IN ? r2(K) : null, guns, tanks};
}

/* ---------- 仪表盘 ---------- */
function renderDash() {
  const m = DATA.meta, s = sumAll();
  const st = DATA.meta.station_name || m.station || '—';
  $('dashTitle').textContent = `${st} · 期初数据总览`;
  $('dashSub').innerHTML = PUMP_IN
    ? `${s.tanks} 个罐 / ${s.guns} 支枪　·　盘点时刻 ${esc(FLOW_TIME || '流水末笔')}　·　点击 <b style="color:#FFA11B">▸</b> 看每支枪`
    : `会计月至今累计（期初/进货）　·　${s.tanks} 个罐 / ${s.guns} 支枪　·　<b style="color:#8892A6">枪出与账面待导入流水后生成</b>`;
  $('kpis').innerHTML = `
    <div class="kpi"><div class="k">期初库存 (L)</div><div class="v">${fmt(s.D)}</div></div>
    <div class="kpi"><div class="k">本月进货 (L)</div><div class="v">${fmt(s.E)}</div></div>
    <div class="kpi"><div class="k">枪出数 (L)</div><div class="v ${PUMP_IN?'':'pending'}">${fmtP(s.J)}</div></div>
    <div class="kpi"><div class="k">账面结存 (L)</div><div class="v ${PUMP_IN?'':'pending'}">${fmtP(s.K)}</div></div>`;
  renderTree();
}

function renderTree() {
  // 卡片墙：每个区一组，区内每个罐一张卡片，账面结存大字，点卡片展开枪明细
  const sides = Object.keys(DATA.sides);
  let h = '';
  sides.forEach(side => {
    const tanks = tanksOf(side);
    const zi = zoneLabel(side) + '区';
    const sk = r2(tanks.reduce((a,t)=>a+(tankK(t, side)||0),0));
    const ng = tanks.reduce((a,t)=>a+(t.guns||[]).length,0);
    h += `<div class="zone-block"><div class="zone-title"><span>${esc(zi)}</span><span class="zone-sum">${tanks.length} 罐 · ${ng} 枪 · 账面 ${fmtP(PUMP_IN?sk:null)} L</span></div>`;
    h += '<div class="tank-cards">';
    // 按油品顺序，每个罐一张卡
    const groups = {}; tanks.forEach(t => (groups[t.oil] = groups[t.oil] || []).push(t));
    OIL_ORDER.filter(o => groups[o]).forEach(oil => {
      groups[oil].forEach(t => {
        const K = tankK(t, side);
        const tj = r2((t.guns||[]).reduce((a,g)=>a+(gunJ(g)||0),0));
        const key = `${side}|${t.tank}`;
        const open = EXPANDED.has(key);
        const oilCls = (oil || '').replace('#','');
        h += `<div class="tank-card oil-${oilCls}">
          <button class="tc-head" data-k="${key}" aria-expanded="${open}">
            <span class="tc-oil">${esc(oil)}</span>
            <span class="tc-name">${esc(t.tank)}</span>
            <span class="tc-caret ${open?'open':''}">▸</span>
          </button>
          <div class="tc-body">
            <div class="tc-k"><span>账面结存</span><b>${fmtP(K)}</b><i>L</i></div>
            <div class="tc-row"><span>期初</span><b>${fmt(t.D)}</b></div>
            <div class="tc-row"><span>进货</span><b>${fmt(t.E)}</b></div>
            <div class="tc-row"><span>枪出</span><b>${fmtP(PUMP_IN?tj:null)}</b></div>
          </div>`;
        if (open) {
          h += '<div class="tc-guns">';
          (t.guns||[]).forEach(g => {
            const wrapTag = g.__wrapN>0 ? `<span class="gun-wrap" title="表盘原值 ${fmt(g.__rawPump)} + 补齐 ${g.__wrapN} 位（×10⁶L）">↺+${g.__wrapN}位</span>` : '';
            const warnTag = g.__warn ? `<span class="gun-warn" title="枪出与销量合计偏差超阈值，请复核">⚠复核</span>` : '';
            h += `<div class="gun-item${g.__warn?' gun-warn-row':''}"><span class="gun-no">${esc(g.gun_no)}# 枪${wrapTag}${warnTag}</span>
              <span class="gun-j">走字 <b>${fmtP(gunJ(g))}</b> L</span>
              <span class="gun-pm">期初 ${fmt(g.H)} → 期末 ${fmtP(PUMP_IN?g.I:null)}${Number(g.Jprev)>0?`　＋换板前 ${fmt(g.Jprev)}`:''}</span></div>`;
          });
          h += '</div>';
        }
        h += '</div>';
      });
    });
    h += '</div></div>';
  });
  $('cardWall').innerHTML = h;
  document.querySelectorAll('.tc-head').forEach(el => {
    el.onclick = () => {
      const k = el.dataset.k;
      EXPANDED.has(k) ? EXPANDED.delete(k) : EXPANDED.add(k);
      renderTree();
    };
  });
}
function expandAll() {
  EXPANDED.clear();
  for (const side of Object.keys(DATA.sides))
    tanksOf(side).forEach(t => EXPANDED.add(`${side}|${t.tank}`));
  renderTree();
}
function collapseAll() { EXPANDED.clear(); renderTree(); }

/* ---------- 上传（腾讯云接收地址可选，存 localStorage） ---------- */
const UP_URL_KEY = 'pandian_upload_url';
function uploadUrl() { return localStorage.getItem(UP_URL_KEY) || ''; }
async function uploadFile(file, kind) {
  const url = uploadUrl();
  if (!url) {
    // 未配置腾讯云 → 本地暂存（仅本次会话预览），提示补配置
    return {local: true, url: URL.createObjectURL(file)};
  }
  const data64 = await new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result.split(',')[1]); fr.onerror = rej;
    fr.readAsDataURL(file);
  });
  const r = await fetch(url, {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({kind, name: file.name, data64})
  });
  return r.json();
}
/* ---------- 流水处理：按盘点时刻取每枪最后一笔有效泵码 ---------- */
// 流水列：A订单时间(0) F枪号(5) G销量(6) H泵码(7) U结算账户(20) V支付方式(21) AB商户名称(27) AF备注(31)
let FLOW_PUMPS = {};     // "区|枪号" -> 泵码（盘点时刻前最后一笔有效表盘值）
let FLOW_TIME = '';      // 盘点时刻（用户手动设定 或 流水末笔时间）
let FLOW_CUT_TIME = '';  // 界面手动设置的盘点时刻（datetime-local 原值）
let FLOW_SALE_SUMS = {}; // "区|枪号" -> 当前会计月逐笔销量合计（交叉校验用）
let FLOW_EXCL = {n:0, vol:0, byNote:{}}; // 不计入销售的特殊支付（异常订单/异常定单/网络异常/重复订单等）
let FLOW_SVC_INC = {n:0, vol:0};         // 特殊支付中计入销售的自用消耗（服务区发电/发电机/加油）
/* 流水行口径：哪些行计入销售
   - 普通支付（现金/微信/支付宝/POS/会员卡/实体卡/回罐等）一律计入；
   - 特殊支付：异常订单、异常定单、网络异常、重复订单等不算正常销售 → 剔除，不累加销量校验、不作泵码候选；
   - 例外：备注为服务区自用消耗（服务区发电/服务区发电机/服务区加油）的实际加油 → 计入。 */
function flowRowCounted(pay, note) {
  pay = String(pay || '').trim();
  if (pay.indexOf('特殊') < 0) return true;
  return /发电|服务区加油/.test(String(note || ''));
}
// 归一化时刻文本：datetime-local 的 "YYYY-MM-DDTHH:MM[:SS]" -> "YYYY-MM-DD HH:MM:SS"
function normTime(s) {
  let x = String(s||'').replace('T',' ').trim().replace(/\//g,'-');
  if (x.length===16) x += ':00';           // YYYY-MM-DD HH:MM -> 补秒
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(x)) x += ':00';
  return x;
}
// 会计月 YYYY-MM 的日期窗口：上月 26 日 ~ 本月 25 日
function acctWindow(acctMonth) {
  if (!/^\d{4}-\d{2}$/.test(acctMonth||'')) return null;
  const [y,m] = acctMonth.split('-').map(Number);
  let sy=y, sm=m-1; if (sm<1) { sm=12; sy--; }
  const pad = n => String(n).padStart(2,'0');
  return [`${sy}-${pad(sm)}-26`, `${y}-${pad(m)}-25`];
}
function inAcctWindow(t, win) {
  if (!win) return true;
  const d = String(t||'').slice(0,10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && d>=win[0] && d<=win[1];
}
// 站名 -> 页面站名的模糊匹配 + 东西/南北区判定（签名不变；U 列为空时由调用方回退商户名称 AB）
function matchFlowStation(account, curStation) {
  if (!account) return null;
  const a = account.replace(/\s/g,'');
  // 页面站名可能是 "南沙" "天汉水城"，流水里是 "南沙停车区加油站北站（高速）" "天汉水城西加油站"
  if (!a.includes(curStation)) return null;
  let side = null;
  if (/北站|\)北|（北|\(北|加油站北|北加油站|北服务区/.test(a)) side = '东（北）';
  else if (/南站|\)南|（南|\(南|加油站南|南加油站|南服务区/.test(a)) side = '西（南）';
  else if (/东站|\)东|（东|\(东|加油站东|东加油站|东服务区/.test(a)) side = '东（北）';
  else if (/西站|\)西|（西|\(西|加油站西|西加油站|西服务区/.test(a)) side = '西（南）';
  else {
    // 兜底：去掉站名本身后按剩余方位字判定（如「(高速)天汉水城西加油站」→ 西）
    const rest = a.split(curStation).join('');
    if (/北|东/.test(rest)) side = '东（北）';
    else if (/南|西/.test(rest)) side = '西（南）';
  }
  return side;
}
// 兼容部分导出文件 <dimension ref="A1"> 损坏（表头写错范围）：SheetJS 仍读到了全部行，
// 但若 !ref 只有 A1，sheet_to_json 只会输出 1 行；这里按实际单元格重建范围后再转表。
function ensureSheetRef(ws) {
  if (!ws) return;
  let maxR = -1, maxC = -1;
  if (Array.isArray(ws)) {                     // dense 模式：ws[行] = [单元格,...]
    for (let r = 0; r < ws.length; r++) {
      const row = ws[r]; if (!row) continue;
      for (let c = 0; c < row.length; c++) {
        if (row[c] != null) { if (r > maxR) maxR = r; if (c > maxC) maxC = c; }
      }
    }
  } else if (Array.isArray(ws['!data'])) {     // 新版 dense：ws['!data'][行]
    const d = ws['!data'];
    for (let r = 0; r < d.length; r++) {
      const row = d[r]; if (!row) continue;
      for (let c = 0; c < row.length; c++) {
        if (row[c] != null) { if (r > maxR) maxR = r; if (c > maxC) maxC = c; }
      }
    }
  } else {                                     // sparse 模式：A1 形式的键
    for (const k of Object.keys(ws)) {
      if (k[0] === '!') continue;
      try {
        const a = XLSX.utils.decode_cell(k);
        if (a.r > maxR) maxR = a.r; if (a.c > maxC) maxC = a.c;
      } catch (e) {}
    }
  }
  if (maxR < 0 || maxC < 0) return;
  let s = {r: 0, c: 0};
  try {
    const cur = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : null;
    if (cur) { s = cur.s; maxR = Math.max(maxR, cur.e.r); maxC = Math.max(maxC, cur.e.c); }
  } catch (e) {}
  ws['!ref'] = XLSX.utils.encode_range({s, e: {r: maxR, c: maxC}});
}
function parseFlowWorkbook(wb, curStation, cutTime) {
  const ws = wb.Sheets[wb.SheetNames[0]];
  ensureSheetRef(ws);
  const rows = XLSX.utils.sheet_to_json(ws, {header:1, raw:false, defval:''});
  const pumps = {};       // "区|N号枪" -> {v, t}
  const saleSums = {};    // "区|N号枪" -> 窗口内逐笔销量合计
  const excl = {n:0, vol:0, byNote:{}};   // 剔除（不计入销售）的特殊支付行统计
  const svcInc = {n:0, vol:0};            // 特殊支付中计入的自用消耗（服务区发电/加油）统计
  let lastTime = '';
  const cut = normTime(cutTime);
  // 找表头行（含"枪号""泵码"）
  let head = 1;
  for (let i=0;i<Math.min(rows.length,6);i++){
    const r=rows[i]||[];
    if (r.some(x=>String(x).trim()==='枪号') && r.some(x=>String(x).trim()==='泵码')) { head=i; break; }
  }
  const hdr=(rows[head]||[]).map(x=>String(x).trim());
  const cTime=hdr.indexOf('订单时间'), cGun=hdr.indexOf('枪号'),
        cPump=hdr.indexOf('泵码'), cSale=hdr.indexOf('销量'),
        cAcct=hdr.findIndex(x=>x.includes('结算账户')),
        cMerch=hdr.findIndex(x=>x.includes('商户名称')),
        cPay=hdr.findIndex(x=>x.includes('支付方式')),
        cNote=hdr.findIndex(x=>x.trim()==='备注');
  if (cGun<0||cPump<0) throw new Error('流水缺少「枪号」或「泵码」列');
  const win = acctWindow((STATIC && STATIC.acct_month) || (DATA && DATA.meta && DATA.meta.acct_month) || '');
  for (let i=head+1;i<rows.length;i++){
    const r=rows[i]; if(!r||r.length<=cPump) continue;
    const t=cTime>=0?String(r[cTime]||'').trim():'';
    if (cut && t && t>cut) continue;                       // 盘点时刻之后的交易不取
    if (!inAcctWindow(t, win)) continue;                    // 周期校验：只要当前会计月（26~25日）的流水
    // U 结算账户判分区；为空/无方位时回退到 AB 商户名称
    let side = cAcct>=0 ? matchFlowStation(String(r[cAcct]||''), curStation) : null;
    if (!side && cMerch>=0) side = matchFlowStation(String(r[cMerch]||''), curStation);
    if(!side) continue;
    if(t && t>lastTime && /^\d{4}-\d\d-\d\d/.test(t)) lastTime=t;
    const gun=String(r[cGun]||'').trim().replace(/\s/g,'');
    const pump=parseFloat(String(r[cPump]||'').replace(/,/g,''));
    if(!gun) continue;
    const key=side+'|'+gun;
    const pay = cPay>=0 ? String(r[cPay]||'').trim() : '';
    const note = cNote>=0 ? String(r[cNote]||'').trim() : '';
    const saleRaw = cSale>=0 ? parseFloat(String(r[cSale]||'').replace(/,/g,'')) : NaN;
    const sale = isFinite(saleRaw) ? saleRaw : 0;
    // 口径过滤：特殊支付中的异常订单/异常定单/网络异常/重复订单不计入销售
    if (!flowRowCounted(pay, note)) {
      excl.n++; excl.vol += sale;
      const tag = note || '特殊支付';
      const b = excl.byNote[tag] || (excl.byNote[tag] = {n:0, vol:0});
      b.n++; b.vol += sale;
      continue;                                             // 不累销量校验、不作泵码候选
    }
    if (pay.indexOf('特殊') >= 0) { svcInc.n++; svcInc.vol += sale; }  // 服务区发电/加油等自用：计入
    if (cSale>=0) saleSums[key]=(saleSums[key]||0)+sale;
    if(!isFinite(pump) || pump<=0) continue;                // 跳过泵码<=0的脏值
    // 取盘点时刻前"时间最新"的有效笔；不再取数值最大
    const prev=pumps[key];
    if(!prev || (t && t>prev.t) || (!prev.t && t)) pumps[key]={v:pump,t};
  }
  return {pumps, lastTime, saleSums, excl, svcInc};
}

/* ---------- 全局统一盘点时刻：设定后流水/液位仪共用；改时刻自动重取 ---------- */
function setAuditBarUI() {
  const bar = $('auditBar'), st = $('auditState'), inp = $('auditTime');
  if (inp) inp.value = AUDIT_TIME ? AUDIT_TIME.replace(' ', 'T') : '';   // datetime-local 用 T 分隔；换站无记忆时同步清空
  if (!bar || !st) return;
  if (AUDIT_TIME) {
    bar.classList.add('set');
    // 页面所选与流水末笔不一致 = 操作者有意修正；以页面时刻为准，中性标注，不报错
    const fixed = FLOW_LAST_TIME && AUDIT_TIME !== FLOW_LAST_TIME;
    st.innerHTML = fixed
      ? `✅ 盘点时刻 <b>${esc(AUDIT_TIME)}</b>（人工修正 · 流水末笔 ${esc(FLOW_LAST_TIME)}）· 流水按此刻重取，液位仪归属此刻`
      : `✅ 盘点时刻 <b>${esc(AUDIT_TIME)}</b>${FLOW_LAST_TIME ? '（取自流水末笔）' : '（页面设定）'} · 流水取此刻前末笔泵码，液位仪归属此刻`;
  } else {
    bar.classList.remove('set');
    st.textContent = '待导入流水 · 自动取流水最后一笔交易时间作盘点时刻';
  }
}
function onAuditTimeChange() {
  const inp = $('auditTime');
  AUDIT_TIME = inp && inp.value ? normTime(inp.value) : '';
  FLOW_CUT_TIME = AUDIT_TIME;
  setAuditBarUI();
  if (DATA) showDataNote(DATA.meta || {});
  // 已导入流水 → 立刻按新时刻重取；未导入 → 仅更新锚点显示
  if (PUMP_IN && RAW_FLOW && DATA) recalcByAuditTime();
  if (PUMP_IN) genSheet();
}
function initAuditTime() {
  const inp = $('auditTime');
  if (!inp) return;
  inp.addEventListener('change', onAuditTimeChange);
  inp.addEventListener('input', () => {           // 输入过程中即时刷新锚点文案，change 再重取
    AUDIT_TIME = inp.value ? normTime(inp.value) : '';
    setAuditBarUI();
  });
  setAuditBarUI();
}
/* 导入流水后：以流水末笔时间自动定盘点时刻；若页面已有不同设定，视为人工修正予以保留 */
function adoptFlowLastTime(lastTime) {
  const t = normTime(lastTime || '').replace(/\.\d+$/, '');   // datetime-local 只接受秒级
  if (!t) return;
  if (!FLOW_LAST_TIME) FLOW_LAST_TIME = t;   // 原始基准只记一次，改时刻重取不覆盖
  if (!AUDIT_TIME || AUDIT_TIME === t) {
    AUDIT_TIME = t;
    FLOW_CUT_TIME = t;
    const inp = $('auditTime'); if (inp) inp.value = t.replace(' ', 'T');
  }
  setAuditBarUI();
}
function recalcByAuditTime() {
  if (!DATA || !RAW_FLOW) return;
  const station = DATA.meta.station_name || DATA.meta.station || '';
  if (RAW_FLOW.kind === 'xlsx') {
    const {pumps, lastTime, saleSums, excl, svcInc} = parseFlowWorkbook(RAW_FLOW.wb, station, AUDIT_TIME);
    FLOW_PUMPS = {}; Object.keys(pumps).forEach(k => FLOW_PUMPS[k] = pumps[k].v);
    FLOW_SALE_SUMS = saleSums || {};
    FLOW_EXCL = excl || {n:0, vol:0, byNote:{}};
    FLOW_SVC_INC = svcInc || {n:0, vol:0};
    FLOW_TIME = AUDIT_TIME || (lastTime || '上传时刻');
    applyPumpsToData(station);
  } else if (RAW_FLOW.kind === 'json') {
    // 预处理 JSON 是"按时刻切好的泵码快照"，无法用新时刻重取（无逐笔时间）
    FLOW_TIME = AUDIT_TIME || (RAW_FLOW.j.cut_time || '预处理时刻');
    applyPumpsToData(station);
    const box = $('flowResult');
    if (box && AUDIT_TIME) {
      box.insertAdjacentHTML('beforeend', `<div class="fr-note fr-warn-note">⚠ 本批流水来自预处理 JSON（已按导出时的时刻切片），改盘点时刻不会重取泵码；若需按新时刻 ${esc(AUDIT_TIME)} 取数，请用 流水预处理.bat 重新导出（可填同一时刻）。</div>`);
    }
  } else if (RAW_FLOW.kind === 'files') {
    // 多文件合并（可含多站/南北侧）：按新盘点时刻逐文件重取后合并，同枪取时间最新、销量合计累加
    const merged = computeFlowFromEntries(RAW_FLOW.entries, station, AUDIT_TIME);
    FLOW_PUMPS = {}; Object.keys(merged.pumps).forEach(k => FLOW_PUMPS[k] = merged.pumps[k].v);
    FLOW_SALE_SUMS = merged.saleSums || {};
    FLOW_EXCL = merged.excl || {n:0, vol:0, byNote:{}};
    FLOW_SVC_INC = merged.svcInc || {n:0, vol:0};
    FLOW_TIME = AUDIT_TIME || (merged.lastTime || '上传时刻');
    applyPumpsToData(station);
  }
}

let FLOW_FILE_NAMES = [];   // 本批导入的流水文件名（支持多个合并）

function flowResultFromJson(j) {
  const pumps = {}, saleSums = {};
  Object.keys(j.pumps || {}).forEach(sd => Object.keys(j.pumps[sd]).forEach(gun => {
    pumps[sd + '|' + gun] = {v: j.pumps[sd][gun], t: ''};
  }));
  Object.keys(j.sale_sums || {}).forEach(sd => Object.keys(j.sale_sums[sd]).forEach(gun => {
    saleSums[sd + '|' + gun] = j.sale_sums[sd][gun];
  }));
  // 预处理 JSON 可选带剔除/计入统计（旧 JSON 无此字段按 0 处理）
  const xe = j.excluded || {}, byNote = {};
  Object.keys(xe.by_note || {}).forEach(k => {
    const o = xe.by_note[k] || {};
    byNote[k] = {n: Number(o.n) || 0, vol: Number(o.vol) || 0};
  });
  const xs = j.svc_included || {};
  return {pumps, lastTime: j.cut_time || '', saleSums,
          excl: {n: Number(xe.n) || 0, vol: Number(xe.vol) || 0, byNote},
          svcInc: {n: Number(xs.n) || 0, vol: Number(xs.vol) || 0}};
}
function mergeFlowResults(results) {
  const pumps = {}, saleSums = {}; let lastTime = '';
  const excl = {n:0, vol:0, byNote:{}}, svcInc = {n:0, vol:0};
  for (const r of results) {
    Object.keys(r.pumps || {}).forEach(k => {
      const cur = r.pumps[k], prev = pumps[k];
      if (!prev || (cur.t && cur.t > (prev.t || '')) || (!prev.t && cur.t)) pumps[k] = cur;
    });
    Object.keys(r.saleSums || {}).forEach(k => { saleSums[k] = (saleSums[k] || 0) + Number(r.saleSums[k] || 0); });
    if (r.lastTime && r.lastTime > lastTime) lastTime = r.lastTime;
    const e = r.excl || {n:0, vol:0, byNote:{}};
    excl.n += e.n || 0; excl.vol += e.vol || 0;
    Object.keys(e.byNote || {}).forEach(k => {
      const s = e.byNote[k], d = excl.byNote[k] || (excl.byNote[k] = {n:0, vol:0});
      d.n += s.n || 0; d.vol += s.vol || 0;
    });
    const sv = r.svcInc || {n:0, vol:0};
    svcInc.n += sv.n || 0; svcInc.vol += sv.vol || 0;
  }
  return {pumps, lastTime, saleSums, excl, svcInc};
}
function computeFlowFromEntries(entries, station, cutTime) {
  const results = [];
  for (const e of entries) {
    if (e.kind === 'json') results.push(flowResultFromJson(e.j));
    else results.push(parseFlowWorkbook(e.wb, station, cutTime));
  }
  return mergeFlowResults(results);
}

async function handleFlowFiles(files) {
  if (!DATA) { alert('请先读取抽盘数据（步骤 01）'); return; }
  const list = $('flowList');
  const ok = [...files].filter(f => /\.(xlsx|xls|csv|json)$/i.test(f.name));
  if (!ok.length) { alert('请选择消费记录流水或预处理 JSON（.xlsx .xls .csv .json）'); return; }
  const station = DATA.meta.station_name || DATA.meta.station || '';
  list.innerHTML = ok.map(f => `<div class="file-item">📄 ${esc(f.name)} <span style="color:#FFA11B">解析中…</span></div>`).join('');
  const entries = [], errs = [];
  for (const f of ok) {
    if (/\.json$/i.test(f.name)) {
      try {
        const j = JSON.parse(await f.text());
        if (j.kind !== 'pandian_pump' || !j.pumps) throw new Error('不是有效的泵码预处理 JSON');
        entries.push({name: f.name, kind: 'json', j});
      } catch (er) { errs.push(`${f.name}：${er.message || er}`); }
    } else {
      if (f.size > 12 * 1024 * 1024) { errs.push(`${f.name} 超过 12MB，浏览器会卡死，请先用「流水预处理.bat」处理成 JSON 再拖入`); continue; }
      try {
        const wb = XLSX.read(await f.arrayBuffer(), {type:'array', cellDates:false, dense:true});
        entries.push({name: f.name, kind: 'xlsx', wb});
      } catch (er) { errs.push(`${f.name} 解析失败：${er.message || er}`); }
    }
  }
  try {
    if (!entries.length) throw new Error(errs.join('；') || '没有可解析的流水文件');
    // 先按油站标签列（U 结算账户 / AB 商户名称）逐文件识别分区，再取全部流水最晚一笔作基准时刻
    const baseResults = [], validEntries = [], fileInfos = [];
    for (const e of entries) {
      try {
        const r = e.kind === 'json' ? flowResultFromJson(e.j) : parseFlowWorkbook(e.wb, station, '');
        const sides = [...new Set(Object.keys(r.pumps).map(k => k.split('|')[0]))];
        if (!sides.length) throw new Error('未找到含本站（' + station + '）油站标签的记录');
        baseResults.push(r); validEntries.push(e);
        fileInfos.push({name: e.name, sides, count: Object.keys(r.pumps).length});
      } catch (er2) { errs.push(`${e.name}：${er2.message || er2}`); }
    }
    if (!validEntries.length) throw new Error('没有可识别本站（' + station + '）的流水文件');
    const baseline = mergeFlowResults(baseResults);
    if (baseline.lastTime) adoptFlowLastTime(baseline.lastTime);
    FLOW_CUT_TIME = AUDIT_TIME;
    // 按最终盘点时刻逐文件解析后合并：同枪取时间最新一笔；销量校验合计累加
    const merged = computeFlowFromEntries(validEntries, station, FLOW_CUT_TIME);
    if (!Object.keys(merged.pumps).length) throw new Error('流水中未找到本站（' + station + '）在盘点时刻前的有效枪号记录，请确认时刻/文件');
    RAW_FLOW = (validEntries.length === 1 && validEntries[0].kind === 'json')
      ? {kind:'json', j: validEntries[0].j}
      : {kind:'files', entries: validEntries};
    FLOW_FILE_NAMES = fileInfos;
    FLOW_PUMPS = {}; Object.keys(merged.pumps).forEach(k => FLOW_PUMPS[k] = merged.pumps[k].v);
    FLOW_SALE_SUMS = merged.saleSums || {};
    FLOW_EXCL = merged.excl || {n:0, vol:0, byNote:{}};
    FLOW_SVC_INC = merged.svcInc || {n:0, vol:0};
    FLOW_TIME = FLOW_CUT_TIME ? normTime(FLOW_CUT_TIME) : (merged.lastTime || '上传时刻');
    applyPumpsToData(station);
    if (errs.length) list.innerHTML += errs.map(e => `<div class="file-item">❌ ${esc(e)}</div>`).join('');
  } catch (er) {
    list.innerHTML = errs.map(e => `<div class="file-item">❌ ${esc(e)}</div>`).join('') +
      `<div class="file-item">❌ 解析失败：${esc(er.message || er)}</div>`;
  }
}
function applyPumpsToData(station) {
  const list = $('flowList'), box = $('flowResult');
  // 期末泵码 I = 盘点时刻前最后一笔表盘泵码；无交易枪 = 期初（枪出 0）。
  // 倒挂（I<H，累计口径 vs 表盘口径）时在百万位补齐 N 位再相减，不再"周期不符跳过"。
  const BASE = 1e6;
  let updated=0, noFlow=0, total=0, wrapped=0, warnCount=0, fallbackCount=0;
  const wrapList=[], warnList=[], fallbackList=[];
  for (const side of Object.keys(DATA.sides)) {
    for (const t of tanksOf(side)) {
      for (const g of (t.guns||[])) {
        total++;
        g.__mismatch=false; g.__warn=false; g.__wrapN=0; g.__rawPump=null; g.__fallback=false; g.__oldSeg=false; g.__jOld=null;
        const key = side+'|'+(String(g.gun_no).trim()+'号枪');
        const v = FLOW_PUMPS[key];
        if (v==null || !isFinite(Number(v))) { g.I=g.H; g.__fromFlow=false; noFlow++; continue; }
        const raw=Number(v), H=Number(g.H)||0;
        // 换主板枪：若流水末笔仍是旧表读数（raw ≥ 旧表期初 Hprev，量级百万），说明新表尚未起字
        //   → 只算旧表段 raw−Hprev，新段期末=新段期初（I=H）；普通枪无 Hprev 不走此支
        const Hprev = g.Hprev != null ? Number(g.Hprev) : null;
        const Iprev = g.Iprev != null ? Number(g.Iprev) : null;
        if (Hprev != null && Hprev > 0 && raw >= Hprev && (Iprev == null || raw <= Iprev + 0.005)) {
          g.__oldSeg = true; g.__jOld = r2(raw - Hprev);
          g.I = r2(H); g.__rawPump = raw; g.__wrapN = 0; g.__fromFlow = true; updated++;
        } else {
        let N=0, I2=raw;
        if (raw < H) { N=Math.round((H-raw)/BASE); I2=raw+N*BASE; }
        if (I2 < H) {
          // 补齐后仍低于期初：该泵码非表盘累计值（如导出把泵码列写成销量/丢数），判为无效。
          // 回退用数据包里的日报期末泵码（截至 snapshot 日）；无快照才按无交易处理。
          const snapI = Number(g.__snapI);
          if (isFinite(snapI) && snapI > 0) {
            g.I=r2(snapI); g.__rawPump=raw; g.__wrapN=0; g.__fromFlow=false; g.__fallback=true;
            fallbackCount++; updated++;
            fallbackList.push(`${esc(g.gun_no)}#(流水泵码${fmt(raw)}无效→日报期末${fmt(snapI)}${DATA.meta&&DATA.meta.snapshot?'·快照'+String(DATA.meta.snapshot).slice(0,10):''})`);
          } else {
            g.I=H; g.__fromFlow=false; noFlow++;
            continue;
          }
        } else {
          g.I=r2(I2); g.__rawPump=raw; g.__wrapN=N; g.__fromFlow=true; updated++;
          if (N>0) { wrapped++; wrapList.push(`${esc(g.gun_no)}#(表盘${fmt(raw)}+${N}位)`); }
        }
        }
        // 交叉校验：J（含换板前旧表段 Jprev）与逐笔销量合计 sale_sum 比对，超阈值仅标黄提示，不拦截、不改数字
        const sale=FLOW_SALE_SUMS[key];
        if (sale!=null && isFinite(Number(sale))) {
          const J=r2(gunJ(g)), diff=Math.abs(J-Number(sale));
          const pct=Number(sale) ? diff/Math.abs(Number(sale)) : (diff?1:0);
          if (diff>2 || pct>0.005) {
            g.__warn=true; warnCount++;
            warnList.push(`${esc(g.gun_no)}# 枪出${fmt(J)}L / 销量${fmt(Number(sale))}L / 差${fmt(diff)}L`);
          }
        }
      }
    }
  }
  const ex = FLOW_EXCL || {n:0, vol:0, byNote:{}};
  const exclCount = Number(ex.n) || 0, exclVol = r2(Number(ex.vol) || 0);
  const exNotes = Object.keys(ex.byNote || {}).filter(k => ex.byNote[k] && ex.byNote[k].n);
  const exclNote = exNotes.map(k => `${esc(k)} ${ex.byNote[k].n}笔/${fmt(r2(ex.byNote[k].vol))}L`).join('、');
  const sv = FLOW_SVC_INC || {n:0, vol:0};
  const svcCount = Number(sv.n) || 0, svcVol = r2(Number(sv.vol) || 0);
  box.style.display='block';
  box.className='flow-result'+(warnCount?' has-warn':'');
  const timeSrc = (FLOW_LAST_TIME && AUDIT_TIME && AUDIT_TIME !== FLOW_LAST_TIME)
    ? `（人工修正 · 流水末笔 ${esc(FLOW_LAST_TIME)}）`
    : (FLOW_LAST_TIME ? '（取自流水末笔）' : '（页面设定）');
  box.innerHTML = `<div class="fr-head">✅ 已按盘点时刻 <b>${esc(FLOW_TIME)}</b> 取泵码${timeSrc}</div>
    <div class="fr-row"><span>流水覆盖的枪</span><b>${updated}</b></div>
    <div class="fr-row"><span>无交易（枪出按 0）</span><b>${noFlow}</b></div>
    <div class="fr-row"><span>本站枪总数</span><b>${total}</b></div>
    <div class="fr-row"><span>倒挂补齐百万位</span><b>${wrapped}</b></div>
    ${fallbackCount?`<div class="fr-row"><span>流水泵码无效·回退日报期末</span><b>${fallbackCount}</b></div>`:''}
    ${exclCount?`<div class="fr-row"><span>特殊支付不计入销售（异常/重复等）</span><b>${exclCount} 笔 · ${fmt(exclVol)} L</b></div>`:''}
    ${svcCount?`<div class="fr-row"><span>特殊支付计入（服务区发电/加油等自用）</span><b>${svcCount} 笔 · ${fmt(svcVol)} L</b></div>`:''}
    ${warnCount?`<div class="fr-row fr-warn"><span>⚠ 交叉校验待复核</span><b>${warnCount}</b></div>`:''}
    ${wrapList.length?`<div class="fr-note">补齐明细（表盘原值 + N×10⁶）：${wrapList.join('、')}</div>`:''}
    ${fallbackList.length?`<div class="fr-note">回退明细（流水泵码补齐后仍低于期初，判为无效）：${fallbackList.join('、')}</div>`:''}
    ${exclNote?`<div class="fr-note">不计入口径明细（备注）：${exclNote}（已剔除，不累加销量校验、不作泵码候选）</div>`:''}
    ${warnList.length?`<div class="fr-note fr-warn-note">⚠ 枪出与销量合计偏差超阈值（|差|&gt;2L 或 &gt;0.5%），仅提示复核、未改数字：${warnList.join('；')}</div>`:''}
    <div class="fr-note">期末泵码 = 盘点时刻前最后一笔有效表盘值；倒挂时自动补齐百万位再算枪出。枪出 / 账面结存 / 盈亏已重算，下方抽盘表同步刷新。</div>
    ${Object.keys(LVALUES).length ? `<div class="fr-note">已自动套用已录入的液位仪读数 ${Object.keys(LVALUES).length} 个罐 → 盈亏列已按 M=L−K 算出（含刷新前录入的读数）。</div>` : ''}`;
  list.innerHTML = (FLOW_FILE_NAMES.length
    ? FLOW_FILE_NAMES.map(f => {
        const nm = typeof f === 'string' ? f : f.name;
        const info = typeof f === 'string' ? '' : `${(f.sides || []).map(zoneLabel).join('+')}${f.count ? ' ' + f.count + '枪' : ''}`;
        return `<div class="file-item">📄 ${esc(nm)}${info ? ` <span style="color:#7DD3FC">[${esc(info)}]</span>` : ''} <span style="color:#3ECF8E">✓ 已取泵码</span></div>`;
      }).join('')
    : `<div class="file-item">📄 ${esc(FLOW_CUT_TIME?'盘点时刻 '+normTime(FLOW_CUT_TIME):'流水')} <span style="color:#3ECF8E">✓ 已取泵码</span></div>`);
  // 期末数据此刻才生效：点亮盘点时刻，重算仪表盘/卡片/抽盘表（保留液位仪已填的 L）
  PUMP_IN = true;
  showDataNote(DATA.meta || {});
  renderDash(); renderTree(); genSheet();
}
/* 照片处理 */
let PHOTO_SIDE = '东（北）';   // 本批照片方向（上传时打标签，替代靠罐号文字猜方位）
function initSidePicker() {
  const box = $('sidePicker'); if (!box) return;
  box.querySelectorAll('.sp-btn').forEach(b => {
    b.addEventListener('click', () => {
      PHOTO_SIDE = b.dataset.side;
      box.querySelectorAll('.sp-btn').forEach(x => x.classList.toggle('active', x === b));
    });
  });
}
async function handlePhotoFiles(files) {
  const grid = $('photoGrid');
  const ok = [...files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|bmp|heic)$/i.test(f.name));
  if (!ok.length) { alert('请选择图片文件（jpg / png / webp）'); return; }
  for (const f of ok) {
    try {
      await uploadFile(f, 'photo');   // 云端留档（未配置则仅本地）
      const dataUrl = await new Promise((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result); fr.onerror = rej;
        fr.readAsDataURL(f);
      });
      PHOTOS.push({name: f.name, dataUrl, side: PHOTO_SIDE});
      renderPhotoGrid(grid);
    } catch (er) {}
  }
}
function renderPhotoGrid(grid) {
  grid = grid || $('photoGrid'); if (!grid) return;
  grid.innerHTML = PHOTOS.map((p, i) => {
    const short = p.side === '东（北）' ? '东/北' : '西/南';
    const cls = p.side === '东（北）' ? 'east' : 'west';
    return `<div class="photo-cell">
      <img src="${p.dataUrl}" title="${esc(p.name)}">
      <button type="button" class="photo-side ${cls}" data-i="${i}" title="点击切换方向">${short}</button>
      <button type="button" class="photo-del" data-i="${i}" title="移除">×</button>
    </div>`;
  }).join('');
  grid.querySelectorAll('.photo-side').forEach(b => {
    b.onclick = () => {
      const i = Number(b.dataset.i);
      PHOTOS[i].side = PHOTOS[i].side === '东（北）' ? '西（南）' : '东（北）';
      renderPhotoGrid(grid);
    };
  });
  grid.querySelectorAll('.photo-del').forEach(b => {
    b.onclick = () => { PHOTOS.splice(Number(b.dataset.i), 1); renderPhotoGrid(grid); };
  });
}
$('flowFile').addEventListener('change', e => { handleFlowFiles(e.target.files); e.target.value = ''; });
$('photoFile').addEventListener('change', e => { handlePhotoFiles(e.target.files); e.target.value = ''; });

/* ---------- 拖拽上传（流水 / 照片） ---------- */
function setupDrop(zoneId, inputId, handler, acceptHint) {
  const z = $(zoneId), inp = $(inputId);
  if (!z || !inp) return;
  // 点击整块 = 打开文件框；点链接不触发
  z.addEventListener('click', e => {
    if (e.target.tagName === 'A' || e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON') return;
    inp.click();
  });
  let depth = 0;
  ['dragenter', 'dragover'].forEach(ev => z.addEventListener(ev, e => {
    e.preventDefault(); e.stopPropagation();
    if (ev === 'dragenter') depth++;
    z.classList.add('dragover');
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  }));
  z.addEventListener('dragleave', e => {
    e.preventDefault(); e.stopPropagation();
    depth = Math.max(0, depth - 1);
    if (depth === 0) z.classList.remove('dragover');
  });
  z.addEventListener('drop', async e => {
    e.preventDefault(); e.stopPropagation();
    depth = 0; z.classList.remove('dragover');
    const files = e.dataTransfer && e.dataTransfer.files;
    if (!files || !files.length) { alert(acceptHint); return; }
    // 接收成功脉冲（0.42s 后自动移除，避免影响下次拖入）
    z.classList.add('received');
    setTimeout(() => z.classList.remove('received'), 480);
    await handler(files);
  });
}
setupDrop('flowDrop', 'flowFile', handleFlowFiles, '请拖入 Excel / CSV 流水文件');
setupDrop('photoDrop', 'photoFile', handlePhotoFiles, '请拖入液位仪照片（jpg / png）');
// 兜底：拖到页面其它位置时不要让浏览器直接打开文件
['dragover', 'drop'].forEach(ev => window.addEventListener(ev, e => {
  if (e.target.closest && e.target.closest('.dropzone')) return;
  e.preventDefault();
}));

/* ---------- AI 识别液位仪读数（腾讯云函数 VLM，key 在云函数环境变量） ---------- */
let PHOTOS = [];            // {name, dataUrl(完整data URL), side}
// RECOG 项：{tank, liters, side, target}  target = "side|罐号" 精确落表目标。
// 南沙这类站液位仪罐号南北区重复(都叫1#/2#/3#/4#)，光靠识别的罐号数字无法区分
// 北区1#罐 与 南区1#罐、以及北区3#/4#罐，故提供"目标罐"下拉让操作者逐条指定。
let RECOG = [];             // [{tank, liters, side, target}]
/* 罐号归一化：只取数字。模型常返回 "SOUTH TANK 1" / "北1#罐" 这类写法 */
const tankNum = s => { const m = String(s || '').match(/\d+/); return m ? m[0] : ''; };
const tankKey = tankNum;
function recogSide(s) {
  const x = String(s || '').toLowerCase();
  if (/south|west|南|西/.test(x)) return '西（南）';
  if (/north|east|北|东/.test(x)) return '东（北）';
  return '';
}
// 全部实际罐（带 side/油品）
function allTanks() {
  const out = [];
  if (!DATA) return out;
  for (const side of Object.keys(DATA.sides)) for (const t of tanksOf(side)) out.push({side, t, key: `${side}|${t.tank}`});
  return out;
}
function isNansha() {
  const m = (DATA && DATA.meta) || {};
  return /南沙/.test(String(m.station_name || m.station || ''));
}
// 是否需要操作者重点核对"目标罐"——只对【南沙 + 东（北）站】高亮提示。
// 原因：南沙北站液位仪把罐标成 1/2/3/4，但南北区罐号重复（都有1#/2#），
// 且同油品两个罐（1#与4#都是0#）读数无法自动区分，必须由操作者按实际罐位逐条选准。
// 注意：高亮只影响提示样式，不再限制候选罐——每条读数都能选任意罐。
function needManualTarget(rec) {
  if (!isNansha()) return false;
  const side = rec.side || recogSide(rec.tank);
  return side === '东（北）';
}
// 目标罐候选：全站统一——所有读数都列出全部实际罐，本方向罐排前、允许跨区。
// 南沙北站不再做"标1号→1#/2#、标2号→3#/4#"的二选一限制：液位仪面板罐号与
// 账面罐号无法可靠对应，AI 一旦把油品标签读错，二选一就会把读数锁死在错误罐组，
// 连带把进货/账面/损益带歪。现在让操作者自己在下拉里选 1#/2#/3#/4#（可跨区）。
function targetCandidates(rec) {
  const all = allTanks();
  const side = rec.side || recogSide(rec.tank);
  if (!side) return all;
  return all.slice().sort((a, b) => (a.side === side ? 0 : 1) - (b.side === side ? 0 : 1));
}
// 油品字符串归一化：把 "0#柴油"/"0号柴油"/"0 #"/"#0" 都归一成 "0"，
// 避免 AI 返回的中文油品与数据包里的 "0#/92#/95#" 对不上。
function oilNorm(s) {
  const x = String(s || '').replace(/\s/g, '');
  const m = x.match(/(\d+)#?|^#(\d+)/);
  return m ? (m[1] || m[2]) : x;
}
function guessTarget(rec) {
  const cand = targetCandidates(rec);
  if (!cand.length) return '';
  // 北站：先按识别出的油品匹配（标"1号"组=0#/92#，标"2号"组=95#/0#），
  // 油品做归一化；同油品再按罐号数字；仍无法区分时取第一个并高亮提示操作者核对。
  const oil = oilNorm(rec.oil);
  if (needManualTarget(rec) && oil) {
    const byOil = cand.filter(x => oilNorm(x.t.oil) === oil);
    if (byOil.length === 1) return byOil[0].key;
    if (byOil.length > 1) {
      const num = tankNum(rec.tank);
      const byOilNum = byOil.filter(x => tankNum(x.t.tank) === num);
      if (byOilNum.length) return byOilNum[0].key;
      return byOil[0].key;
    }
  }
  const num = tankNum(rec.tank);
  if (num) { const byNum = cand.filter(x => tankNum(x.t.tank) === num); if (byNum.length) return byNum[0].key; }
  // 非北站：先按油品定位（南/西站常按油品分罐，罐号读不准时油品更可靠），
  // 再按罐号数字。cand 已把本方向罐排前，默认优先落到照片标注的一侧。
  if (oil) { const byOil = cand.filter(x => oilNorm(x.t.oil) === oil); if (byOil.length === 1) return byOil[0].key; }
  return cand.length ? cand[0].key : '';
}
// 同批识别读数目标罐唯一化：AI 读出的罐号/油品常与数据包对不上，逐条 guessTarget
// 会把多条撞到同一个 key，落表时 LVALUES 被反复覆盖，最终只剩 1 个罐有值。
// 按液位仪标注分组（标"1号"→1#/2#，标"2号"→3#/4#），组内油品优先、再按未占用
// 顺序分配，保证同批读数落到互不相同的罐；操作者仍可在下拉里改成实际罐位。
function assignTargets() {
  if (!RECOG.length) return;
  const used = new Set();
  // 北站读数优先分配（管路歧义最大，先占避免同油品多罐时被挤到错误罐）
  const ordered = RECOG.slice().sort((a, b) => (needManualTarget(b) ? 1 : 0) - (needManualTarget(a) ? 1 : 0));
  ordered.forEach(r => {
    const pool = targetCandidates(r), oil = oilNorm(r.oil), num = tankNum(r.tank);
    // 已在别处手工指定且未被占用的目标，优先保留用户的选值
    const keep = r.target && pool.find(x => x.key === r.target && !used.has(x.key));
    const pick = keep
      || (oil && pool.find(x => !used.has(x.key) && oilNorm(x.t.oil) === oil))
      || (num && pool.find(x => !used.has(x.key) && tankNum(x.t.tank) === num))
      || pool.find(x => !used.has(x.key))
      || (oil && pool.find(x => oilNorm(x.t.oil) === oil))
      || pool[0];
    if (pick) { r.target = pick.key; used.add(pick.key); }
  });
}
function targetAmbiguous(rec) {
  return needManualTarget(rec) && targetCandidates(rec).length > 1;
}
const RECOG_KEY = 'pandian_recog_url';
// 内置默认识别服务（腾讯云函数 URL，非密钥；key 只在云函数环境变量里）
const DEFAULT_RECOG_URL = 'https://1320695126-i9dbft9frz.ap-guangzhou.tencentscf.com';
function recogUrl() {
  return (localStorage.getItem(RECOG_KEY) || '').trim() || DEFAULT_RECOG_URL;
}
function initRecogUrl() {
  const el = $('recogUrl');
  if (el) {
    el.value = recogUrl();
    el.addEventListener('change', () => {
      localStorage.setItem(RECOG_KEY, el.value.trim().replace(/\/$/, ''));
    });
  }
}
async function aiRecog() {
  const btn = $('btnRecog'), box = $('recogResult'), rows = $('recogRows');
  if (!PHOTOS.length) { alert('请先上传液位仪照片'); return; }
  const cloud = recogUrl();
  const endpoint = cloud || (API ? API + '/api/recognize' : '');
  if (!endpoint) {
    box.style.display = 'block';
    rows.innerHTML = '<div style="color:var(--bad);font-size:11.5px">未配置识别服务：请在上方填腾讯云函数 URL（或顶栏填本机数据服务地址）。</div>';
    return;
  }
  btn.disabled = true; btn.textContent = '🔍 识别中（' + PHOTOS.length + ' 张）…';
  RECOG = []; box.style.display = 'block';
  rows.innerHTML = '<div style="color:var(--muted);font-size:11px">正在调视觉模型读图…</div>';
  try {
    for (const p of PHOTOS) {
      const r = await fetch(endpoint, {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({photo64: p.dataUrl})
      });
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      // 每张照片的方向标签随识别结果一起带走，填入时按此精确分流
      (j.tanks || []).forEach(t => {
        const rec = {...t, side: p.side || ''};
        rec.target = guessTarget(rec);   // 默认猜测；操作者可在识别结果区逐条精确改目标罐
        RECOG.push(rec);
      });
      // 云函数拦截的"标准体积"罐：记下来，末尾提醒用户改用正确字段的照片
      if (j.rejected && j.rejected.length) (window.__rejected || (window.__rejected = [])).push(...j.rejected);
      // 云函数双通道：主通道挂了自动切智谱，只在真的切换时给用户一句提示
      if (j.provider === 'fallback') window.__providerFallback = true;
    }
    // 同批读数目标罐唯一化：防止多条读数的目标罐撞到同一个 key 互相覆盖，
    // 导致识别结果 4 条、抽盘表却只落 1 个罐。必须在 renderRecog 之前跑。
    assignTargets();
    renderRecog();
    // 液位仪读数归属统一盘点时刻（全站通用锚点）；未设定则提醒
    if (AUDIT_TIME) {
      const mt = document.createElement('div');
      mt.className = 'recog-moment';
      mt.innerHTML = `🕐 本批液位仪读数归属统一盘点时刻 <b>${esc(AUDIT_TIME)}</b>（与流水共用锚点）。`;
      rows.insertBefore(mt, rows.firstChild);
    } else {
      const mt = document.createElement('div');
      mt.className = 'recog-moment warn';
      mt.textContent = '🕐 尚未设定统一盘点时刻：液位仪读数将按其导出时刻归属。建议先在上方设定时刻，让流水与液位仪对齐。';
      rows.insertBefore(mt, rows.firstChild);
    }
    if (window.__providerFallback) {
      const tip2 = document.createElement('div');
      tip2.className = 'recog-provider-tip';
      tip2.textContent = '✅ 主识别服务暂不可用，已自动切换到备用识别通道完成读数。';
      rows.appendChild(tip2);
      window.__providerFallback = false;
    }
    if (window.__rejected && window.__rejected.length) {
      const tip = document.createElement('div');
      tip.className = 'recog-reject-tip';
      tip.textContent = '⚠ 已忽略 ' + window.__rejected.length + ' 个识别为"标准体积/V20/温控体积"的读数（' + window.__rejected.join('、') + '）——这些是折算值不是实际量，请用显示「油品体积/容量/当前量」的界面重拍。';
      rows.appendChild(tip);
      window.__rejected = [];
    }
  } catch (e) {
    rows.innerHTML = `<div style="color:var(--bad);font-size:11.5px">❌ ${esc(e.message || '识别失败')}</div>`;
  }
  btn.disabled = false; btn.textContent = '🔍 AI 识别读数';
}
function renderRecog() {
  const rows = $('recogRows');
  if (!RECOG.length) { rows.innerHTML = '<div style="color:var(--bad);font-size:11.5px">模型未识别到罐读数，请换更清晰的照片或手动填 L。</div>'; return; }
  const hasManual = RECOG.some(needManualTarget);
  let head = `<div class="recog-hint">每条读数都已自动匹配一个<b>目标罐</b>（仅供参考默认值），请逐条核对下拉；<b>每条读数都可以自由选择 1#/2#/3#/4# 任意一个罐</b>（也可跨区），以操作者现场判断为准。选准后点"确认填入"落表。</div>`;
  if (hasManual) head += `<div class="recog-hint warn">南沙北站：液位仪面板标"1号/2号"与账面罐号对不上，且 1#、4# 都是 0# 柴油、单靠读数分不出。<b>请操作者按实际罐位逐条选准</b>（四条读数任选 1#/2#/3#/4#，可重复可不选），程序不再按面板号限制。</div>`;
  rows.innerHTML = head + RECOG.map((t, i) => {
    const manual = needManualTarget(t);
    if (!t.target) t.target = guessTarget(t);
    const sd = t.side || '';
    const sdLabel = sd === '东（北）' ? '东/北' : sd === '西（南）' ? '西/南' : '未标';
    const sdCls = sd === '东（北）' ? 'east' : sd === '西（南）' ? 'west' : 'none';
    const field = t.field ? `<span class="recog-field" title="AI 实际取值的字段名">${esc(t.field)}</span>` : '';
    // 所有读数都给"目标罐"下拉：全站每条读数都可选任意罐（北站橙色高亮提示重点核对）
    const cand = targetCandidates(t);
    const opts = cand.map(x => `<option value="${esc(x.key)}"${x.key === t.target ? ' selected' : ''}>${esc(x.side === '东（北）' ? '东/北' : '西/南')} · ${esc(x.t.oil + ' · ' + x.t.tank)}</option>`).join('');
    const targetSel = `<select class="recog-target${manual ? ' ambig' : ''}" data-i="${i}" title="选择这条读数落到哪个罐（可跨区）" onchange="RECOG[${i}].target=this.value;renderRecogKeep(this)">${opts}</select>`;
    return `<div class="recog-row${manual ? ' recog-row-map' : ''}">
      <button type="button" class="recog-side ${sdCls}" data-i="${i}" title="点击切换该罐方向">${sdLabel}</button>
      <span class="rt">${esc(t.tank)}${field}</span>
      ${targetSel}
      <input value="${t.liters}" data-i="${i}" oninput="RECOG[${i}].liters=parseFloat(this.value)||0"></div>`;
  }).join('');
  rows.querySelectorAll('.recog-side').forEach(b => {
    b.onclick = () => {
      const i = Number(b.dataset.i), t = RECOG[i];
      t.side = t.side === '东（北）' ? '西（南）' : '东（北）';
      t.target = guessTarget(t);   // 方向变了重算默认目标，操作者仍可再改
      renderRecog();
    };
  });
}
// 下拉选择后重绘但保留焦点（renderRecog 会整体替换 DOM）
function renderRecogKeep(sel) { const i = sel.dataset.i; renderRecog(); const n = document.querySelector(`.recog-target[data-i="${i}"]`); if (n) n.focus(); }
function* tanksOfSideAll() { if (DATA) for (const s of Object.keys(DATA.sides)) yield* tanksOf(s); }
$('btnRecog').addEventListener('click', aiRecog);
$('btnApplyL').addEventListener('click', () => {
  if (!DATA) { alert('请先导入站点数据'); return; }
  let applied = 0, skipped = 0;
  const validKeys = new Set(allTanks().map(x => x.key));
  // 全站统一：只按每条读数选定的"目标罐"落表（target 精确 = "side|罐号"）。
  // 不再依赖方向标签+罐号数字猜测——那样南/西站一旦方向标错或罐号读不准就写不进。
  RECOG.forEach(t => {
    if (!t.target) t.target = guessTarget(t);   // 兜底：理论上识别后已算好
    if (t.target && validKeys.has(t.target)) { LVALUES[t.target] = t.liters; applied++; }
    else skipped++;
  });
  if (!applied) { alert('没有可落表的目标罐，请在识别结果里为每条读数选准目标罐'); return; }
  $('recogResult').style.display = 'none';
  saveLStore();   // 导入即存本机：刷新不丢，导入流水后自动算盈亏
  genSheet();
  const ok = $('fetchMsg');
  ok.className = 'fetch-msg ' + (skipped ? 'err' : 'ok');
  ok.textContent = `✅ 已填入 ${applied} 个罐的期末库存`
    + (skipped ? `；${skipped} 条读数未选有效目标罐，请选准后重新填入` : '')
    + (PUMP_IN ? '。M 盈亏已重算。' : '。⚠ 尚未导入泵码流水：账面结存 / 盈亏 暂显示 —，导入流水后自动算出（读数已存本机，刷新不丢）。');
});
async function loadUploads() {
  // 预留：读取已上传清单（流水/照片）用于本次抽盘关联
}

/* ---------- 生成抽盘表（罐级合并，可打印） ---------- */
let LVALUES = {};   // side|tank -> L
let TANK_BY_KEY = {};   // side|tank -> {side, t}，供 onL 手填时实时重算修正值
// 未导入流水时（tankCalc 的 K=null）枪出/账面/盈亏都算不出来，表内只会一片"—"。
// 用独立提示条（#sheetPending，位于 #sheetArea 之外，不打扰 .psheet 结构/打印分页）说明原因与下一步。
function updateSheetPending() {
  const el = $('sheetPending'); if (!el) return;
  el.style.display = (!DATA || PUMP_IN) ? 'none' : '';
}
function genSheet() {
  if (!DATA) return;
  $('sheetArea').style.display = 'block';
  TANK_BY_KEY = {};
  for (const sd of Object.keys(DATA.sides)) for (const tk of tanksOf(sd)) TANK_BY_KEY[`${sd}|${tk.tank}`] = {side: sd, t: tk};
  let h = '';
  const sideKeys = Object.keys(DATA.sides);
  for (let si = 0; si < sideKeys.length; si++) {
    const side = sideKeys[si];
    const zi = zoneLabel(side);
    const m = DATA.meta, st = m.station_name || m.station || '';
    const acct = STATIC && STATIC.acct_month ? STATIC.acct_month : '';
    const effTime = AUDIT_TIME || FLOW_TIME;
    const titleTime = (PUMP_IN || AUDIT_TIME) && effTime && effTime !== '上传时刻' && effTime !== '预处理时刻'
      ? `统一盘点时刻 ${effTime}` : `会计月 ${acct} · 期初数据`;
    h += `<div class="psheet"><h2>${esc(st)}加油站经营数据抽盘表（${zi}区）</h2>
      <div class="sub">单位名称：陕西高速延长石油有限责任公司　　${esc(titleTime)}　　流水取此刻前末笔泵码 · 液位仪读数归属此刻</div>
      <table class="ptable"><colgroup><col class="a"><col class="b"><col class="c">${'<col>'.repeat(10)}</colgroup>
      <thead><tr><th rowspan="2">油品</th><th rowspan="2">罐号</th><th rowspan="2">枪号</th>
        <th>期初库存</th><th>进货</th><th>调拨</th><th>回罐</th><th class="grp" colspan="3">泵码数（L）</th>
        <th>账面结存</th><th>期末库存</th><th>盈亏</th></tr>
      <tr><th>L</th><th>L</th><th>L</th><th>L</th><th>期初</th><th>期末</th><th>枪出</th><th>L</th><th>L</th><th>L</th></tr></thead><tbody>`;

    const groups = {};
    tanksOf(side).forEach(t => (groups[t.oil] = groups[t.oil] || []).push(t));
    const oilList = OIL_ORDER.filter(o => groups[o]);
    for (let oi = 0; oi < oilList.length; oi++) {
      const oil = oilList[oi];
      const gts = groups[oil];
      const rows = gts.reduce((a,t)=>a+(t.guns||[]).length,0);
      h += `<tr><td class="oil" rowspan="${rows+1}">${oil}</td>`;
      gts.forEach((t, ti) => {
        const guns = t.guns || [], ng = guns.length, key = `${side}|${t.tank}`;
        h += `<td class="tank" rowspan="${ng}">${esc(t.tank)}</td>`;  // 每罐都要罐号格
        const c = tankCalc(side, t), Gt = r2(guns.reduce((a,g)=>a+(g.G||0),0));
        const L = LVALUES[key] != null ? LVALUES[key] : null;   // 期末库存默认空，等识别/手填，不预填账面
        const cid = cssId(key);
        const adjTag = c.manualCut ? `<span class="adj-flag manual" title="${esc(c.reason)}">手动剔除</span>` : '';
        guns.forEach((g, gi) => {
          h += `<td class="gun">${esc(g.gun_no)}#</td>`;
          if (gi === 0) {
            // 进货列：手动剔除时显示调整后进列（title 保留原始进货值）
            const eTitle = c.manualCut ? ` title="当月进货 ${fmt(t.E)} L，已按入库核对剔除当天进货 ${fmt(c.cut)} L"` : '';
            const dMan = t.__dMan && t.__Dauto != null && Math.abs((t.D || 0) - t.__Dauto) > 0.004;
            const dTitle = dMan ? ` title="系统自动拆分 ${fmt(t.__Dauto)} L → 手工调整 ${fmt(t.D)} L（组内合计不变）"` : '';
            const dTag = dMan ? `<span class="adj-flag">✎调整</span>` : '';
            h += `<td class="tankval${dMan?' corrected':''}" rowspan="${ng}"${dTitle}>${fmt(t.D)}${dTag}</td><td class="tankval${c.manualCut?' corrected':''}" id="E-${cid}" rowspan="${ng}"${eTitle}>${fmt(c.Eadj)}</td>`
               + `<td class="tankval" rowspan="${ng}">${fmt(t.F||0)}</td><td class="tankval" rowspan="${ng}">${fmt(Gt)}</td>`;
          }
          const wrapTitle = g.__wrapN>0 ? ` title="表盘原值 ${fmt(g.__rawPump)}，补齐 ${g.__wrapN} 位（+${g.__wrapN}×10⁶L）"` : '';
          const wrapTag2 = g.__wrapN>0 ? `<span class="sheet-wrap">↺${g.__wrapN}</span>` : '';
          const warnCls = g.__warn ? ' cell-warn' : '';
          h += `<td>${fmt(g.H)}</td><td class="pm${warnCls}"${wrapTitle}>${fmtP(PUMP_IN?g.I:null)}${wrapTag2}</td><td class="j${warnCls}">${fmtP(gunJ(g))}</td>`;
          if (gi === 0) {
            const kTitle = c.manualCut ? ` title="${esc(c.reason)}"` : '';
            h += `<td class="tankval${c.manualCut?' corrected':''}" id="K-${cid}" rowspan="${ng}"${kTitle}>${fmtP(c.K)}${adjTag}</td>`
               + `<td class="tankval" rowspan="${ng}"><input class="L" value="${fmt(L)}" placeholder="待识别/填" data-key="${key}" data-k="${c.K==null?'':c.K}" oninput="onL(this)"></td>`
               + `<td class="tankval" id="M-${cid}" rowspan="${ng}">${(L!=null&&c.K!=null)?fmt(r2(L-c.K)):'—'}</td>`;
          }
          h += `</tr>`;
        });
      });
      // 小计（用各罐修正后的进列/账面汇总，保持表内自洽）
      const calcs = gts.map(t => ({t, c: tankCalc(side, t)}));
      const sd=gts.reduce((a,t)=>a+(t.D||0),0), se=r2(calcs.reduce((a,x)=>a+x.c.Eadj,0));
      const sf=gts.reduce((a,t)=>a+(t.F||0),0);
      const sg=gts.reduce((a,t)=>a+(t.guns||[]).reduce((x,g)=>x+(g.G||0),0),0);
      const sj=gts.reduce((a,t)=>a+(t.guns||[]).reduce((x,g)=>x+(gunJ(g)||0),0),0);
      const sk=r2(calcs.reduce((a,x)=>a+(x.c.K||0),0));
      const anyCut = calcs.some(x=>x.c.manualCut);
      const haveAllL = gts.every(t => LVALUES[`${side}|${t.tank}`]!=null) && PUMP_IN;
      const sl=haveAllL ? r2(gts.reduce((a,t)=>a+LVALUES[`${side}|${t.tank}`],0)) : null;
      // 油品列由上方 rowspan 覆盖；"小计"跨罐号+枪号两列后，直接接期初库存，不能多插空格列
      h += `<tr><td class="sub" colspan="2">小计</td>
        <td class="sub">${fmt(sd)}</td><td class="sub" id="subE-${si}_${oi}"${anyCut?' title="当月进货已按入库核对手动剔除当天进货"':''}>${fmt(se)}${anyCut?' <span class="adj-flag manual">手动剔除</span>':''}</td><td class="sub">${fmt(sf)}</td><td class="sub">${fmt(sg)}</td>
        <td class="sub"></td><td class="sub"></td><td class="sub">${fmtP(PUMP_IN?sj:null)}</td>
        <td class="sub" id="subK-${si}_${oi}">${fmtP(PUMP_IN?sk:null)}</td><td class="sub" id="subL-${si}_${oi}">${fmtP(sl)}</td><td class="sub" id="subM-${si}_${oi}">${(sl!=null&&PUMP_IN)?fmt(r2(sl-sk)):'—'}</td></tr>`;
    }
    h += `<tr class="sign"><td colspan="13"><div class="sign-row">
        <span class="sign-item"><label>盘点人</label><i></i></span>
        <span class="sign-item"><label>站长</label><i></i></span>
        <span class="sign-item"><label>计量员</label><i></i></span>
        <span class="sign-item"><label>时间</label><i></i></span>
        <span class="sign-item"><label>监督人</label><i></i></span>
      </div></td></tr>`;
    h += `</tbody></table></div>`;
  }
  $('sheetArea').innerHTML = h;
  updateSheetPending();
  renderInboundBar();   // 同步入库核对工具条的计数与按钮状态
  renderDSplitBar();    // 期初拆分调整工具条（仅多罐组）
  if (window.__sheetScroll !== false) $('sheetArea').scrollIntoView({behavior: 'smooth'});
}
// DOM id 编码：非字母数字一律转成 _hex_（中文也编码），否则"西（南）|1#罐"与"东（北）|1#罐"都会变成 _____1__ 而撞 id，
// 导致在页面手填东侧液位仪时 onL 的 getElementById 命中西侧同格，把西侧进货/账面结存改成东侧的值。
function cssId(s) {
  let out = '';
  for (const ch of String(s)) out += /[A-Za-z0-9]/.test(ch) ? ch : '_' + ch.codePointAt(0).toString(16) + '_';
  return out;
}
function onL(el) {
  const key = el.dataset.key;
  const val = el.value.replace(/,/g, '').trim();
  if (!val) { delete LVALUES[key]; }
  else { LVALUES[key] = parseFloat(val) || 0; }
  saveLStore();   // 手填即存本机：刷新/重开浏览器后读数仍在，导入流水后盈亏自动套用
  const ref = TANK_BY_KEY[key];
  if (!ref) return;
  const c = tankCalc(ref.side, ref.t), cid = cssId(key);
  // 进列 / 账面 / 盈亏三格随液位仪实时重算，保持 M=L−K 自洽
  const eEl = document.getElementById('E-' + cid);
  if (eEl) {
    eEl.textContent = fmt(c.Eadj);
    eEl.title = c.manualCut ? `当月进货 ${fmt(ref.t.E)} L，已按入库核对剔除当天进货 ${fmt(c.cut)} L` : '';
  }
  const kEl = document.getElementById('K-' + cid);
  if (kEl) {
    const flag = c.manualCut ? `<span class="adj-flag manual" title="${esc(c.reason)}">手动剔除</span>` : '';
    kEl.innerHTML = fmtP(c.K) + flag;
    kEl.className = 'tankval' + (c.manualCut ? ' corrected' : '');
    kEl.title = c.manualCut ? c.reason : '';
  }
  const m = document.getElementById('M-' + cid);
  if (m) {
    if (c.K == null || LVALUES[key] == null) {
      m.textContent = '—'; m.className = 'tankval';
    } else {
      const v = r2(LVALUES[key] - c.K); m.textContent = fmt(v);
      m.className = 'tankval' + (v < 0 ? ' neg' : '');
    }
  }
  refreshSubtotal(ref.side);
}
// 手填后同步该侧各油品小计，避免小计与本罐修正值脱节
function refreshSubtotal(side) {
  if (!DATA) return;
  const sideKeys = Object.keys(DATA.sides), si = sideKeys.indexOf(side);
  const groups = {}; tanksOf(side).forEach(t => (groups[t.oil] = groups[t.oil] || []).push(t));
  OIL_ORDER.filter(o => groups[o]).forEach((oil, oi) => {
    const gts = groups[oil], calcs = gts.map(t => ({t, c: tankCalc(side, t)}));
    const se = r2(calcs.reduce((a,x)=>a+x.c.Eadj,0));
    const sk = r2(calcs.reduce((a,x)=>a+(x.c.K||0),0));
    const anyCut = calcs.some(x=>x.c.manualCut);
    const haveAllL = gts.every(t => LVALUES[`${side}|${t.tank}`]!=null) && PUMP_IN;
    const sl = haveAllL ? r2(gts.reduce((a,t)=>a+LVALUES[`${side}|${t.tank}`],0)) : null;
    const eEl = document.getElementById(`subE-${si}_${oi}`);
    const kEl = document.getElementById(`subK-${si}_${oi}`);
    const lEl = document.getElementById(`subL-${si}_${oi}`);   // 小计·期末库存（同组的 L 全填齐才显示，否则 —，与盈亏列口径一致）
    const mEl = document.getElementById(`subM-${si}_${oi}`);
    if (eEl) { eEl.innerHTML = fmt(se) + (anyCut?' <span class="adj-flag manual">手动剔除</span>':''); eEl.title = anyCut?'当月进货已按入库核对手动剔除当天进货':''; }
    if (kEl) kEl.textContent = PUMP_IN ? fmtP(sk) : '—';
    if (lEl) lEl.textContent = sl != null ? fmt(sl) : '—';
    if (mEl) mEl.textContent = (sl!=null&&PUMP_IN) ? fmt(r2(sl-sk)) : '—';
  });
}

/* ---------- 快照模式：?snap=nansha-20261217 打开即呈现填好的抽盘表 ----------
   用途：把某次盘点的原始输入（流水末笔泵码/液位仪读数/盘点时刻）固化成 data/snap_*.json，
   打开专用链接即自动选站→注入泵码(走既有倒挂补齐)→落液位仪→四数重算（M=L−K），
   直接得到可打印的抽盘表。不改变正常手动流程；无 snap 参数时行为与原来完全一致。 */
async function loadSnapshot(code) {
  window.__snapMode = true;   // 快照只读：不读写本机 L 缓存，避免与当日正常作业串
  const msg = $('fetchMsg');
  try {
    // 链接里用连字符(nansha-20261217)，文件名用下划线(snap_nansha_20261217.json)，统一归一化
    const fileCode = code.replace(/-/g, '_');
    const r = await fetch('data/snap_' + fileCode + '.json', {signal: AbortSignal.timeout(8000)});
    if (!r.ok) throw new Error('快照文件不存在 HTTP ' + r.status);
    const snap = await r.json();
    if (!STATIC) { const q = await fetch(DATA_URL); STATIC = await q.json(); }
    const station = snap.station;
    if (!STATIC.stations[station]) throw new Error('数据包无此站：' + station);
    const sel = $('station');
    sel.value = station; sel.dispatchEvent(new Event('change'));
    // 载入该站数据（走正常读取链路，保证 meta/sides 完整）
    if (API) { /* 快照模式固定用数据包，避免实时 API 覆盖 */ API = ''; }
    await fetchData();
    if (!DATA) throw new Error('站点数据读取失败');

    // 1) 注入全局盘点时刻（各区拍照时刻不同，锚点取快照设定）
    AUDIT_TIME = snap.audit_time || '';
    FLOW_LAST_TIME = AUDIT_TIME;   // 快照已固化末笔时刻，不标"人工修正"
    FLOW_TIME = AUDIT_TIME;
    const atEl = $('auditTime'); if (atEl) atEl.value = AUDIT_TIME.replace(' ', 'T');

    // 2) 注入流水末笔泵码 → 复用页面既有的 FLOW_PUMPS + 倒挂补齐逻辑
    FLOW_PUMPS = {}; FLOW_SALE_SUMS = {}; FLOW_FILE_NAMES = [];
    FLOW_EXCL = {n:0, vol:0, byNote:{}}; FLOW_SVC_INC = {n:0, vol:0};
    Object.keys(snap.pumps || {}).forEach(k => FLOW_PUMPS[k] = snap.pumps[k]);
    FLOW_CUT_TIME = AUDIT_TIME;
    applyPumpsToData(station);   // 内部完成倒挂补齐、PUMP_IN=true、renderDash/renderTree/genSheet
    // 3) 落液位仪读数
    LVALUES = {};
    Object.keys(snap.L || {}).forEach(k => LVALUES[k] = snap.L[k]);
    STATION_DRAFT[station] = {
      L: JSON.parse(JSON.stringify(LVALUES)),
      EX: Array.from(IN_EXCLUDES),
      AT: AUDIT_TIME
    };
    // 4) 重绘：仪表盘/树/抽盘表/健康条 + 跳到抽盘表
    PUMP_IN = true;
    showDataNote(DATA.meta || {});
    renderDash(); renderTree(); genSheet();
    renderInboundBar();
    if (msg) { msg.className = 'fetch-msg'; msg.textContent = '✅ 已载入快照「' + (snap.title || code) + '」— 抽盘表已填好，可直接打印'; }
    // 顶部提示条
    const banner = $('snapBanner');
    if (banner) {
      banner.style.display = 'block';
      banner.innerHTML = '📌 快照模式：<b>' + esc(snap.title || code) + '</b>　·　盘点时刻 ' + esc(AUDIT_TIME)
        + '　·　损益按四数口径 M=L−K 计算（该快照历史对齐参考值 ' + fmt(snap.expected_loss) + ' L）'
        + '　<a href="' + location.pathname + '" style="color:#3ECF8E;margin-left:10px">退出快照，回到正常操作 →</a>';
    }
    document.title = (snap.title || code) + ' · 成品油抽盘工作台';
    window.__sheetScroll = false;
    setTimeout(() => { const a = $('sheetArea'); if (a) a.scrollIntoView({behavior: 'smooth', block: 'start'}); }, 250);
  } catch (e) {
    if (msg) { msg.className = 'fetch-msg err'; msg.textContent = '⚠ 快照载入失败：' + (e.message || e); }
    console.error(e);
  }
}

// 打印前强制按当前状态重算总览与抽盘表：保证打印预览/纸质与屏幕显示完全一致
window.addEventListener('beforeprint', () => {
  if (!DATA) return;
  // 分开兜底：任一段异常都不能连累抽盘表重算，否则打印出来的会是过时的 DOM（小计期末库存还是 — 等）
  try { renderDash(); } catch (e) {}
  try {
    window.__sheetScroll = false; genSheet(); window.__sheetScroll = true;
  } catch (e) {}
});

/* ---------- 启动 ---------- */
initRecogUrl();
initSidePicker();
initAuditTime();
API = $('apiBase').value.trim();
const _snapCode = new URLSearchParams(location.search).get('snap');
if (_snapCode) {
  ping().then(() => loadSnapshot(_snapCode));
} else {
  ping();
}
