/* 成品油抽盘工作台 */
const $ = id => document.getElementById(id);
const r2 = x => Math.round((x + 1e-9) * 100) / 100;
const fmt = x => (x == null || isNaN(x)) ? '' : Number(x).toLocaleString('zh-CN', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
const OIL_ORDER = ['0#', '92#', '95#'];
let API = '';                      // 可选实时 API（腾讯云/本机）；空=纯 GitHub 数据包模式
let STATIC = null;                 // GitHub 数据包 {generated_at, stations:{站名:{meta,sides}}}
let DATA = null, STATIONS = [], EXPANDED = new Set();
let JUST_OPENED = null;               // 刚展开的节点 → 其子行播放入场动画
const DATA_URL = 'data/pandian_data.json';   // 同仓库相对路径（本地与 Pages 均可用）

/* ---------- 初始化 ---------- */
function initMonths() {
  const sel = $('acctMonth');
  sel.innerHTML = '';
  // 会计月标签=止月。给最近 6 个月 + 当前
  const now = new Date(2026, 11, 10);
  for (let i = 0; i < 6; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const v = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    sel.innerHTML += `<option value="${v}">${v} 会计月（${d.getFullYear()}-${String(d.getMonth()).padStart(2,'0')}-26 起）</option>`;
  }
}
async function ping() {
  const dot = $('apiDot'), st = $('apiState');
  // 1) 优先检测可选 API
  if (API) {
    dot.className = 'api-dot'; st.textContent = '检测 API…';
    try {
      const r = await fetch(API + '/api/stations', {signal: AbortSignal.timeout(4000)});
      const j = await r.json();
      if (j.stations) {
        dot.className = 'api-dot on'; st.textContent = `实时API · ${j.stations.length} 站`;
        STATIONS = j.stations.map(s => s.name);
        fillStationSel();
        return 'api';
      }
    } catch (e) { /* 落入静态包 */ }
  }
  // 2) GitHub 数据包模式
  dot.className = 'api-dot'; st.textContent = '读取 GitHub 数据包…';
  try {
    const r = await fetch(DATA_URL, {signal: AbortSignal.timeout(8000)});
    if (!r.ok) throw new Error('HTTP ' + r.status);
    STATIC = await r.json();
    const names = Object.keys(STATIC.stations || {});
    if (!names.length) throw new Error('数据包为空');
    STATIONS = names;
    fillStationSel();
    dot.className = 'api-dot on';
    st.textContent = `数据包 · ${names.length} 站 · ${STATIC.generated_at || ''} 抓取`;
    return 'static';
  } catch (e) {
    dot.className = 'api-dot off'; st.textContent = '无数据源（数据包缺失且 API 未配置）';
    return null;
  }
}
function fillStationSel() {
  const sel = $('station');
  sel.innerHTML = STATIONS.map(n => `<option value="${esc(n)}">${esc(n)}</option>`).join('');
  if (STATIONS.length) sel.value = STATIONS[0];
}
$('apiBase').addEventListener('change', e => { API = e.target.value.replace(/\/$/, '').trim(); ping(); });

/* 从日期算会计日号：26→26 … 31→31，1→1 … 25→25 */
function acctDay(dateStr) {
  const d = new Date(dateStr + 'T00:00:00');
  return d.getDate();
}

/* ---------- 导入数据 ---------- */
async function fetchData() {
  const station = $('station').value;
  const date = $('pandianDate').value;
  const time = $('pandianTime').value;
  const day = acctDay(date);
  const msg = $('fetchMsg');
  if (!station) { msg.className = 'fetch-msg err'; msg.textContent = '请先选择油站'; return; }

  // 模式一：实时 API（腾讯云/本机，可选）
  if (API) {
    msg.className = 'fetch-msg'; msg.textContent = `正在通过 API 从金山调取 ${station}（日号 ${day}）…`;
    try {
      const r = await fetch(API + '/api/fetch', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({station, day, hh: time.split(':')[0], mm: time.split(':')[1]})
      });
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      if (!j.ok || !j.data) throw new Error(j.detail || '返回数据为空');
      DATA = j.data;
      DATA.meta.snapshot = `${date} ${time}`;
      DATA.meta.station_name = station;
      msg.className = 'fetch-msg ok';
      msg.textContent = `✅ 已导入 ${station} · ${DATA.meta.data_note || '数据正常'}（实时）`;
      afterLoad();
      return;
    } catch (e) {
      msg.className = 'fetch-msg err';
      msg.textContent = '❌ API 导入失败：' + (e.message || '') + '，回退数据包…';
    }
  }

  // 模式二：GitHub 数据包（主通道）
  if (!STATIC) { try { const r = await fetch(DATA_URL); STATIC = await r.json(); } catch (e) {} }
  const snap = STATIC && STATIC.stations && STATIC.stations[station];
  if (!snap) {
    msg.className = 'fetch-msg err';
    msg.textContent = `❌ 数据包中没有「${station}」。等下一次脚本抓取推送，或在上方填 API 地址实时拉取。`;
    return;
  }
  DATA = JSON.parse(JSON.stringify(snap));
  DATA.meta.snapshot = DATA.meta.snapshot || `${date} ${time}`;
  DATA.meta.station_name = station;
  msg.className = 'fetch-msg ok';
  msg.textContent = `✅ 已导入 ${station} · ${DATA.meta.data_note || '数据正常'}（数据包 ${STATIC.generated_at || ''}）`;
  afterLoad();
}
function afterLoad() {
  EXPANDED.clear();
  renderDash();
  loadUploads();
}
$('btnFetch').addEventListener('click', fetchData);

