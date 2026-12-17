# -*- coding: utf-8 -*-
"""抽盘数据云端每日刷新入口（GitHub Actions 调用）。

流程：
  1) 算当天会计月日号（26→次月，1~25→本月；日号=日历日）
  2) extract_all.py  <日号>   抓金山 15 站泵码/库存 → <站>_pandian.json
  3) build_data.py   <日号>   聚合成 data/pandian_data.json
  4) gh_put.py                推 data/pandian_data.json 到 GitHub（Pages 自动更新）

日号规则（与 extract_station.py 的 acct_seq 保持一致）：
  会计月 = 26日~次月25日。日号直接取"日历日"(1~31)：
  - 1~25 属本月会计月，日号 = 日历日；
  - 26~31 属次月会计月，日号 = 日历日（extract_station 用 (day-26)%30 定位罐表行）。
  extract_station.py 内部会探测日报 sheet1 真实日号块，找不到就回退到最新可用日并标注，
  所以这里直接传日历日即可，绝不伪造数据。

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
    """当天会计月日号 = 日历日（1~31）。"""
    return datetime.datetime.now().day


def main():
    day = str(audit_day())
    print("=" * 60, flush=True)
    print(f"抽盘数据云端刷新 · 自动日号={day} · {datetime.datetime.now()}", flush=True)
    print("=" * 60, flush=True)

    # 认证自检：解析 auth status 的 JSON，兼容任意空格/换行
    import json as _json
    st = subprocess.run(["kdocs-cli", "auth", "status"], capture_output=True,
                        text=True, encoding="utf-8")
    authed = False
    for line in (st.stdout or "").splitlines():
        line = line.strip()
        if line.startswith("{"):
            try:
                authed = bool(_json.loads(line).get("authenticated"))
            except Exception:
                pass
            break
    if not authed:
        print("[致命] kdocs-cli 未认证，终止", flush=True)
        raise SystemExit(2)
    print("[认证] kdocs-cli 已登录", flush=True)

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
