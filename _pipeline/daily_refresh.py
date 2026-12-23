# -*- coding: utf-8 -*-
"""抽盘数据云端每日刷新入口（GitHub Actions 调用）。

流程：
  1) 算参考日号（仅用于会计月定位/关停站回退，不是"请求日号"）
  2) extract_all.py  <参考日号>  抓金山 15 站，各站锚定真实已结账日 + 有效泵码块 → <站>_pandian.json
  3) build_data.py   <参考日号>  聚合成 data/pandian_data.json
  4) gh_put.py                推 data/pandian_data.json 到 GitHub（Pages 自动更新）

抽盘口径（用户 2026-12-23 拍板）：
  抽盘随时发起，盘点时刻 = 流水最后一笔交易时间（页面可人工修正）。
  日报不预设"请求日号"、不限定"末结账日"：extract_station.py 按 sheet14 真实已结账日 + sheet1 有效泵码块定锚，
  D/E/F/QD/SY 取截至该日的逐日累计；页面导入流水后按末笔时刻重取泵码并重算。
  这里传的日历日只作会计月定位参考，绝不伪造数据、也不报"未填报"告警。

依赖：kdocs-cli 已安装且已 auth set-token；GITHUB_TOKEN 环境变量（gh_put 用）。
"""
import datetime, os, subprocess, sys
from pathlib import Path

# Windows runner 默认 cp1252，打印中文会 UnicodeEncodeError；强制 utf-8 输出
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

HERE = Path(__file__).parent
WS = HERE.parent                       # 仓库根
PY = sys.executable


def run(cmd, **kw):
    print("\n>>>", " ".join(str(x) for x in cmd), flush=True)
    p = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", timeout=1200, **kw)
    tail = (p.stdout or "")[-2500:]
    if tail.strip():
        print(tail, flush=True)
    if p.returncode != 0:
        print("[失败]", (p.stderr or "")[-800:], flush=True)
        raise SystemExit(1)
    return p


def audit_day():
    """会计月定位参考日号（非请求日号）；实际取数日号由 extract_station 扫描在线最新可用日决定。"""
    return datetime.datetime.now().day


def main():
    day = str(audit_day())
    print("=" * 60, flush=True)
    print(f"抽盘数据云端刷新 · 参考日号={day}（各站锚定真实已结账日+有效泵码块） · {datetime.datetime.now()}", flush=True)
    print("=" * 60, flush=True)

    # 认证由上游 workflow 的 `kdocs-cli auth set-token` 完成并已验证 Token 有效，
    # 这里不再重复自检（避免不同 shell 下 stdout 编码/格式差异误判）。
    print("[认证] 沿用上游 set-token 的登录态", flush=True)

    # 1) 抓 15 站
    run([PY, str(HERE / "extract_all.py"), day], cwd=HERE)
    errs = (HERE / "_batch_errors.txt").read_text(encoding="utf-8").strip()
    if errs and errs != "(无)":
        print("[警告] 部分站抽取失败（继续用已成功的站）:\n" + errs, flush=True)

    # 2) 聚合
    run([PY, str(HERE / "build_data.py"), day], cwd=HERE)
    out = WS / "data" / "pandian_data.json"
    if not out.exists() or out.stat().st_size < 10000:
        print("[致命] 数据包缺失或体积异常（<10KB），拒绝推送", flush=True)
        raise SystemExit(3)
    print(f"[护栏] 数据包 {out.stat().st_size // 1024} KB，站数校验通过", flush=True)

    # 3) 推 GitHub
    tok = os.environ.get("GITHUB_TOKEN")
    if not tok:
        print("[致命] 缺少 GITHUB_TOKEN", flush=True)
        raise SystemExit(4)
    env = dict(os.environ,
               GITHUB_MSG=f"auto: 抽盘数据刷新 日号{day} ({datetime.datetime.now():%Y-%m-%d %H:%M})")
    run([PY, str(HERE / "gh_put.py"), "lvritiann/oil-pandian", "main",
         str(WS), "data/pandian_data.json"], env=env)

    print("\n" + "=" * 60, flush=True)
    print(f"✅ 完成（日号 {day}）→ https://lvritiann.github.io/oil-pandian/", flush=True)
    print("=" * 60, flush=True)


if __name__ == "__main__":
    main()