/* ---------- 汇总 ---------- */
function tanksOf(side) { return Array.isArray(DATA.sides[side]) ? DATA.sides[side] : []; }
function gunJ(g) { return r2((g.I || 0) - (g.H || 0)); }
function tankK(t) {
  let j = 0, gg = 0;
  (t.guns || []).forEach(g => { j += gunJ(g); gg += (g.G || 0); });
  return r2((t.D || 0) + (t.E || 0) + (t.F || 0) + gg - j);
}
function sumAll() {
  let D = 0, E = 0, F = 0, G = 0, J = 0, K = 0, guns = 0, tanks = 0;
  for (const side of Object.keys(DATA.sides)) {
    for (const t of tanksOf(side)) {
      tanks++;
      D += t.D || 0; E += t.E || 0; F += t.F || 0;
      (t.guns || []).forEach(g => { G += g.G || 0; J += gunJ(g); guns++; });
      K += tankK(t);
    }
  }
  return {D: r2(D), E: r2(E), F: r2(F), G: r2(G), J: r2(J), K: r2(K), guns, tanks};
}

/* ---------- 仪表盘 ---------- */
function renderDash() {
  $('empty').style.display = 'none';
  $('dash').style.display = 'block';
  $('sheetArea').style.display = 'none';
  const m = DATA.meta, s = sumAll();
  const st = DATA.meta.station_name || m.station || '—';
  $('dashTitle').textContent = `${st} · 抽盘数据总览`;
  $('dashSub').innerHTML = `抽盘时点 ${esc(m.snapshot || '')}　·　${m.data_note ? '<span style="color:#B3261E">⚠'+esc(m.data_note)+'</span>' : '数据正常'}　·　点击 <b>▸</b> 下钻到油品 / 罐 / 枪`;
  $('kpis').innerHTML = `
    <div class="kpi"><div class="k">油罐数</div><div class="v">${s.tanks}</div></div>
    <div class="kpi"><div class="k">枪数</div><div class="v">${s.guns}</div></div>
    <div class="kpi"><div class="k">期初库存 L</div><div class="v">${fmt(s.D)}</div></div>
    <div class="kpi"><div class="k">本月进货 L</div><div class="v">${fmt(s.E)}</div></div>
    <div class="kpi"><div class="k">回罐 L</div><div class="v">${fmt(s.G)}</div></div>
    <div class="kpi"><div class="k">枪出数 L</div><div class="v">${fmt(s.J)}</div></div>
    <div class="kpi"><div class="k">账面结存 L</div><div class="v">${fmt(s.K)}</div></div>`;
  renderTree();
}

