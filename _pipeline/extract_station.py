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
    QCOLS, JHCOLS, DBCOLS, XSCOLS, QMCOLS, SYCOLS = \
        (3,4,5), (13,14,15), (23,24,25), (28,29,30), (33,34,35), (38,39,40)
    OILC = ("0#", "92#", "95#")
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

    # ---- 4) V20罐表：sheetId 映射 + 逐罐累计进货（用于多罐分摊）----
    vinfo = read_range(v20, 1, 0, 2, 0, 1)  # 占位，实际用表名
    vlist = cli_json(["kdocs-cli", "sheet", "get-sheets-info", "--file-id", v20])
    sheet_by_name = {s["sheetName"]: s["sheetId"] for s in vlist["detail"]["sheetsInfo"]}
    def tank_sheet(tank, side_label):
        prefix = "南站" if side_label == "西（南）" else "北站"
        name = prefix + tank
        for nm, sid in sheet_by_name.items():
            if name in nm:
                return sid
        return None

    # 每个罐的累计进货（V20）
    tank_accum = {}
    for label, mapping in sides.items():
        for tank, info in mapping.items():
            sid = tank_sheet(tank, label)
            if not sid:
                tank_accum[(label, tank)] = 0.0
                continue
            Mv = read_range(v20, sid, 339, 351 + acct_seq, 0, 12)
            accum = r2(sum(num(Mv.get((rr, 8), "")) for rr in range(339, 352 + acct_seq)))
            tank_accum[(label, tank)] = accum

    # ---- 5) 组装：任意罐数/枪数，枪按真实映射，库存按油品汇总并对同油品多罐分摊 ----
    result = {"meta": {"station": station, "snapshot_day": actual_day,
                       "data_note": "",   # 抽盘随时抽取，不预设请求日号、不报"未填报"告警
                       "sources": {"枪罐映射": "枪罐对应表",
                                   "泵码": "日报月报sheet1(截至日号%s；页面导入流水后按末笔时刻重取)" % actual_day,
                                   "期初+进货": "库存日报sheet14逐日结账(截至日号%s, 西南结账至%s/东北结账至%s)" % (actual_day, CLOSED_DAY['西（南）'] or '—', CLOSED_DAY['东（北）'] or '—'),
                                   "账面算法": "默认四数口径(账面=期初+进货+调拨+回罐-流水泵码J,损益=液位仪L-账面);当损益出现大额异常且当日有大额进货时,因进货时点晚于抽盘时刻,改用日报结账口径(账面=QD-SY,实盘=QD,损益=SY)",
                                   "V20": "仅三方校验，不作数据源"}},
              "sides": {}}
    for label, mapping in sides.items():
        # 按油品分组，统计每油品罐数用于分摊
        oil_tanks = {}
        for tank, info in mapping.items():
            oil_tanks.setdefault(info["oil"], []).append(tank)
        side_out = []
        for tank, info in mapping.items():
            oil = info["oil"]
            guns = []
            for g in info["guns"]:
                h = init_pump[label].get(g, 0.0)
                i = end_pump[label].get(g, h)
                guns.append({"gun_no": g, "H": r2(h), "I": r2(i), "J": r2(i - h), "G": 0.0})
            Jt = r2(sum(x["J"] for x in guns))
            # 期初/进货：按油品；同油品多罐按V20累计进货比例分摊进货，期初按罐表值(近似用合计/罐数)
            same = oil_tanks[oil]
            total_accum = sum(tank_accum[(label, t)] for t in same)
            share = tank_accum[(label, tank)] / total_accum if total_accum else 1.0 / len(same)
            D = r2(INV[label]["D"].get(oil, 0) / len(same))
            E = r2(INV[label]["E"].get(oil, 0) * share)
            F = r2(INV[label]["F"].get(oil, 0) * share)
            XS = r2(INV[label]["XS"].get(oil, 0) * share)
            # 快照K只用日报自身账：账面=期初+进货+调拨-日报销售 = 期末库存-累计损溢。
            # 与"泵码快照J"(可能只填到早期日号)彻底解耦，消除时点错配造成的万级假差。
            # 注意：此K仅供快照校验；页面运行时由 app.js tankK() 按流水泵码J实时重算(用户四数口径)。
            K = r2(D + E + F - XS)
            # 日报结账口径(存量法)：期末实盘QD、本期损溢SY，均按同一share分摊，与各罐可加总。
            # 抽盘损益以日报账实差为准(账实同期，账自洽残差0)，不拿"11:04液位仪"减"全天账面"。
            QD = r2(INV[label]["QM"].get(oil, 0) * share)
            SYv = r2(INV[label]["SY"].get(oil, 0) * share)
            # 请求日号当天进货按同一share分摊，供前端在"大额进货晚于抽盘时刻"时切换日报结账口径。
            E_today = r2(INV[label]["E_today"].get(oil, 0) * share)
            side_out.append({"tank": tank, "oil": oil, "guns": guns,
                             "D": D, "E": E, "F": F, "G_total": 0.0,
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
