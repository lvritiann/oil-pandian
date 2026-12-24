# -*- coding: utf-8 -*-
"""通用抽盘数据提取器：任意站，枪罐映射/泵码/库存全部动态读取，罐数/枪数任意。

用法: python extract_station.py <站名> <枪罐sheetId> <日报月报file_id> <V20表file_id> <抽盘日号> <输出json>
  e.g. python extract_station.py 华山 9 Mn4Du3CmF1MorCJCsbxZrxMptF42DRZpA FnUDGnAuk9MAqMRF51HWxxExBy11SNqEF 9 huashan_pandian.json

数据源（全部在线真实）：
  1) 枪罐对应表 RXnNR6uh11M8LLF7LLqArxs63HW5mRRGV 的指定 sheet：
     西/南块 col1=枪号 col2=油品 col3=罐号；东/北块 col6=枪号 col7=油品 col8=罐号
  2) 日报月报表 sheet1 日泵码数明细：期初行2-9，日号N块首行=32+(序位)*32，
     泵码数量列 col7(西南)/col16(东北)；枪号 col1/col10；油品 col2/col11
  3) 日报月报表 sheet14 库存日报：合计行4(西南)/5(东北)，
     期初 col3/4/5；进货 col13/14/15；销售 col28/29/30
  4) V20表罐表：sheetId 由表名映射（南站1#罐…北站6#罐），行=4+(日期-2025-12-26)，
     期初 col9、累计进货 col8、账面 col10、实际库存 col3；用于东站0#多罐分摊
"""
# Windows runner 控制台默认非 UTF-8，打印中文会崩；强制 utf-8 输出
import sys as _sys
try:
    _sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    _sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


import json, subprocess, sys, re, time
from collections import OrderedDict
from pathlib import Path

GUN_TANK_FILE = "RXnNR6uh11M8LLF7LLqArxs63HW5mRRGV"

def cli_json(cmd, tries=4):
    """金山 CLI 调用 + 指数退避重试。批量跑时 API 偶发抖动/限流，单跑都正常。"""
    last = None
    for i in range(tries):
        p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8")
        try:
            line = next(l for l in p.stdout.splitlines() if l.strip().startswith('{'))
            d = json.loads(line)
            if d.get("code") == 0 or d.get("detail") is not None:
                return d
            last = f"code={d.get('code')} {d.get('message','')}"
        except Exception as e:
            last = f"{type(e).__name__}: {e} | out={p.stdout[:120]} | err={p.stderr[:120]}"
        if i < tries - 1:
            time.sleep(0.8 * (i + 1))
    raise RuntimeError(f"金山API重试{tries}次仍失败: {last}")

def read_range(file_id, sheet_id, r0, r1, c0, c1):
    args = json.dumps({"file_id": file_id, "worksheet_id": sheet_id,
                       "range": {"rowFrom": r0, "rowTo": r1, "colFrom": c0, "colTo": c1}},
                      ensure_ascii=False)
    d = cli_json(["kdocs-cli", "sheet", "get-range-data", "--args", args])
    M = {}
    raw = (d.get("detail") or {}).get("rangeData") or []   # 空区会返回 null，必须容错
    for x in raw:
        t = x.get("cellText", "")
        if isinstance(t, list):
            t = "".join(str(z) for z in t)
        M[(x["rowFrom"], x["colFrom"])] = str(t).strip()
    return M

def num(s):
    s = str(s).replace(",", "").strip()
    if s in ("", "-", "0"):
        return 0.0
    try:
        return float(s)
    except ValueError:
        return 0.0

r2 = lambda x: round(x + 1e-9, 2)
fmt0 = lambda x: ("%.2f" % x)

def alloc_amounts(total, weights):
    """按权重把合计拆到各罐，四舍五入到 2 位并保证 Σ拆分 == 合计（差额落在最大权重项）。"""
    n = len(weights)
    total = r2(total)
    if n == 0:
        return []
    ws = [max(0.0, float(w or 0)) for w in weights]
    sw = sum(ws)
    if sw <= 0:
        vals = [r2(total / n) for _ in range(n)]
    else:
        vals = [r2(total * w / sw) for w in ws]
    diff = r2(total - sum(vals))
    if abs(diff) >= 0.005:
        k = max(range(n), key=lambda i: (ws[i] if sw > 0 else 0, -i))
        vals[k] = r2(vals[k] + diff)
    return vals