function renderTree() {
  const sides = Object.keys(DATA.sides);
  let h = `<thead><tr><th>层级 / 位置</th><th>期初D</th><th>进货E</th><th>回罐G</th><th>枪出J</th><th>账面K</th><th>枪数</th></tr></thead><tbody>`;
  let enterSeq = 0;                       // 子行错峰淡入延迟序号
  const enterCls = (parentKey) => {
    if (JUST_OPENED && parentKey === JUST_OPENED) {
      const d = Math.min(enterSeq++, 9) * 18;
      return ` enter" style="animation-delay:${d}ms`;
    }
    return '';
  };
  sides.forEach((side, si) => {
    const tanks = tanksOf(side);
    const sd = tanks.reduce((a,t)=>a+(t.D||0),0), se = tanks.reduce((a,t)=>a+(t.E||0),0);
    const sg = tanks.reduce((a,t)=>a+(t.guns||[]).reduce((x,g)=>x+(g.G||0),0),0);
    const sj = tanks.reduce((a,t)=>a+(t.guns||[]).reduce((x,g)=>x+gunJ(g),0),0);
    const sk = tanks.reduce((a,t)=>a+tankK(t),0);
    const ng = tanks.reduce((a,t)=>a+(t.guns||[]).length,0);
    const sk1 = `side:${side}`;
    h += `<tr class="lv1"><td><span class="tog ${EXPANDED.has(sk1)?'open':''}" data-k="${sk1}">▸</span> ${esc(side)}区</td>
      <td>${fmt(sd)}</td><td>${fmt(se)}</td><td>${fmt(sg)}</td><td>${fmt(sj)}</td><td>${fmt(sk)}</td><td>${ng}</td></tr>`;
    if (!EXPANDED.has(sk1)) return;

    // 按油品分组
    const groups = {};
    tanks.forEach(t => (groups[t.oil] = groups[t.oil] || []).push(t));
    OIL_ORDER.filter(o => groups[o]).forEach(oil => {
      const gts = groups[oil];
      const od = gts.reduce((a,t)=>a+(t.D||0),0), oe = gts.reduce((a,t)=>a+(t.E||0),0);
      const og = gts.reduce((a,t)=>a+(t.guns||[]).reduce((x,g)=>x+(g.G||0),0),0);
      const oj = gts.reduce((a,t)=>a+(t.guns||[]).reduce((x,g)=>x+gunJ(g),0),0);
      const ok = gts.reduce((a,t)=>a+tankK(t),0);
      const ong = gts.reduce((a,t)=>a+(t.guns||[]).length,0);
      const sk2 = `${sk1}|oil:${oil}`;
      h += `<tr class="lv2${enterCls(sk1)}"><td style="padding-left:26px"><span class="tog ${EXPANDED.has(sk2)?'open':''}" data-k="${sk2}">▸</span> ${esc(oil)}</td>
        <td>${fmt(od)}</td><td>${fmt(oe)}</td><td>${fmt(og)}</td><td>${fmt(oj)}</td><td>${fmt(ok)}</td><td>${ong}</td></tr>`;
      if (!EXPANDED.has(sk2)) return;

      gts.forEach(t => {
        const tg = (t.guns||[]).reduce((x,g)=>x+(g.G||0),0);
        const tj = (t.guns||[]).reduce((x,g)=>x+gunJ(g),0);
        const sk3 = `${sk2}|tank:${t.tank}`;
        h += `<tr class="lv3${enterCls(sk2)}"><td style="padding-left:48px"><span class="tog ${EXPANDED.has(sk3)?'open':''}" data-k="${sk3}">▸</span> ${esc(t.tank)}</td>
          <td>${fmt(t.D)}</td><td>${fmt(t.E)}</td><td>${fmt(tg)}</td><td>${fmt(tj)}</td><td>${fmt(tankK(t))}</td><td>${(t.guns||[]).length}</td></tr>`;
        if (!EXPANDED.has(sk3)) return;
        (t.guns||[]).forEach(g => {
          h += `<tr class="lv3${enterCls(sk3)}"><td style="padding-left:74px;color:#5A6B80">${esc(g.gun_no)}# 枪</td>
            <td>—</td><td>—</td><td>${fmt(g.G)}</td><td>${fmt(gunJ(g))}</td>
            <td style="font-size:10px;color:#5A6B80">期初 ${fmt(g.H)} → 期末 ${fmt(g.I)}</td><td>1</td></tr>`;
        });
      });
    });
  });
  JUST_OPENED = null;
  $('tree').innerHTML = h + '</tbody>';
  document.querySelectorAll('.tree .tog').forEach(el => {
    el.onclick = () => {
      const k = el.dataset.k;
      JUST_OPENED = EXPANDED.has(k) ? null : k;   // 仅"展开"才播放入场动画
      EXPANDED.has(k) ? EXPANDED.delete(k) : EXPANDED.add(k);
      renderTree();
    };
  });
}
function expandAll() {
  EXPANDED.clear();
  for (const side of Object.keys(DATA.sides)) {
    const k1 = `side:${side}`; EXPANDED.add(k1);
    const groups = {}; tanksOf(side).forEach(t => (groups[t.oil] = groups[t.oil] || []).push(t));
    for (const o of Object.keys(groups)) {
      const k2 = `${k1}|oil:${o}`; EXPANDED.add(k2);
      groups[o].forEach(t => EXPANDED.add(`${k2}|tank:${t.tank}`));
    }
  }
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
/* 流水处理 */
async function handleFlowFiles(files) {
  const list = $('flowList');
  const ok = [...files].filter(f => /\.(xlsx|xls|csv)$/i.test(f.name));
  if (!ok.length) { alert('请选择 Excel / CSV 流水文件（.xlsx .xls .csv）'); return; }
  for (const f of ok) {
    try {
      const j = await uploadFile(f, 'flow');
      if (j.local) list.innerHTML += `<div class="file-item">📄 ${esc(f.name)} <span style="color:#C77E12">本地暂存（未配归档地址）</span></div>`;
      else list.innerHTML += `<div class="file-item">📄 ${esc(f.name)} <a href="${j.url}" target="_blank">打开</a></div>`;
    } catch (er) { list.innerHTML += `<div class="file-item">❌ ${esc(f.name)} 上传失败</div>`; }
  }
}
/* 照片处理 */
async function handlePhotoFiles(files) {
  const grid = $('photoGrid');
  const ok = [...files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|bmp|heic)$/i.test(f.name));
  if (!ok.length) { alert('请选择图片文件（jpg / png / webp）'); return; }
  for (const f of ok) {
    try {
      const j = await uploadFile(f, 'photo');
      const url = j.local ? j.url : j.url;
      const data64 = await new Promise((res, rej) => {
        const fr = new FileReader();
        fr.onload = () => res(fr.result.split(',')[1]); fr.onerror = rej;
        fr.readAsDataURL(f);
      });
      PHOTOS.push({name: f.name, data64});
      grid.innerHTML += `<a href="${url}" target="_blank"><img src="${url}" title="${esc(f.name)}"></a>`;
    } catch (er) {}
  }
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
let PHOTOS = [];            // {name, data64}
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
        body: JSON.stringify({photo64: p.data64})
      });
      const j = await r.json();
      if (j.error) throw new Error(j.error);
      (j.tanks || []).forEach(t => RECOG.push(t));
    }
    renderRecog();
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
    return `<div class="recog-row"><span class="rt">${esc(t.tank)}${hit ? '' : ' <span class="miss">未匹配本站罐号，请核对</span>'}</span>
      <input value="${t.liters}" data-i="${i}" oninput="RECOG[${i}].liters=parseFloat(this.value)||0"></div>`;
  }).join('');
}
function* tanksOfSideAll() { if (DATA) for (const s of Object.keys(DATA.sides)) yield* tanksOf(s); }
$('btnRecog').addEventListener('click', aiRecog);
$('btnApplyL').addEventListener('click', () => {
  if (!DATA) { alert('请先导入站点数据'); return; }
  let applied = 0;
  // 同号罐东西区各有一个：优先按识别罐号里的方位词分流，无方位词才按号码填两侧
  const bySide = { '西（南）': {}, '东（北）': {} }, byNoSide = {};
  RECOG.forEach(t => {
    const num = tankNum(t.tank); if (!num) return;
    const side = recogSide(t.tank);
    if (side) bySide[side][num] = t.liters; else byNoSide[num] = t.liters;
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
  ok.className = 'fetch-msg ok';
  ok.textContent = `✅ 已按识别结果填入 ${applied} 个罐的 L，M 盈亏已重算——请抽查复核。`;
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
    h += `<div class="psheet"><h2>高速延长 ${esc(m.snapshot || '')} 加油站经营数据盘点表（${esc(st)}·${zi}区）</h2>
      <div class="sub">单位名称：陕西高速延长石油有限责任公司　　${esc(st)}　${zi}区站</div>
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
        const L = LVALUES[key] != null ? LVALUES[key] : K;
        guns.forEach((g, gi) => {
          h += `<td class="gun">${esc(g.gun_no)}#</td>`;
          if (gi === 0) {
            h += `<td class="tankval" rowspan="${ng}">${fmt(t.D)}</td><td class="tankval" rowspan="${ng}">${fmt(t.E)}</td>`
               + `<td class="tankval" rowspan="${ng}">${fmt(t.F||0)}</td><td class="tankval" rowspan="${ng}">${fmt(Gt)}</td>`;
          }
          h += `<td>${fmt(g.H)}</td><td>${fmt(g.I)}</td><td>${fmt(gunJ(g))}</td>`;
          if (gi === 0) {
            h += `<td class="tankval" rowspan="${ng}">${fmt(K)}</td>`
               + `<td class="tankval" rowspan="${ng}"><input class="L" value="${fmt(L)}" data-key="${key}" data-k="${K}" oninput="onL(this)"></td>`
               + `<td class="tankval" id="M-${cssId(key)}" rowspan="${ng}">${fmt(r2(L-K))}</td>`;
          }
          h += `</tr>`;
        });
      });
      // 小计
      const sd=gts.reduce((a,t)=>a+(t.D||0),0), se=gts.reduce((a,t)=>a+(t.E||0),0);
      const sf=gts.reduce((a,t)=>a+(t.F||0),0);
      const sg=gts.reduce((a,t)=>a+(t.guns||[]).reduce((x,g)=>x+(g.G||0),0),0);
      const sj=gts.reduce((a,t)=>a+(t.guns||[]).reduce((x,g)=>x+gunJ(g),0),0);
      const sk=r2(sd+se+sf+sg-sj);
      const sl=gts.reduce((a,t)=>a+(LVALUES[`${side}|${t.tank}`]!=null?LVALUES[`${side}|${t.tank}`]:tankK(t)),0);
      h += `<tr><td class="sub" colspan="2">小计</td><td class="sub"></td>
        <td class="sub">${fmt(sd)}</td><td class="sub">${fmt(se)}</td><td class="sub">${fmt(sf)}</td><td class="sub">${fmt(sg)}</td>
        <td class="sub"></td><td class="sub"></td><td class="sub">${fmt(sj)}</td>
        <td class="sub">${fmt(sk)}</td><td class="sub">${fmt(sl)}</td><td class="sub">${fmt(r2(sl-sk))}</td></tr>`;
    }
    h += `<tr class="sign"><td colspan="13">　　盘点人：　　　　　站长：　　　　　计量员：　　　　　时间：　　　　　监督人：</td></tr>`;
    h += `</tbody></table></div>`;
  }
  $('sheetArea').innerHTML = h;
  $('sheetArea').scrollIntoView({behavior: 'smooth'});
}
function cssId(s) { return s.replace(/[^A-Za-z0-9]/g, '_'); }
function onL(el) {
  const key = el.dataset.key, K = Number(el.dataset.k);
  LVALUES[key] = parseFloat(el.value.replace(/,/g, '')) || 0;
  const m = document.getElementById('M-' + cssId(key));
  if (m) { const v = r2(LVALUES[key] - K); m.textContent = fmt(v); m.className = 'tankval' + (v < 0 ? ' neg' : ''); }
}

/* ---------- 启动 ---------- */
initMonths();
initRecogUrl();
API = $('apiBase').value.trim();
ping();
