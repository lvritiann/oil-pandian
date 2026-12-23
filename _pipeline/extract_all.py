# -*- coding: utf-8 -*-
"""批量提取 15 站抽盘数据（会计月至今，抽盘日号由参数指定）。

用法: python extract_all.py [日号]   默认 9（2026-12-09）
逐站调用 extract_station.py，成功生成 <站名简称>_pandian.json；失败记录到 _batch_errors.txt。
"""
# Windows runner 控制台默认非 UTF-8，打印中文会崩；强制 utf-8 输出
import sys as _sys
try:
    _sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    _sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


import json, subprocess, sys
from pathlib import Path

HERE = Path(__file__).parent
CFG = json.loads((HERE/'stations_config.json').read_text(encoding='utf-8'))
DAY = sys.argv[1] if len(sys.argv)>1 else '9'
errs=[]

for st in CFG['stations']:
    name=st['name']
    out=HERE/f'{name}_pandian.json'
    cmd=[sys.executable, str(HERE/'extract_station.py'), name, str(st['gsheet']),
         st['daily'], st['v20'], DAY, str(out), st.get('v2','')]
    try:
        p=subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', timeout=180)
        if p.returncode==0 and out.exists():
            d=json.loads(out.read_text(encoding='utf-8'))
            sides=d.get('sides',{})
            cnt='/'.join(f"{s}{len(t)}罐" for s,t in sides.items())
            nz=sum(1 for arr in sides.values() for t in arr if any(g.get('I',0) for g in t.get('guns',[])))
            print(f"[OK] {name:6s} {cnt}  有泵码罐数={nz}")
        else:
            errs.append(f"{name}: returncode={p.returncode} {p.stderr[:200]}")
            print(f"[FAIL] {name}: {p.stdout[-200:]} {p.stderr[:200]}")
    except Exception as e:
        errs.append(f"{name}: {type(e).__name__} {e}")
        print(f"[FAIL] {name}: {e}")

(HERE/'_batch_errors.txt').write_text('\n'.join(errs) or '(无)', encoding='utf-8')
print('\n失败数:', len(errs))