def main():
    station, gsheet, daily, v20, day, outfile = sys.argv[1:7]
    v2 = sys.argv[7].strip() if len(sys.argv) > 7 else ""   # 可选：在线填报工具V2 file_id（收油统计表实测Vt逐罐入库）
    day = int(day)   # 仅作会计月定位参考；实际取数日号由在线最新可用日决定，绝不预设"请求日号"

    # ---- 1) 枪罐映射（动态），保留每个罐出现的顺序 ----
    gm = read_range(GUN_TANK_FILE, int(gsheet), 0, 40, 0, 9)
    sides = OrderedDict()
    for label, gc, oc, tc in [("西（南）", 1, 2, 3), ("东（北）", 6, 7, 8)]:
        mapping = OrderedDict()   # 罐号 -> {oil, guns:[]}
        for r in range(1, 41):
            gun = gm.get((r, gc), "").strip()
            oil = gm.get((r, oc), "").strip()
            tank = gm.get((r, tc), "").strip()
            if not gun or gun == "0" or not oil or not tank:
                continue
            oil = oil.replace("柴油", "").replace("汽油", "").strip() or oil
            if tank not in mapping:
                mapping[tank] = {"oil": oil, "guns": []}
            mapping[tank]["guns"].append(gun)
        sides[label] = mapping
        print(f"[{label}] 罐数={len(mapping)}: " + ", ".join(f"{t}({v['oil']},{len(v['guns'])}枪)" for t, v in mapping.items()))

    # ---- 2) 库存日报先读：以"真实已结账日"为锚（模板预建的空日块不算）----
    # ★ 金山日报模板会预建 1~31 全部日号块，23/24/25 号块泵码列全空、期末库存为 0。
    #   只按"有日号块"取会误取 25 号，导致 D/E 停在 22 而泵码取空块。必须先读结账行定锚。
    inv = read_range(daily, 14, 0, 140, 0, 42)
    # ★ sheet14 含 -10# 负号柴油列(col2/12/22/27/32/37)，此前漏读导致玉华宫 -10#、富县 -20# 罐全 0
    QCOLS, JHCOLS, DBCOLS, XSCOLS, QMCOLS, SYCOLS = \
        (2,3,4,5), (12,13,14,15), (22,23,24,25), (27,28,29,30), (32,33,34,35), (37,38,39,40)
    OILC = ("-10#", "0#", "92#", "95#")
    def nv(r, c): return num(inv.get((r, c), ""))
    def closed_rows(par):
        return [r for r in range(6, 140) if (r - par) % 2 == 0 and any(nv(r, c) > 0 for c in QMCOLS)]
    # ★ 日号 26..31 属上月、1..25 属本月，sheet14 按 26→31→1→25 物理顺序排列；
    #   不能按日号数字 max（会误取上月 31），必须取行号最靠后的已结账日。
    s_rows = closed_rows(0)
    last_closed = max(s_rows) if s_rows else None
    closed_day = int(inv[(last_closed, 0)]) if last_closed is not None and str(inv.get((last_closed, 0), "")).strip().isdigit() else None

    # ---- 3) 泵码：★ 布局自动探测（各站枪数不同，块步长/期初行数都不一样）----
    # sheet1 结构：行0 表头(列0=日号, 列1='枪号')，行1 子表头(金额/数量)，
    # 每个日号块 = 2 行表头 + N 行枪（N=该站枪数，南沙8/秦岭20）。
    # 期初区在行2起，直到下一个日号块标记前。
    # ★ 不能写死 0..700：天汉水城等站枪数多(36枪)，16~25号块落在 704~1011 行，
    #   截在 700 会漏掉后半个月的泵码。改为动态扩扫到末尾（含泵码列以识别空块）。
    # ★ 金山单次选区上限 50000 格：2400 行 × 17 列 = 40800 格，必须分段读再合并，
    #   不能一次读 0..3200（宁陕扩扫时会超限 400001）。
    head = {}
    block_rows = {}
    seg, max_row = 2400, 12000
    for r0 in range(0, max_row, seg):
        r1 = min(r0 + seg - 1, max_row - 1)
        head.update(read_range(daily, 1, r0, r1, 0, 16))
        block_rows = {}
        for (r, c), v in head.items():
            if c == 0 and v.isdigit() and head.get((r, 1), "").strip() == "枪号":
                block_rows[int(v)] = r
        if r1 == max_row - 1 or max(block_rows.values(), default=0) < r1 - 120:
            break

    def block_has_pump(d):
        r0 = block_rows[d]
        nxt = min([r for r in block_rows.values() if r > r0] or [r0 + 60])
        return any(num(head.get((r, c), "")) > 0 for r in range(r0 + 2, nxt) for c in (7, 16))

    valid = [d for d in block_rows if block_has_pump(d)]
    # ★ 抽盘随时抽取：不预设"请求日号"，以真实已结账日 + 有泵码的块共同定锚。
    #   日号 26..31 属上月、1..25 属本月，不能按数字大小比较，必须按块行号(会计月物理顺序)定锚。
    anchor_row = block_rows.get(closed_day) if closed_day is not None else None
    if anchor_row is not None:
        cand = [d for d in valid if block_rows[d] <= anchor_row]
    else:
        cand = [d for d in valid if 1 <= d <= 25] or [d for d in valid if 26 <= d <= 31]
    actual_day = max(cand, key=lambda d: block_rows[d]) if cand else None
    if actual_day is None:
        # 关停站（如华山）日报全空、无已结账日也无有效泵码块：回退参考日号生成空结构，不崩全站
        actual_day = day
        print(f"[抽盘] {station} 无已结账日/有效泵码块（关停站?），回退参考日号 {actual_day}")
    day = actual_day   # 后续 V20 行号、进货行等派生全部对齐到实际取数日
    acct_seq = (actual_day - 26) % 30   # V20 罐表行号：26->0 ... 31->5, 1->6 ... 25->29
    print(f"[抽盘] {station} 截至真实结账日号 {actual_day}（已结账日={closed_day}, 有效泵码块={max(valid) if valid else '无'}, 参数参考日号 {sys.argv[5]}）")
    block_start = block_rows.get(actual_day, min(block_rows.values()) if block_rows else 2)
    # 期初区 = 行2 到第一个日号块首行之前
    first_block = min(block_rows.values())
    init_end = first_block - 1
    p_init = read_range(daily, 1, 2, init_end, 0, 16)
    # 日块数据行 = 块首行+2 到 下一块之前（取足够长，pump 会按枪号过滤）
    nxt = min([r for r in block_rows.values() if r > block_start] or [block_start + 60])
    p_end = read_range(daily, 1, block_start + 2, nxt - 1, 0, 16)
    print(f"[泵码] 探测块数={len(block_rows)} 日号{day}块首行={block_start} 期初行2~{init_end} 数据行{block_start+2}~{nxt-1}")

    def pump(M, side_label, rows):
        # ★ 2026-12-24 换主板/换品号（两段泵码叠加）：同日块内同一枪号可出现两次
        #   （主区旧表 + 块尾 8 行/期初区红区新表；如洋县 12-17 换板 枪1-8）。
        #   不能后值覆盖前值，按出现顺序收集为段列表 [旧段, 新段]，后续分段相减再相加。
        gn, qt = (1, 7) if side_label == "西（南）" else (10, 16)
        out = {}
        for r in rows:
            g = M.get((r, gn), "").strip()
            v = num(M.get((r, qt), ""))
            if g and g != "0" and v:
                out.setdefault(g, []).append(v)
        return out

    init_pump = {s: pump(p_init, s, range(2, init_end + 1)) for s in sides}
    end_pump = {s: pump(p_end, s, range(block_start + 2, nxt)) for s in sides}

    # ---- 3) 库存日报：逐日结账取数（★不读合计行 row4/5：其期末库存=0、损溢是伪值）----
    # 逐日账自洽：期末 = 期初 + 进货 + 调拨 - 销售 + 本期损溢（已实测残差=0）
    # 账期初 D = 首个已结账日的期初库存；累计进货 E = 所有已结账日进货之和
    # 已结账日判定：期末库存列(col33/34/35)至少有一个 > 0；未结账日(期末=0)自动跳过
    # ★ 不能写死 0..55 / range(6,52)：会计月 31 天×2 行 = 行6..67，
    #   截在 55 会漏掉 18~25 号结账行，导致 D/E/QD/SY 只累计到 17 号。
    #   inv / QCOLS / nv / closed_rows 已在步骤2读取并定义，此处直接复用。
    INV, CLOSED_DAY = {}, {}
    for label, par in [("西（南）", 0), ("东（北）", 1)]:
        rows = closed_rows(par)
        first = rows[0] if rows else (6 if par == 0 else 7)
        last = rows[-1] if rows else first
        # 请求日号对应的进货行：26->6/7 ... 31->16/17, 1->18/19 ... 25->66/67
        # 该行可能尚未结账(期末库存=0)，但进货列(col13/14/15)有值；读不到一律nv→0.0，绝不抛异常。
        today_row = (6 + (day - 26) * 2 if day >= 26 else 18 + (day - 1) * 2) + par
        INV[label] = {
            "D": {o: nv(first, c) for o, c in zip(OILC, QCOLS)},
            "E": {o: sum(nv(r, c) for r in rows) for o, c in zip(OILC, JHCOLS)},
            "F": {o: sum(nv(r, c) for r in rows) for o, c in zip(OILC, DBCOLS)},   # 调拨/回罐
            "XS": {o: sum(nv(r, c) for r in rows) for o, c in zip(OILC, XSCOLS)},  # 日报销售(全账期口径)
            "QM": {o: nv(last, c) for o, c in zip(OILC, QMCOLS)},                  # 末结账日期末实盘
            "SY": {o: sum(nv(r, c) for r in rows) for o, c in zip(OILC, SYCOLS)},  # 本期损溢逐日累加
            "E_today": {o: nv(today_row, c) for o, c in zip(OILC, JHCOLS)},        # 请求日号当天进货(晚于抽盘时刻则账面虚高)
        }
        # 日号标签只写在西南行(偶数行)，东北行(奇数行)该列为空 → 取其前一行标签
        # 华山这类关停站 closed_rows 为空，必须容错，不能 rows[-1] 越界
        tag_row = (rows[-1] if par == 0 else rows[-1] - 1) if rows else (6 if par == 0 else 7)
        CLOSED_DAY[label] = str(inv.get((tag_row, 0), "")).strip() if rows else ""
    print(f"[库存日报] 已结账日 西南末日={CLOSED_DAY['西（南）']} 东北末日={CLOSED_DAY['东（北）']} (未结账日期末=0已跳过)")

    # ---- 4) 逐罐实际值（用户铁律：绝不均分、绝不反推，一律取逐罐实际数）----
    # 同一侧同一油品有多罐时，每罐各自取自身实际台账，不做任何比例分摊/均分：
    #   D  = 日报期初总额为基准，多罐组用 V20 罐表逐罐期初 col9 与日报「核对/校正」后匹配到罐（合计恒等日报）
    #   E  = 收油统计表该罐「卸入罐号」入库体积逐笔合计（实际入库数量；收油表缺该罐时回退 V20 罐表 col8 逐罐进货）
    #   E_today = 收油统计表「当日(end_iso)」该罐入库合计（回退 V20 罐表 col8 当日值）
    #   G  = 日报回罐表本月累计（按油品，多罐组按各罐实际入库体积配比，不搞均分）
    #   XS = V20 罐表该罐累计当日销售 col1；QD = V20 罐表该罐末日实际库存 col3
    #   单罐油品（该侧该油品只有 1 个罐）同样走该罐实际数。
    # ★ 三个已踩的坑：
    #   1) sheet 命名两套：南站/北站（南沙等）与 西站/东站（天汉水城等 10 站）→ 必须多前缀匹配。
    #   2) 表尾有「汇总」行 + 固定行号 339 只对应 2026-11-26 开月 → 必须按日期列(col0)定位区间。
    #   3) V20 罐表 col8 在部分站缺行（白河北4/5#少 12-14 两笔、北2/3# 92# 整月缺），
    #      故 E 优先取收油统计表（逐笔卸油台账，含卸入罐号）。
    vlist = cli_json(["kdocs-cli", "sheet", "get-sheets-info", "--file-id", v20])
    sheet_by_name = {s["sheetName"]: s["sheetId"] for s in vlist["detail"]["sheetsInfo"]}
    SIDE_ALIASES = {"西（南）": ("南站", "西站", "南区", "西区", "南", "西"),
                    "东（北）": ("北站", "东站", "北区", "东区", "北", "东")}
    def tank_sheet_full(tank, side_label):
        for pre in SIDE_ALIASES.get(side_label, ()):
            for nm, sid in sheet_by_name.items():
                if pre + tank in nm:
                    return nm, sid
        # 兜底：排除说明/汇总/收油表后，若唯一包含该罐号的 sheet 则用之
        cands = [(nm, sid) for nm, sid in sheet_by_name.items()
                 if tank in nm and "罐" in nm and "汇总" not in nm and "收油" not in nm]
        return cands[0] if len(cands) == 1 else (None, None)

    # 会计月日期区间 [start_iso, end_iso]：以 actual_day 对应的真实日历日定界
    from datetime import date as _date
    _today = _date.today()
    _ad, _y, _m = None, _today.year, _today.month
    for _ in range(3):
        try:
            _c = _date(_y, _m, actual_day)
        except ValueError:
            _c = None
        if _c and _c <= _today:
            _ad = _c; break
        _y, _m = (_y, _m - 1) if _m > 1 else (_y - 1, 12)
    if _ad is None:
        _ad = _today
    if _ad.day >= 26:
        _sd = _date(_ad.year, _ad.month, 26)
    else:
        _sy, _sm = (_ad.year, _ad.month - 1) if _ad.month > 1 else (_ad.year - 1, 12)
        _sd = _date(_sy, _sm, 26)
    start_iso, end_iso = _sd.isoformat(), _ad.isoformat()

    # 4a) V20 罐表逐罐实际值 + 罐码（南4/北2/东1/西5，与收油统计表「卸入罐号」对齐）
    tank_actual, tank_code = {}, {}
    for label, mapping in sides.items():
        for tank in mapping:
            nm, sid = tank_sheet_full(tank, label)
            rec = {"D": 0.0, "E_v20": 0.0, "XS": 0.0, "QD": 0.0, "E_today_v20": 0.0}
            code = ""
            if nm and sid:
                base = nm.replace(tank, "").strip()
                side_char = next((ch for ch in base if ch in "南北西东"), "")
                code = side_char + re.sub(r"[^0-9]", "", tank)
                tank_code[(label, tank)] = code
                try:
                    Mv = read_range(v20, sid, 0, 440, 0, 11)
                    date_rows = []
                    for r in range(4, 441):
                        ds = str(Mv.get((r, 0), "")).strip().replace("/", "-")
                        if len(ds) >= 10 and ds[4] == "-" and start_iso <= ds[:10] <= end_iso:
                            date_rows.append((r, ds[:10]))
                    if date_rows:
                        r0 = date_rows[0][0]
                        d = num(Mv.get((r0, 9), ""))
                        # 期初 0 或异常偏低（如 V20 东站1# 11-25 实际库存少写一位 → 次日期初 5,020.5 应为 15,020.5）：
                        # 仅当首日无进货、无销售（次日不应骤升）且期初不足次日一半时才判定异常；
                        # 回退前一日期末账面 col10。
                        nxt_open = num(Mv.get((date_rows[1][0], 9), "")) if len(date_rows) > 1 else 0.0
                        d1_in = num(Mv.get((r0, 8), "")); d1_sale = num(Mv.get((r0, 1), ""))
                        if d <= 0 or (nxt_open > 0 and d < 0.5 * nxt_open and d1_in <= 0 and d1_sale <= 0):
                            for pv in (num(Mv.get((r0 - 1, 10), "")), num(Mv.get((r0 - 1, 3), "")),
                                       nxt_open, num(Mv.get((r0, 3), ""))):
                                if pv > 0:
                                    d = pv; break
                        rec["D"] = r2(max(0.0, d))
                        # ★ 2026-12-24 r 版口径：期初逐罐权重 = V20 期初按「期初当日交班温度」做体积温度修正
                        #   Vt = D / (1 - β*(T-20))；柴油β=0.00086、汽油β=0.00126（卸油管理器同系数）
                        #   温度取期初当日行(首日 11-26 期初 col9 的来源日=11-25)col5 交班温度；
                        #   缺测(0/空，如天汉西1 11-25=0.00)用前后相邻有效日插值(前一日与后一日均值)
                        def _tval(rr):
                            tv = num(Mv.get((rr, 5), ""))
                            return tv if 0.5 < tv < 70 else None
                        _exp_prev = _date.fromordinal(_date.fromisoformat(start_iso).toordinal() - 1).isoformat()
                        _row_open = None
                        for _r in range(4, 441):
                            _ds = str(Mv.get((_r, 0), "")).strip().replace("/", "-")
                            if len(_ds) >= 10 and _ds[:10] == _exp_prev:
                                _row_open = _r; break
                        if _row_open is None:
                            _row_open = r0 - 1
                        _T = _tval(_row_open)
                        if _T is None:
                            _tp = _tn = None
                            for _r in range(_row_open - 1, max(3, _row_open - 5), -1):
                                _tp = _tval(_r)
                                if _tp is not None: break
                            for _r in range(_row_open + 1, _row_open + 6):
                                _tn = _tval(_r)
                                if _tn is not None: break
                            if _tp is not None and _tn is not None: _T = (_tp + _tn) / 2.0
                            elif _tp is not None: _T = _tp
                            elif _tn is not None: _T = _tn
                            else: _T = 20.0
                        _oil = str((mapping.get(tank) or {}).get("oil", ""))
                        _beta = 0.00126 if ("92" in _oil or "95" in _oil) else 0.00086
                        rec["T"] = round(_T, 2)
                        rec["W"] = r2(d / (1.0 - _beta * (_T - 20.0))) if d > 0 else 0.0
                        rec["E_v20"] = r2(sum(num(Mv.get((r, 8), "")) for r, _ in date_rows))
                        rec["XS"] = r2(sum(num(Mv.get((r, 1), "")) for r, _ in date_rows))
                        for r, _ in reversed(date_rows):
                            q = num(Mv.get((r, 3), ""))
                            if q > 0:
                                rec["QD"] = r2(q); break
                        for r, iso in date_rows:
                            if iso == end_iso:
                                rec["E_today_v20"] = r2(num(Mv.get((r, 8), "")))
                except Exception as _e:
                    print(f"[V20] {label} {tank} 读取失败: {_e}")
            else:
                print(f"[V20] {label} {tank} 未匹配到罐表（实际值取0）")
            tank_actual[(label, tank)] = rec
    print("[V20] 逐罐实际值: " + "; ".join(
        f"{lab[:2]}{t} D={tank_actual[(lab, t)]['D']} T={tank_actual[(lab, t)].get('T', '')} W={tank_actual[(lab, t)].get('W', '')} E20={tank_actual[(lab, t)]['E_v20']}"
        for lab, mp in sides.items() for t in mp))

    # 4b) 收油统计表逐笔入库：按「卸入罐号」归集到罐（cols: 0日期 1油品 2供油单位 7入库体积 10卸入罐号）
    #   ★ 「油站调拨」记录不算进货：日报 sheet14 另有调拨列(F)已计一次，若这里再计会重复加账（照金 12-17 南3 5696.91 实测踩到）
    sy_by_code, sy_today_by_code = {}, {}
    sy_skip_by_code = {}
    sy_rec = {}          # (日期, 罐号) -> V20收油表入库体积（用于识别V2可能迟到的记录）
    sy_window_rows = sy_skip_tx = 0
    sy_name = next((nm for nm in sheet_by_name if "收油" in nm), None)
    if sy_name:
        sy_sid = sheet_by_name[sy_name]
        for r0 in range(0, 4800, 800):
            M = read_range(v20, sy_sid, r0, r0 + 799, 0, 11)
            if not M:
                break
            for r in range(r0, r0 + 800):
                ds = str(M.get((r, 0), "")).strip().replace("/", "-")
                if len(ds) < 10 or ds[4] != "-" or not (start_iso <= ds[:10] <= end_iso):
                    continue
                code = str(M.get((r, 10), "")).replace(" ", "").strip()
                if not code:
                    continue
                vol = num(M.get((r, 7), ""))
                supplier = str(M.get((r, 2), "")).strip()
                if "调拨" in supplier:
                    sy_skip_tx += 1
                    sy_skip_by_code[code] = sy_skip_by_code.get(code, 0.0) + vol
                    print(f"[收油表] 跳过调拨记录 {ds[:10]} {code} {supplier} 入库={vol}（已计入日报调拨F列）")
                    continue
                sy_window_rows += 1
                sy_by_code[code] = sy_by_code.get(code, 0.0) + vol
                sk = (ds[:10], code)
                sy_rec[sk] = sy_rec.get(sk, 0.0) + vol
                if ds[:10] == end_iso:
                    sy_today_by_code[code] = sy_today_by_code.get(code, 0.0) + vol
    print(f"[收油表] 区间 {start_iso}..{end_iso} 记录 {sy_window_rows} 条(跳过调拨{sy_skip_tx}条)，按罐合计: " +
          ", ".join(f"{k}={r2(v)}" for k, v in sorted(sy_by_code.items())))

    # 4b-2) V2 在线填报工具《收油统计表》逐笔实测入库体积 Vt（列16=卸后油品体积−卸前油品体积，未换算20℃）
    #       → 按「卸入罐号」(col17) 归集到罐。★ 用户 12-24 口径：进货按实际 Vt 计算（优先用此表，逐罐且合计=日报）
    v2_by_code, v2_today_by_code, v2_skip = {}, {}, {}
    v2_rec = {}          # (日期, 罐号) -> V2收油表实测Vt
    v2_rows = 0
    if v2:
        try:
            v2info = cli_json(["kdocs-cli", "sheet", "get-sheets-info", "--file-id", v2])
            v2sheets = {s0["sheetName"]: s0["sheetId"] for s0 in v2info["detail"]["sheetsInfo"]}
            v2_name = next((nm for nm in v2sheets if "收油" in nm), None)
            if v2_name:
                v2_sid = v2sheets[v2_name]
                for r0 in range(0, 4800, 800):
                    M2 = read_range(v2, v2_sid, r0, r0 + 799, 0, 19)
                    if not M2:
                        break
                    for r in range(r0, r0 + 800):
                        ds = str(M2.get((r, 0), "")).strip().replace("/", "-")
                        mm = re.match(r"^(\d{4})-(\d{1,2})-(\d{1,2})", ds)
                        if not mm:
                            continue
                        iso = "%s-%02d-%02d" % (mm.group(1), int(mm.group(2)), int(mm.group(3)))
                        if not (start_iso <= iso <= end_iso):
                            continue
                        code = str(M2.get((r, 17), "")).replace(" ", "").strip()
                        if not code:
                            continue
                        vol = num(M2.get((r, 16), ""))
                        supplier = str(M2.get((r, 2), "")).strip()
                        if "调拨" in supplier:
                            v2_skip[code] = v2_skip.get(code, 0.0) + vol
                            print(f"[收油表V2] 跳过调拨记录 {iso} {code} {supplier} 入库Vt={vol}（已计入日报调拨F列）")
                            continue
                        v2_rows += 1
                        v2_by_code[code] = v2_by_code.get(code, 0.0) + vol
                        vk = (iso, code)
                        v2_rec[vk] = v2_rec.get(vk, 0.0) + vol
                        if iso == end_iso:
                            v2_today_by_code[code] = v2_today_by_code.get(code, 0.0) + vol
                print(f"[收油表V2] 区间 {start_iso}..{end_iso} 记录 {v2_rows} 条，按罐实测Vt合计: " +
                      ", ".join(f"{k}={r2(v)}" for k, v in sorted(v2_by_code.items())))
        except Exception as _e2:
            print(f"[WARN] V2收油统计表读取失败，回退优化版V20收油表: {_e2}")
    else:
        print("[WARN] 未传 V2 file_id，进货E回退优化版V20收油表/罐表逐罐值")

    # ★ 2026-12-24 用户口径：抽盘项目与 V2 罐表彻底脱钩（V2 为将退产品）——期初 D 取日报期初、
    #   期末 QD 不再逐罐取 V2；仅保留 V2《收油统计表》作进货逐罐实测 Vt 来源（合计=日报时直取，否则V20反推）。

    # 4c) 日报月报 sheet10「回罐」：本月累计（合计行按 西/南站、东/北站 分侧，按油品分列）
    #     列：col2=-10#、col3=0#、col4=92#、col5=95#（行4/5为合计行）
    hui = {label: {} for label in sides}
    try:
        Mh = read_range(daily, 10, 0, 15, 0, 12)
        seen_hui = set()
        for r in range(0, 15):
            sd = str(Mh.get((r, 1), "")).strip()
            if not sd:
                continue
            lab = "西（南）" if ("西" in sd or "南" in sd) else ("东（北）" if ("东" in sd or "北" in sd) else None)
            if lab and lab in hui and lab not in seen_hui:
                hui[lab] = {"-10#": num(Mh.get((r, 2), "")), "0#": num(Mh.get((r, 3), "")),
                            "92#": num(Mh.get((r, 4), "")), "95#": num(Mh.get((r, 5), ""))}
                seen_hui.add(lab)
        print("[回罐表] " + "; ".join(f"{lab}:" + ",".join(f"{k}={r2(v)}" for k, v in sorted(d.items()))
                                     for lab, d in hui.items()))
    except Exception as _e:
        print(f"[WARN] 回罐表读取失败，按 0 处理: {_e}")

    # ---- 5) 组装（铁律：进货直取实际入库、期初以日报为准用V20逐罐核对校正、全程不做任何均分）----
    #   期初 D：日报期初总额为基准；多罐组用 V20 罐表逐罐期初(col9)核对校正后匹配到罐（合计恒等日报）
    #   进货 E：直取收油统计表按「卸入罐号」逐罐实际入库体积（不按日报总额分摊、不反推、不均分）
    #   当日进货 E_today：同上，仅取 end_iso 当天的逐罐入库
    #   调拨 F：日报调拨(按油品)；多罐组按各罐实际入库体积配比
    #   回罐 G：日报回罐表本月累计(按油品)；多罐组按各罐实际入库体积配比
    #   枪出 J：按泵码 I−H；账面 K = D+E+F+G−ΣJ
    oil_bucket = lambda o: "-10#" if str(o).startswith("-") else o   # -20#/-10# 归日报负号柴油列
    result = {"meta": {"station": station, "snapshot_day": actual_day,
                       "data_note": "",   # 抽盘随时抽取，不预设请求日号、不报"未填报"告警
                       "sources": {"枪罐映射": "枪罐对应表",
                                   "泵码": "日报月报sheet1(截至日号%s；页面导入流水后按末笔时刻重取)" % actual_day,
                                   "期初+进货": "★不再读V2罐表：期初=日报库存日报期初总额为锚，多罐组按优化版V20罐表逐罐期初(col9)经「期初当日交班温度」β修正后的权重(Vt=D/(1-β(T-20))，柴油0.00086/汽油0.00126，缺温取前后日插值)拆分(Σ=日报,不均分)；进货=以日报入库(Vt)为准：V2《收油统计表》逐罐实测Vt(列16=卸后−卸前,未换算20℃)合计=日报(±1L)时直取该分布，否则按优化版V20收油表H列逐罐占比反推各罐Vt(Σ=日报,不均分)；无V20权重则单罐直取日报、多罐回退V20收油表H列/V20罐表col8；回罐=日报月报sheet10回罐本月累计(按油品)；截至日号%s(西南%s/东北%s)" % (actual_day, CLOSED_DAY['西（南）'] or '—', CLOSED_DAY['东（北）'] or '—'),
                                   "账面算法": "纯四数口径(J=泵码I-H,账面K=期初D+进货E+调拨F+回罐G-ΣJ,损益M=液位仪L-K);系统不自动修正,当天进货晚于抽盘时刻时由操作员在页面【入库核对】逐笔手动剔除当天进货",
                                   "V20": "唯一逐罐结构来源：期初=日报期初总额按V20罐表逐罐期初col9经交班温度β修正后的权重拆分；进货=日报入库(Vt)总额按V2收油表逐罐Vt(合计相符时)或V20收油表H列占比反推；期末不再逐罐取V2罐表(单罐=日报期末，多罐QD=0，实盘只认页面液位仪L)"}},
              "sides": {}}
    for label, mapping in sides.items():
        groups = {}
        for tank, info in mapping.items():
            groups.setdefault(oil_bucket(info["oil"]), []).append(tank)
        split = {}
        for b, ts in groups.items():
            recs = [tank_actual.get((label, t), {}) for t in ts]
            codes = [tank_code.get((label, t), "") for t in ts]
            # 各罐实际入库（E）——★以日报入库(Vt)为准：
            #   ① V2 收油统计表逐罐实测 Vt，且该组合计 == 日报入库(±1L) → 直取 V2(Vt)
            #   ② 否则（V2 缺 / 迟到 / 与日报对不上）→ 按优化版 V20 收油统计表 H 列(20℃入库)逐罐占比
            #      反推各罐 Vt：Vt_i = 日报入库(Vt) × V20_i/ΣV20（Σ=日报入库，结构取该罐实际卸入量，不均分）
            #   ③ 无 V20 逐罐权重 → 单罐直取日报(Vt)；多罐仍无权重 → 回退 V20 收油表 H 列 / V20 罐表 col8 逐罐值
            E_actual = []
            for c, rec in zip(codes, recs):
                if c in v2_by_code:
                    v = v2_by_code[c]
                elif c in sy_by_code:
                    v = sy_by_code[c]
                else:
                    # 两个收油表都无该罐有效记录 → 回退 V20 罐表 col8 当日进货，并扣掉被跳过的调拨量
                    v = max(0.0, rec.get("E_v20", 0.0) - sy_skip_by_code.get(c, 0.0) - v2_skip.get(c, 0.0))
                E_actual.append(r2(v))
            Et_actual = []
            for c, rec in zip(codes, recs):
                if c in v2_today_by_code:
                    vt = v2_today_by_code[c]
                elif c in sy_today_by_code:
                    vt = sy_today_by_code[c]
                else:
                    vt = max(0.0, rec.get("E_today_v20", 0.0) - sy_skip_by_code.get(c, 0.0) - v2_skip.get(c, 0.0))
                Et_actual.append(r2(vt))
            D_tot = r2(INV[label]["D"].get(b, 0.0))
            E_tot = r2(INV[label]["E"].get(b, 0.0))
            Et_tot = r2(INV[label]["E_today"].get(b, 0.0))
            F_tot = r2(INV[label]["F"].get(b, 0.0))
            G_tot = r2(hui.get(label, {}).get(b, 0.0))
            # ★ 进货反推（V2 退出后的正路）：V2 逐罐合计与日报入库(Vt)对不上时，不直接用 V2 的逐罐分布，
            #   改以日报入库(Vt)为总量，按 V20 收油表 H 列逐罐占比反推每罐 Vt（合计恒等日报；不均分）
            E_sum0 = r2(sum(E_actual))
            w20 = [sy_by_code.get(c, 0.0) for c in codes]
            w20_sum = r2(sum(w20))
            if E_tot > 0 and not (E_sum0 > 0 and abs(E_tot - E_sum0) <= 1.0):
                if w20_sum > 0:
                    E_actual = alloc_amounts(E_tot, w20)
                    print(f"[进货反推] {label} {b} 日报入库(Vt)={E_tot}(V2合计={E_sum0}) → 按V20逐罐占比{w20}反推各罐Vt: {E_actual}")
                    wt = [sy_today_by_code.get(c, 0.0) for c in codes]
                    if Et_tot > 0 and sum(wt) > 0:
                        Et_actual = alloc_amounts(Et_tot, wt)
                elif len(ts) == 1:
                    E_actual = [E_tot]
                    if Et_tot > 0:
                        Et_actual = [Et_tot]
                    print(f"[进货反推] {label} {b} 单罐 → 直取日报入库(Vt)={E_tot}(V2合计={E_sum0})")
                else:
                    print(f"[进货告警] {label} {b} 日报入库(Vt)={E_tot} 与V2合计={E_sum0}不符，且无V20逐罐权重，保持V2/回退值")
            # 回罐 G / 调拨 F 多罐配比权重 = 各罐实际入库体积（不搞均分）
            w_fg = E_actual if sum(E_actual) > 0 else None
            # ★ 期初 D（与 V2 罐表彻底脱钩）：日报期初总额为唯一口径；
            #   多罐组仅用优化版 V20 罐表逐罐期初(col9) 作结构权重拆分（合计恒等日报期初，不均分）
            n = len(ts)
            d_use = [(rec.get("W") if rec.get("W") else rec.get("D", 0.0)) for rec in recs]
            if D_tot > 0:
                if sum(d_use) <= 0:
                    d_use = [rec.get("QD", 0.0) for rec in recs]
                    print(f"[期初核对] {label} {b} V20逐罐期初缺失，改以V20逐罐实际库存作匹配权重，日报期初={D_tot}")
                if sum(d_use) > 0:
                    d_alloc = alloc_amounts(D_tot, d_use)
                    if n > 1:
                        print(f"[期初核对] {label} {b} 日报期初={D_tot} 以V20逐罐期初{[round(x,2) for x in d_use]}匹配 → {d_alloc}")
                else:
                    d_alloc = [0.0] * n
                    print(f"[期初告警] {label} {b} 日报期初={D_tot} 但V20无逐罐数据可核对，置0待人工核")
            else:
                d_alloc = [0.0] * n
            def fg_split(tot, tag):
                if not tot:
                    return [0.0] * n
                if n == 1:
                    return [r2(tot)]          # 单罐直取，无需配比
                if w_fg is None:
                    return [0.0] * n
                return alloc_amounts(tot, w_fg)
            f_alloc = fg_split(F_tot, "F")
            g_alloc = fg_split(G_tot, "G")
            for i, t in enumerate(ts):
                split[t] = {"D": d_alloc[i], "E": E_actual[i], "E_today": Et_actual[i],
                            "F": f_alloc[i], "G": g_alloc[i]}
            if n > 1 or abs(sum(E_actual) - E_tot) > 0.01:
                print(f"[取数核对] {label} {b} 期初(日报总额{D_tot})=%s 进货实际入库=%s(Σ%s) 日报进货=%s 差额=%+.2f 回罐=%s" % (
                    d_alloc, E_actual, r2(sum(E_actual)), E_tot, r2(sum(E_actual) - E_tot), g_alloc))
        side_out = []
        for tank, info in mapping.items():
            oil = info["oil"]; b = oil_bucket(oil)
            sp = split[tank]
            guns = []
            for g in info["guns"]:
                hl = init_pump[label].get(g, [])
                il = end_pump[label].get(g, [])
                # 分段口径：正常枪 1 段（旧=新，Jprev=0）；换主板枪 2 段：
                #   J = Σ(期末段_k − 期初段_k) = Jprev(旧表段) + (I − H)(新表段)
                #   H/I 存新表段（起泵码/期末止泵码），Hprev/Iprev 存旧表段，Jprev=旧表段走字
                hp = ip = 0.0; jprev = 0.0
                if not hl and not il:
                    h = i = 0.0
                elif not il:
                    h = i = hl[-1]
                elif not hl:
                    h = 0.0; i = il[-1]
                elif len(hl) == len(il):
                    hp, ip = hl[0], il[0]
                    jprev = r2(sum(il[k] - hl[k] for k in range(len(hl) - 1)))
                    h, i = hl[-1], il[-1]
                elif len(il) > len(hl):
                    hh, ii = hl, il[-len(hl):]
                    hp, ip = hh[0], ii[0]
                    jprev = r2(sum(ii[k] - hh[k] for k in range(len(hh) - 1)))
                    h, i = hh[-1], ii[-1]
                else:  # 新表段尚无读数（换板当日未起字）
                    jprev = r2(sum(il[k] - hl[k] for k in range(len(il))))
                    hp, ip = hl[0], il[0]
                    h = i = hl[-1]
                Jg = r2(jprev + (i - h))
                gun = {"gun_no": g, "H": r2(h), "I": r2(i), "J": Jg, "G": 0.0}
                if len(hl) > 1 or len(il) > 1 or jprev:
                    gun.update({"Jprev": r2(jprev), "Hprev": r2(hp if hp else (hl[0] if hl else 0.0)),
                                "Iprev": r2(ip if ip else (il[0] if il else 0.0))})
                    print(f"[换板分段] {label} {tank} {oil} 枪{g}: 旧段 {fmt0(hp)}→{fmt0(ip)} 走字 {jprev} + 新段 {fmt0(h)}→{fmt0(i)} 走字 {r2(i-h)} = {Jg}")
                guns.append(gun)
            Jt = r2(sum(x["J"] for x in guns))
            D, E, E_today = r2(sp["D"]), r2(sp["E"]), r2(sp["E_today"])
            F, Gv = r2(sp["F"]), r2(sp["G"])
            if guns and Gv:
                guns[0]["G"] = Gv
            # 销售 XS 统一用泵码枪出 ΣJ（账面 K 同口径）
            XS = r2(Jt)
            rec = tank_actual.get((label, tank), {})
            # 期末 QD（与 V2 罐表脱钩）：抽盘实盘期末只认页面液位仪读数 L；
            #   日报期末仅单罐组可直落到罐；多罐组 V20 实际库存列滞后/停更不可靠 → 不拆、QD=0 不冒充
            QD = r2(INV[label]["QM"].get(b, 0.0)) if len(groups[b]) == 1 else 0.0
            K = r2(D + E + F + Gv - XS)
            SYv = r2(QD - K) if QD > 0 else 0.0
            side_out.append({"tank": tank, "oil": oil, "guns": guns,
                             "D": D, "E": E, "F": F, "G_total": Gv,
                             "J_total": Jt, "K": K, "XS": XS, "QD": QD, "SY": SYv,
                             "E_today": E_today,
                             "L": 0.0, "M": None})
        result["sides"][label] = side_out

    Path_out = outfile
    open(Path_out, "w", encoding="utf-8").write(json.dumps(result, ensure_ascii=False, indent=2))
    print("[生成]", Path_out)
    for label, arr in result["sides"].items():
        print("===", label, "===")
        for t in arr:
            print(f"  {t['oil']} {t['tank']}: 枪{','.join(g['gun_no'] for g in t['guns'])} "
                  f"D={t['D']} E={t['E']} J={t['J_total']} K={t['K']}")

if __name__ == "__main__":
    main()
