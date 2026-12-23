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

def main():
    station, gsheet, daily, v20, day, outfile = sys.argv[1:7]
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
        gn, qt = (1, 7) if side_label == "西（南）" else (10, 16)
        out = {}
        for r in rows:
            g = M.get((r, gn), "").strip()
            v = num(M.get((r, qt), ""))
            if g and g != "0" and v:
                out[g] = v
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

    # ---- 4) 逐罐实际值（用户拍板：不做加权分摊，直接用实际）----
    # 同油品多罐时每罐直接取实际台账：
    #   D  = V20 罐表该罐首日期初 col9（缺失/为0时回退前一日期末账面 col10）
    #   E  = 收油统计表该罐「卸入罐号」入库体积逐笔合计（收油表缺该罐时回退 V20 罐表 col8）
    #   XS = V20 罐表该罐累计当日销售 col1；QD = V20 罐表该罐末日实际库存 col3
    #   单罐油品（该侧该油品只有 1 个罐）直接取日报 sheet14 该侧该油品实际值。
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
        f"{lab[:2]}{t} D={tank_actual[(lab, t)]['D']} E20={tank_actual[(lab, t)]['E_v20']}"
        for lab, mp in sides.items() for t in mp))

    # 4b) 收油统计表逐笔入库：按「卸入罐号」归集到罐（cols: 0日期 1油品 7入库体积 10卸入罐号）
    sy_by_code, sy_today_by_code = {}, {}
    sy_window_rows = 0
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
                sy_window_rows += 1
                sy_by_code[code] = sy_by_code.get(code, 0.0) + vol
                if ds[:10] == end_iso:
                    sy_today_by_code[code] = sy_today_by_code.get(code, 0.0) + vol
    print(f"[收油表] 区间 {start_iso}..{end_iso} 记录 {sy_window_rows} 条，按罐合计: " +
          ", ".join(f"{k}={r2(v)}" for k, v in sorted(sy_by_code.items())))

    # ---- 5) 组装：任意罐数/枪数，枪按真实映射；逐罐实际值，不做加权分摊 ----
    oil_bucket = lambda o: "-10#" if str(o).startswith("-") else o   # -20#/-10# 归日报负号柴油列
    result = {"meta": {"station": station, "snapshot_day": actual_day,
                       "data_note": "",   # 抽盘随时抽取，不预设请求日号、不报"未填报"告警
                       "sources": {"枪罐映射": "枪罐对应表",
                                   "泵码": "日报月报sheet1(截至日号%s；页面导入流水后按末笔时刻重取)" % actual_day,
                                   "期初+进货": "逐罐实际值：单罐油品取日报sheet14该侧该油品实际值；同油品多罐取 V20罐表逐罐期初/销售/期末实际库存 + 收油统计表按卸入罐号逐笔实际入库（不做加权分摊）；日报结算截至日号%s(西南%s/东北%s)" % (actual_day, CLOSED_DAY['西（南）'] or '—', CLOSED_DAY['东（北）'] or '—'),
                                   "账面算法": "纯四数口径(J=流水泵码I-H,账面K=期初D+进货E+调拨/回罐F+回罐G-ΣJ,损益M=液位仪L-K);系统不自动修正,当天进货晚于抽盘时刻时由操作员在页面【入库核对】逐笔手动剔除当天进货",
                                   "V20": "同油品多罐时逐罐实际值直接取自 V20 罐表(期初col9/销售col1/实际库存col3)与收油统计表(卸入罐号+入库体积)，不再按权重分摊；单罐油品直接取日报"}},
              "sides": {}}
    for label, mapping in sides.items():
        groups = {}
        for tank, info in mapping.items():
            groups.setdefault(oil_bucket(info["oil"]), []).append(tank)
        # 每个多罐油品组判断收油表是否有该组实际记录（有则用收油逐罐实际入库，无则回退 V20 罐表 col8）
        group_use_sy = {}
        group_D_fb = {}
        for b, ts in groups.items():
            group_use_sy[b] = sum(sy_by_code.get(tank_code.get((label, t), ""), 0.0) for t in ts) > 0
            # 期初一致性兜底：V20 罐表个别站整列缺值/跳变（秦岭西站期初全空、东站 3# 期初 44,913 跳变），
            # 多罐组 V20 实际期初合计为 0 或偏离日报期初 ±25% 时，按日报期初均分（无逐罐可信实际值时的保底）
            d_sum = sum(tank_actual.get((label, t), {}).get("D", 0.0) for t in ts)
            d_daily = INV[label]["D"].get(b, 0.0)
            fb = len(ts) > 1 and d_daily > 0 and (d_sum <= 0 or d_sum > d_daily * 1.25 or d_sum < d_daily * 0.75)
            group_D_fb[b] = fb
            if fb:
                print(f"[期初兜底] {label} {b} V20逐罐期初合计={r2(d_sum)} 与日报期初={r2(d_daily)} 偏差过大/缺失 → 按日报期初均分")
        side_out = []
        for tank, info in mapping.items():
            oil = info["oil"]; b = oil_bucket(oil)
            guns = []
            for g in info["guns"]:
                h = init_pump[label].get(g, 0.0)
                i = end_pump[label].get(g, h)
                guns.append({"gun_no": g, "H": r2(h), "I": r2(i), "J": r2(i - h), "G": 0.0})
            Jt = r2(sum(x["J"] for x in guns))
            single = len(groups[b]) == 1
            if single:
                # 该侧该油品只有 1 个罐：日报实际值就是该罐实际值，无需任何分摊
                D = r2(INV[label]["D"].get(b, 0))
                E = r2(INV[label]["E"].get(b, 0))
                F = r2(INV[label]["F"].get(b, 0))
                XS = r2(INV[label]["XS"].get(b, 0))
                QD = r2(INV[label]["QM"].get(b, 0))
                E_today = r2(INV[label]["E_today"].get(b, 0))
                SYv = r2(INV[label]["SY"].get(b, 0))
            else:
                # 同油品多罐：逐罐实际值，不做加权分摊
                rec = tank_actual.get((label, tank), {})
                if group_D_fb.get(b):
                    D = r2(INV[label]["D"].get(b, 0.0) / len(groups[b]))
                else:
                    D = r2(rec.get("D", 0.0))
                if group_use_sy.get(b):
                    code = tank_code.get((label, tank), "")
                    E = r2(sy_by_code.get(code, 0.0))
                    E_today = r2(sy_today_by_code.get(code, 0.0))
                else:
                    E = r2(rec.get("E_v20", 0.0))
                    E_today = r2(rec.get("E_today_v20", 0.0))
                F = 0.0
                if INV[label]["F"].get(b, 0):
                    print(f"[WARN] {label} {b} 日报有调拨/回罐 {INV[label]['F'][b]} 但该油品为多罐且无逐罐实际调拨，按0处理")
                XS = r2(rec.get("XS", 0.0))
                QD = r2(rec.get("QD", 0.0))
                SYv = r2(QD - (D + E + F - XS))
            K = r2(D + E + F - XS)
            side_out.append({"tank": tank, "oil": oil, "guns": guns,
                             "D": D, "E": E, "F": F, "G_total": 0.0,
                             "J_total": Jt, "K": K, "XS": XS, "QD": QD, "SY": SYv,
                             "E_today": E_today,
                             "L": 0.0, "M": None})
        result["sides"][label] = side_out

    # ---- 6) 站方确认覆盖（station_overrides.json，按会计月生效） ----
    ov_path = Path(__file__).with_name("station_overrides.json")
    if ov_path.exists():
        try:
            ov_all = json.loads(ov_path.read_text(encoding="utf-8"))
            ov = ov_all.get(station)
            acct_ym = end_iso[:7]
            if ov and str(ov.get("acct_month", "")) == acct_ym:
                result["meta"].setdefault("sources", {})["站方确认值"] = (ov.get("source") or "站方确认") + "；D/E/F/G/枪出 已按站方确认值锁定"
                locks = {sd: set(str(x) for x in gs) for sd, gs in (ov.get("lock_guns") or {}).items()}
                for side, arr in result["sides"].items():
                    for t in arr:
                        for g in t.get("guns", []):
                            if str(g.get("gun_no")) in locks.get(side, set()):
                                g["lockI"] = True
                        o = (ov.get("tanks") or {}).get(f"{side}|{t['tank']}")
                        if not o:
                            continue
                        if "D" in o: t["D"] = r2(float(o["D"]))
                        if "E" in o: t["E"] = r2(float(o["E"]))
                        if "F" in o: t["F"] = r2(float(o["F"]))
                        if "G" in o:
                            gv = r2(float(o["G"]))
                            for g in t.get("guns", []): g["G"] = 0.0
                            if t.get("guns"): t["guns"][0]["G"] = gv
                            t["G_total"] = gv
                        if "J" in o:
                            target = r2(float(o["J"]))
                            cur = r2(sum(float(g.get("J", 0.0)) for g in t.get("guns", [])))
                            delta = r2(target - cur)
                            if abs(delta) >= 0.005:
                                # 差额优先放在未锁定的有效枪上（H 反向微调），流水覆盖 I 后 J 仍精确等于目标
                                cands = [g for g in t.get("guns", []) if not g.get("lockI") and abs(float(g.get("J", 0.0))) > 0.001]
                                if not cands:
                                    cands = [g for g in t.get("guns", []) if abs(float(g.get("J", 0.0))) > 0.001] or t.get("guns", [])[:1]
                                g0 = cands[0]
                                g0["H"] = r2(float(g0["H"]) - delta)
                                g0["J"] = r2(float(g0["I"]) - float(g0["H"]))
                            for g in t.get("guns", []):
                                g["J"] = r2(float(g["I"]) - float(g["H"]))
                            t["J_total"] = r2(sum(float(g["J"]) for g in t.get("guns", [])))
                        Gt = r2(sum(float(g.get("G", 0.0)) for g in t.get("guns", [])))
                        if t.get("J_total") is not None:
                            t["XS"] = t["J_total"]
                        t["K"] = r2(float(t["D"]) + float(t["E"]) + float(t["F"]) + Gt - float(t.get("XS", 0.0)))
                        if t.get("QD"):
                            t["SY"] = r2(float(t["QD"]) - t["K"])
                        print(f"[站方覆盖] {side} {t['tank']}: D={t['D']} E={t['E']} F={t['F']} G={Gt} J={t.get('J_total')} K={t['K']}")
        except Exception as _e:
            print(f"[WARN] station_overrides.json 应用失败: {_e}")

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
