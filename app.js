/* 成品油抽盘工作台 */
const $ = id => document.getElementById(id);
const r2 = x => Math.round((x + 1e-9) * 100) / 100;
const fmt = x => (x == null || isNaN(x)) ? '' : Number(x).toLocaleString('zh-CN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const fmtP = x => (x == null || isNaN(x)) ? '—' : fmt(x);   // 期末待定显示破折号（不冒充 0）
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const OIL_ORDER = ['0#', '92#', '95#'];
let PUMP_IN = false;   // 是否已导入流水（期末泵码已定）；读取阶段 false，期末数据一律留空
let API = '';                      // 可选实时 API（腾讯云/本机）；空=纯 GitHub 数据包模式
let STATIC = null;                 // GitHub 数据包 {generated_at, stations:{站名:{meta,sides}}}
let DATA = null, STATIONS = [], EXPANDED = new Set();
let JUST_OPENED = null;               // 刚展开的节点 → 其子行播放入场动画
const DATA_URL = 'data/pandian_data.json';   // 同仓库相对路径（本地与 Pages 均可用）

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
  // 期初数据的抓数时点（只读快照，不是盘点时刻）；盘点时刻在导入流水后才确定
  const acct = STATIC && STATIC.acct_month ? STATIC.acct_month : '';
  const topAcct = $('topAcctMonth'); if (topAcct) topAcctMonth.textContent = acct || '—';
  const day = m.snapshot_day != null ? m.snapshot_day : (STATIC && STATIC.snapshot_day);
  const base = (acct && day != null) ? `${acct} 会计月 · ${day} 日` : '';
  const gen = STATIC && STATIC.generated_at ? `　期初数据抓取于 ${STATIC.generated_at}` : '';
  const warn = m.data_note ? `<span style="color:#FF6B6B">　⚠ ${esc(m.data_note)}</span>` : '';
  // 盘点时刻：仅当已导入流水且有流水末笔时刻才显示真实值
  const havePump = PUMP_IN && FLOW_TIME && FLOW_TIME !== '上传时刻' && FLOW_TIME !== '预处理时刻';
  const moment = havePump
    ? `　·　盘点时刻 <b style="color:#3ECF8E">${esc(FLOW_TIME)}</b>（取自流水末笔）`
    : `　·　盘点时刻 <b style="color:#8892A6">待导入流水后确定</b>`;
  $('dataNoteText').innerHTML = `会计月 <b style="color:#FFA11B">${esc(acct || '—')}</b>　·　期初基准 <b style="color:#FFA11B">${esc(base)}</b>${gen}${moment}${warn}`;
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
  DATA = JSON.parse(JSON.stringify(snap));
  DATA.meta.station_name = station;
  msg.className = 'fetch-msg ok';
  msg.textContent = `✅ 已读取 ${station} · ${DATA.meta.data_note || '数据正常'}`;
  afterLoad();
}
function afterLoad() {
  EXPANDED.clear();
  LVALUES = {};
  // 换站 / 重读：清空期末相关状态，回到"只有期初数据"的干净起点
  PUMP_IN = false;
  FLOW_PUMPS = {}; FLOW_TIME = '';
  PHOTOS = []; RECOG = [];
  PHOTO_SIDE = '东（北）';
  const sp = $('sidePicker');
  if (sp) {
    sp.querySelectorAll('.sp-btn').forEach(b => b.classList.toggle('active', b.dataset.side === PHOTO_SIDE));
  }
  // 抹掉数据包自带的期末泵码快照——读取阶段期末一律为空，只能由导入流水产生
  for (const side of Object.keys(DATA.sides)) {
    for (const t of tanksOf(side)) { for (const g of (t.guns || [])) { g.I = null; } }
  }
  const fr = $('flowResult'); if (fr) fr.style.display = 'none';
  const rr = $('recogResult'); if (rr) rr.style.display = 'none';
  const pg = $('photoGrid'); if (pg) pg.innerHTML = '';
  const fl = $('flowList'); if (fl) fl.innerHTML = '';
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
function gunJ(g) { return (PUMP_IN && g.I != null) ? r2(g.I - (g.H || 0)) : null; }
function tankK(t) {
  if (!PUMP_IN) return null;
  let j = 0, gg = 0;
  (t.guns || []).forEach(g => { j += gunJ(g) || 0; gg += (g.G || 0); });
  return r2((t.D || 0) + (t.E || 0) + (t.F || 0) + gg - j);
}
function sumAll() {
  let D = 0, E = 0, F = 0, G = 0, J = 0, K = 0, guns = 0, tanks = 0;
  for (const side of Object.keys(DATA.sides)) {
    for (const t of tanksOf(side)) {
      tanks++;
      D += t.D || 0; E += t.E || 0; F += t.F || 0;
      (t.guns || []).forEach(g => { G += g.G || 0; J += gunJ(g) || 0; guns++; });
      K += tankK(t) || 0;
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
    const zi = side.includes('西') || side.includes('南') ? '西（南）区' : '东（北）区';
    const sk = r2(tanks.reduce((a,t)=>a+(tankK(t)||0),0));
    const ng = tanks.reduce((a,t)=>a+(t.guns||[]).length,0);
    h += `<div class="zone-block"><div class="zone-title"><span>${esc(zi)}</span><span class="zone-sum">${tanks.length} 罐 · ${ng} 枪 · 账面 ${fmtP(PUMP_IN?sk:null)} L</span></div>`;
    h += '<div class="tank-cards">';
    // 按油品顺序，每个罐一张卡
    const groups = {}; tanks.forEach(t => (groups[t.oil] = groups[t.oil] || []).push(t));
    OIL_ORDER.filter(o => groups[o]).forEach(oil => {
      groups[oil].forEach(t => {
        const K = tankK(t);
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
            h += `<div class="gun-item"><span class="gun-no">${esc(g.gun_no)}# 枪</span>
              <span class="gun-j">走字 <b>${fmtP(gunJ(g))}</b> L</span>
              <span class="gun-pm">期初 ${fmt(g.H)} → 期末 ${fmtP(PUMP_IN?g.I:null)}</span></div>`;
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
/* ---------- 流水处理：按上传时刻取每枪最后一笔泵码 ---------- */
// 流水列：A订单时间(0) F枪号(5) H泵码(7) U结算账户/站名(20)
let FLOW_PUMPS = {};   // "区|枪号" -> 泵码（来自流水末笔）
let FLOW_TIME = '';    // 盘点时刻（文件末笔时间，即上传时刻）
// 站名 -> 页面站名的模糊匹配 + 东西/南北区判定
function matchFlowStation(account, curStation) {
  if (!account) return null;
  const a = account.replace(/\s/g,'');
  // 页面站名可能是 "南沙" "天汉水城"，流水里是 "南沙停车区加油站(北站)" "天汉水城西加油站"
  if (!a.includes(curStation)) return null;
  // 分区：优先看括号里的 东/西/南/北，其次直接看站名里的方位字
  let side = null;
  if (/北站|\)北|\(北|加油站北/.test(a) || /北站/.test(a)) side = '东（北）';
  else if (/南站|\)南|\(南|加油站南/.test(a)) side = '西（南）';
  else if (/东站|东服务区|加油站东|\(东\)/.test(a)) side = '东（北）';
  else if (/西站|西服务区|加油站西|\(西\)/.test(a)) side = '西（南）';
  return side;
}
function parseFlowWorkbook(wb, curStation) {
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, {header:1, raw:false, defval:''});
  const pumps = {};   // "区|N号枪" -> {v, t}
  let lastTime = '';
  // 找表头行（含"枪号""泵码"）
  let head = 1;
  for (let i=0;i<Math.min(rows.length,6);i++){
    const r=rows[i]||[];
    if (r.some(x=>String(x).trim()==='枪号') && r.some(x=>String(x).trim()==='泵码')) { head=i; break; }
  }
  const hdr=(rows[head]||[]).map(x=>String(x).trim());
  const cTime=hdr.indexOf('订单时间'), cGun=hdr.indexOf('枪号'),
        cPump=hdr.indexOf('泵码'), cAcct=hdr.findIndex(x=>x.includes('结算账户')||x.includes('站'));
  if (cGun<0||cPump<0) throw new Error('流水缺少「枪号」或「泵码」列');
  for (let i=head+1;i<rows.length;i++){
    const r=rows[i]; if(!r||r.length<=cPump) continue;
    const acct=String(r[cAcct]||''), side=matchFlowStation(acct,curStation);
    if(!side) continue;
    const gun=String(r[cGun]||'').trim().replace(/\s/g,'');
    const pump=parseFloat(String(r[cPump]||'').replace(/,/g,''));
    if(!gun||!isFinite(pump)) continue;
    const t=cTime>=0?String(r[cTime]||'').trim():'';
    if(t && t>lastTime && /^\d{4}-\d\d-\d\d/.test(t)) lastTime=t;
    const key=side+'|'+gun;
    // 累计泵码：取最大值即最后一笔（也兼容时间比较）
    if(!pumps[key] || pump>pumps[key].v || (t && t>pumps[key].t)) pumps[key]={v:pump,t};
  }
  return {pumps, lastTime};
}
async function handleFlowFiles(files) {
  if (!DATA) { alert('请先读取抽盘数据（步骤 01）'); return; }
  const list = $('flowList'), box = $('flowResult');
  const ok = [...files].filter(f => /\.(xlsx|xls|csv|json)$/i.test(f.name));
  if (!ok.length) { alert('请选择消费记录流水或预处理 JSON（.xlsx .xls .csv .json）'); return; }
  const station = DATA.meta.station_name || DATA.meta.station || '';
  const f = ok[0];
  list.innerHTML += `<div class="file-item">📄 ${esc(f.name)} <span style="color:#FFA11B">解析中…</span></div>`;
  try {
    // 分支一：预处理小软件导出的 JSON（大文件走这条）
    if (/\.json$/i.test(f.name)) {
      const j = JSON.parse(await f.text());
      if (j.kind !== 'pandian_pump' || !j.pumps) throw new Error('不是有效的泵码预处理 JSON');
      FLOW_PUMPS = {};
      Object.keys(j.pumps).forEach(sd => {
        Object.keys(j.pumps[sd]).forEach(gun => { FLOW_PUMPS[sd+'|'+gun] = j.pumps[sd][gun]; });
      });
      FLOW_TIME = j.cut_time || '预处理时刻';
      applyPumpsToData(station);
      return;
    }
    // 分支二：浏览器直接解析流水（12MB 内）
    if (f.size > 12 * 1024 * 1024) {
      list.innerHTML = `<div class="file-item">❌ ${esc(f.name)} 超过 12MB，浏览器会卡死。请先用「流水预处理.bat」小软件处理成 JSON 再拖入。</div>`;
      return;
    }
    const buf = await f.arrayBuffer();
    const wb = XLSX.read(buf, {type:'array', cellDates:false, dense:true});
    const {pumps, lastTime} = parseFlowWorkbook(wb, station);
    if (!Object.keys(pumps).length) throw new Error('流水中未找到本站（'+station+'）的枪号记录，请确认流水对应本站');
    FLOW_PUMPS = {}; Object.keys(pumps).forEach(k => FLOW_PUMPS[k]=pumps[k].v);
    FLOW_TIME = lastTime || '上传时刻';
    applyPumpsToData(station);
  } catch (er) {
    list.innerHTML = `<div class="file-item">❌ ${esc(f.name)} 解析失败：${esc(er.message||er)}</div>`;
  }
}
function applyPumpsToData(station) {
  const list = $('flowList'), box = $('flowResult');
  // 覆盖每支枪的期末泵码 I；无交易的枪 = 期初（枪出0）
    let updated=0, noFlow=0, total=0, mismatched=0;
    for (const side of Object.keys(DATA.sides)) {
      for (const t of tanksOf(side)) {
        for (const g of (t.guns||[])) {
          total++;
          const key = side+'|'+(String(g.gun_no).trim()+'号枪');
          const v = FLOW_PUMPS[key];
          // 周期校验：末笔泵码若小于期初泵码，说明流水与当前会计月不匹配（如拿11月流水配12月数据）
          if (v != null && v + 0.01 < (g.H || 0)) {
            mismatched++;
            g.__mismatch = true;
            g.I = null;  // 周期不符：保持空，绝不用快照/期初冒充
            continue;
          }
          if (v != null) { g.I = v; g.__fromFlow = true; updated++; }
          else { g.I = g.H; g.__fromFlow = false; noFlow++; }  // 无交易=期初，枪出0
        }
      }
    }
    box.style.display='block';
    box.innerHTML = `<div class="fr-head">✅ 已按流水取泵码 · 盘点时刻 <b>${esc(FLOW_TIME)}</b></div>
      <div class="fr-row"><span>流水覆盖的枪</span><b>${updated}</b></div>
      <div class="fr-row"><span>无交易（枪出按 0）</span><b>${noFlow}</b></div>
      <div class="fr-row"><span>本站枪总数</span><b>${total}</b></div>
      ${mismatched ? `<div class="fr-row" style="color:#FF6B6B"><span>⚠ 周期不符（已跳过）</span><b>${mismatched}</b></div>` : ''}
      <div class="fr-note">${mismatched ? '⚠ 有枪的流水泵码小于期初泵码——流水月份与当前会计月不符，这些枪已保留原值。请导入与当前会计月对应的流水。' : '期末泵码已更新，枪出 / 账面结存 / 盈亏已重算；下方抽盘表同步刷新。'}</div>`;
    list.innerHTML = `<div class="file-item">📄 ${esc(FLOW_TIME==='上传时刻'?'流水':'预处理 JSON')} <span style="color:#3ECF8E">✓ 已取泵码</span></div>`;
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
let RECOG = [];             // [{tank, liters}]
/* 罐号归一化：只取数字。模型常返回 "SOUTH TANK 1" / "北1#罐" 这类写法 */
const tankNum = s => { const m = String(s || '').match(/\d+/); return m ? m[0] : ''; };
const tankKey = tankNum;
function recogSide(s) {
  const x = String(s || '').toLowerCase();
  if (/south|west|南|西/.test(x)) return '西（南）';
  if (/north|east|北|东/.test(x)) return '东（北）';
  return '';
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
      (j.tanks || []).forEach(t => RECOG.push({...t, side: p.side || ''}));
      // 云函数拦截的"标准体积"罐：记下来，末尾提醒用户改用正确字段的照片
      if (j.rejected && j.rejected.length) (window.__rejected || (window.__rejected = [])).push(...j.rejected);
      // 云函数双通道：主通道挂了自动切智谱，只在真的切换时给用户一句提示
      if (j.provider === 'fallback') window.__providerFallback = true;
    }
    renderRecog();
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
  const cur = DATA ? new Set([...tanksOfSideAll()].map(t => tankKey(t.tank))) : null;
  rows.innerHTML = RECOG.map((t, i) => {
    const hit = !cur || cur.has(tankKey(t.tank));
    const sd = t.side || '';
    const sdLabel = sd === '东（北）' ? '东/北' : sd === '西（南）' ? '西/南' : '未标';
    const sdCls = sd === '东（北）' ? 'east' : sd === '西（南）' ? 'west' : 'none';
    const field = t.field ? `<span class="recog-field" title="AI 实际取值的字段名">${esc(t.field)}</span>` : '';
    return `<div class="recog-row">
      <button type="button" class="recog-side ${sdCls}" data-i="${i}" title="点击切换该罐方向">${sdLabel}</button>
      <span class="rt">${esc(t.tank)}${field}${hit ? '' : ' <span class="miss">未匹配本站罐号，请核对</span>'}</span>
      <input value="${t.liters}" data-i="${i}" oninput="RECOG[${i}].liters=parseFloat(this.value)||0"></div>`;
  }).join('');
  rows.querySelectorAll('.recog-side').forEach(b => {
    b.onclick = () => {
      const t = RECOG[Number(b.dataset.i)];
      t.side = t.side === '东（北）' ? '西（南）' : '东（北）';
      renderRecog();
    };
  });
}
function* tanksOfSideAll() { if (DATA) for (const s of Object.keys(DATA.sides)) yield* tanksOf(s); }
$('btnRecog').addEventListener('click', aiRecog);
$('btnApplyL').addEventListener('click', () => {
  if (!DATA) { alert('请先导入站点数据'); return; }
  let applied = 0;
  // 分流优先级：①照片/结果标记的方向（最可靠）→ ②识别罐号里的方位词 → ③无方向才填两侧
  const bySide = { '西（南）': {}, '东（北）': {} }, byNoSide = {};
  let tagged = 0, guessed = 0;
  RECOG.forEach(t => {
    const num = tankNum(t.tank); if (!num) return;
    const side = t.side || recogSide(t.tank);
    if (side) {
      bySide[side][num] = t.liters;
      if (t.side) tagged++; else guessed++;
    } else byNoSide[num] = t.liters;
  });
  for (const side of Object.keys(DATA.sides)) {
    for (const t of tanksOf(side)) {
      const num = tankNum(t.tank);
      const v = bySide[side][num] != null ? bySide[side][num] : byNoSide[num];
      if (v != null) { LVALUES[`${side}|${t.tank}`] = v; applied++; }
    }
  }
  if (!applied) { alert('识别罐号与本站罐号无一匹配，请核对'); return; }
  $('recogResult').style.display = 'none';
  if ($('sheetArea').style.display !== 'none') genSheet(); else genSheet();
  const ok = $('fetchMsg');
  const anyNoSide = Object.keys(byNoSide).length > 0;
  ok.className = 'fetch-msg ' + (guessed || anyNoSide ? 'err' : 'ok');
  ok.textContent = `✅ 已填入 ${applied} 个罐的期末库存：按照片方向精确定位 ${tagged} 个`
    + (guessed ? `，靠罐号文字推断 ${guessed} 个（请核对方向）` : '')
    + (anyNoSide ? `；另有 ${Object.keys(byNoSide).length} 个罐号无方向，已填两侧，请人工核对` : '')
    + `。M 盈亏已重算。`;
});
async function loadUploads() {
  // 预留：读取已上传清单（流水/照片）用于本次抽盘关联
}

/* ---------- 生成抽盘表（罐级合并，可打印） ---------- */
let LVALUES = {};   // side|tank -> L
function genSheet() {
  if (!DATA) return;
  $('sheetArea').style.display = 'block';
  let h = '';
  for (const side of Object.keys(DATA.sides)) {
    const zi = side.includes('西') || side.includes('南') ? '西' : '东';
    const m = DATA.meta, st = m.station_name || m.station || '';
    const acct = STATIC && STATIC.acct_month ? STATIC.acct_month : '';
    const titleTime = PUMP_IN && FLOW_TIME && FLOW_TIME !== '上传时刻' && FLOW_TIME !== '预处理时刻'
      ? `盘点时刻 ${FLOW_TIME}` : `会计月 ${acct} · 期初数据`;
    h += `<div class="psheet"><h2>${esc(st)}加油站经营数据抽盘表（${zi}区）</h2>
      <div class="sub">单位名称：陕西高速延长石油有限责任公司　　${esc(titleTime)}　　盘点时刻以导入流水为准</div>
      <table class="ptable"><colgroup><col class="a"><col class="b"><col class="c">${'<col>'.repeat(10)}</colgroup>
      <thead><tr><th rowspan="2">油品</th><th rowspan="2">罐号</th><th rowspan="2">枪号</th>
        <th>期初库存</th><th>进货</th><th>调拨</th><th>回罐</th><th class="grp" colspan="3">泵码数（L）</th>
        <th>账面结存</th><th>期末库存</th><th>盈亏</th></tr>
      <tr><th>L</th><th>L</th><th>L</th><th>L</th><th>期初</th><th>期末</th><th>枪出</th><th>L</th><th>L</th><th>L</th></tr></thead><tbody>`;

    const groups = {};
    tanksOf(side).forEach(t => (groups[t.oil] = groups[t.oil] || []).push(t));
    for (const oil of OIL_ORDER.filter(o => groups[o])) {
      const gts = groups[oil];
      const rows = gts.reduce((a,t)=>a+(t.guns||[]).length,0);
      h += `<tr><td class="oil" rowspan="${rows+1}">${oil}</td>`;
      gts.forEach((t, ti) => {
        const guns = t.guns || [], ng = guns.length, key = `${side}|${t.tank}`;
        h += `<td class="tank" rowspan="${ng}">${esc(t.tank)}</td>`;  // 每罐都要罐号格
        const K = tankK(t), Gt = r2(guns.reduce((a,g)=>a+(g.G||0),0));
        const L = LVALUES[key] != null ? LVALUES[key] : null;   // 期末库存默认空，等识别/手填，不预填账面
        guns.forEach((g, gi) => {
          h += `<td class="gun">${esc(g.gun_no)}#</td>`;
          if (gi === 0) {
            h += `<td class="tankval" rowspan="${ng}">${fmt(t.D)}</td><td class="tankval" rowspan="${ng}">${fmt(t.E)}</td>`
               + `<td class="tankval" rowspan="${ng}">${fmt(t.F||0)}</td><td class="tankval" rowspan="${ng}">${fmt(Gt)}</td>`;
          }
          h += `<td>${fmt(g.H)}</td><td>${fmtP(PUMP_IN?g.I:null)}</td><td>${fmtP(gunJ(g))}</td>`;
          if (gi === 0) {
            h += `<td class="tankval" rowspan="${ng}">${fmtP(K)}</td>`
               + `<td class="tankval" rowspan="${ng}"><input class="L" value="${fmt(L)}" placeholder="待识别/填" data-key="${key}" data-k="${K==null?'':K}" oninput="onL(this)"></td>`
               + `<td class="tankval" id="M-${cssId(key)}" rowspan="${ng}">${(L!=null&&K!=null)?fmt(r2(L-K)):'—'}</td>`;
          }
          h += `</tr>`;
        });
      });
      // 小计
      const sd=gts.reduce((a,t)=>a+(t.D||0),0), se=gts.reduce((a,t)=>a+(t.E||0),0);
      const sf=gts.reduce((a,t)=>a+(t.F||0),0);
      const sg=gts.reduce((a,t)=>a+(t.guns||[]).reduce((x,g)=>x+(g.G||0),0),0);
      const sj=gts.reduce((a,t)=>a+(t.guns||[]).reduce((x,g)=>x+(gunJ(g)||0),0),0);
      const sk=r2(sd+se+sf+sg-sj);
      const haveAllL = gts.every(t => LVALUES[`${side}|${t.tank}`]!=null) && PUMP_IN;
      const sl=haveAllL ? r2(gts.reduce((a,t)=>a+LVALUES[`${side}|${t.tank}`],0)) : null;
      // 油品列由上方 rowspan 覆盖；"小计"跨罐号+枪号两列后，直接接期初库存，不能多插空格列
      h += `<tr><td class="sub" colspan="2">小计</td>
        <td class="sub">${fmt(sd)}</td><td class="sub">${fmt(se)}</td><td class="sub">${fmt(sf)}</td><td class="sub">${fmt(sg)}</td>
        <td class="sub"></td><td class="sub"></td><td class="sub">${fmtP(PUMP_IN?sj:null)}</td>
        <td class="sub">${fmtP(PUMP_IN?sk:null)}</td><td class="sub">${fmtP(sl)}</td><td class="sub">${(sl!=null&&PUMP_IN)?fmt(r2(sl-sk)):'—'}</td></tr>`;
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
  if (window.__sheetScroll !== false) $('sheetArea').scrollIntoView({behavior: 'smooth'});
}
function cssId(s) { return s.replace(/[^A-Za-z0-9]/g, '_'); }
function onL(el) {
  const key = el.dataset.key, Kraw = el.dataset.k;
  const val = el.value.replace(/,/g, '').trim();
  if (!val) { delete LVALUES[key]; }
  else { LVALUES[key] = parseFloat(val) || 0; }
  const m = document.getElementById('M-' + cssId(key));
  if (m) {
    if (Kraw === '' || !isFinite(Number(Kraw)) || LVALUES[key] == null) {
      m.textContent = '—'; m.className = 'tankval';
    } else {
      const v = r2(LVALUES[key] - Number(Kraw)); m.textContent = fmt(v);
      m.className = 'tankval' + (v < 0 ? ' neg' : '');
    }
  }
}

/* ---------- 启动 ---------- */
initRecogUrl();
initSidePicker();
API = $('apiBase').value.trim();
ping();
