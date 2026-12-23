# -*- coding: utf-8 -*-
"""聚合 15 站抽盘数据 → site/data/pandian_data.json（推 GitHub，供 Pages 网页读取）。

用法: python build_data.py [日号]   默认 9
产物结构:
{ "generated_at": ..., "acct_month": "2026-12",
  "stations": { "南沙": {meta, sides}, ... } }
"""
# Windows runner 控制台默认非 UTF-8，打印中文会崩；强制 utf-8 输出
import sys as _sys
try:
    _sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    _sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


import json, sys, time, datetime
from pathlib import Path

HERE = Path(__file__).parent
STATIONS = ["秦岭", "宁陕", "洋县", "汉中", "富平", "韩城", "富县", "南沙",
            "华山", "白河", "旬阳", "略阳", "玉华宫", "照金", "天汉水城"]


def acct_of(day):
    """会计月：日号 26~31 属次月，1~25 属本月。返回 (年, 月)。"""
    now = datetime.datetime.now()
    if day >= 26:
        return (now.year + 1, 1) if now.month == 12 else (now.year, now.month + 1)
    return now.year, now.month


def snap_str(day):
    y, m = acct_of(day)
    return f"{y:04d}-{m:02d}-{day:02d} 12:00"


def main():
    day = sys.argv[1] if len(sys.argv) > 1 else str(datetime.datetime.now().day)
    day = int(day)
    stations = {}
    missing = []
    for n in STATIONS:
        jp = HERE / f"{n}_pandian.json"
        if not jp.exists():
            missing.append(n); continue
        d = json.loads(jp.read_text(encoding="utf-8"))
        m = d.get("meta", {})
        m["snapshot"] = snap_str(int(m.get("snapshot_day", day)))
        m["station_name"] = n
        stations[n] = d
    # 宁陕命名特例
    if "宁陕" in missing and (HERE / "ningshan_pandian.json").exists():
        d = json.loads((HERE / "ningshan_pandian.json").read_text(encoding="utf-8"))
        m = d.get("meta", {})
        m["snapshot"] = snap_str(int(m.get("snapshot_day", day)))
        m["station_name"] = "宁陕"
        stations["宁陕"] = d
        missing.remove("宁陕")

    out = HERE.parent / "data" / "pandian_data.json"
    out.parent.mkdir(exist_ok=True)
    # 顶层日号取"有实际库存数据"各站的实际取数日号最大值，与 meta 一致；
    # 排除关停站（无 D/E、仅回退参考日号）以免把顶层和页头拉到未结账日。
    actual_days = [int(d.get("meta", {}).get("snapshot_day", day))
                   for d in stations.values()
                   if any(t.get("D", 0) > 0 or t.get("E", 0) > 0
                          for arr in d.get("sides", {}).values() for t in arr)]
    eff_day = max(actual_days) if actual_days else day
    y, mo = acct_of(eff_day)
    payload = {
        "generated_at": time.strftime("%Y-%m-%d %H:%M"),
        "acct_month": f"{y:04d}-{mo:02d}",
        "snapshot_day": eff_day,
        "stations": stations,
    }
    out.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"[生成] {out}  ({out.stat().st_size//1024} KB)")
    print(f"  站数={len(stations)} 缺失={missing or '无'}")

if __name__ == "__main__":
    main()
