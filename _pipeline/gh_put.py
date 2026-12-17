# -*- coding: utf-8 -*-
"""用 GitHub Contents API 上传/更新文件（git 克隆被代理拦截时的替代通道）。

用法：
  set GITHUB_TOKEN 后
  python gh_put.py <owner/repo> <branch> <本地目录> <仓库内路径1> [路径2 ...]

- 自动读取远端已有 sha（有则更新，无则新建）
- 逐文件单独提交，提交信息统一
- 只打印每个文件的结果，不回显令牌
"""
# Windows runner 控制台默认非 UTF-8，打印中文会崩；强制 utf-8 输出
import sys as _sys
try:
    _sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    _sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass


import base64
import json
import os
import sys
import urllib.error
import urllib.request

API = 'https://api.github.com'
MSG = os.environ.get('GITHUB_MSG') or 'chore: 更新页面'


def req(method, url, tok, payload=None):
    data = None
    headers = {'Authorization': 'Bearer ' + tok,
               'Accept': 'application/vnd.github+json',
               'User-Agent': 'cockpit-maint'}
    if payload is not None:
        data = json.dumps(payload).encode('utf-8')
        headers['Content-Type'] = 'application/json'
    r = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=60) as resp:
            return resp.status, json.load(resp)
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode('utf-8', 'ignore') or '{}')


def main():
    tok = os.environ.get('GITHUB_TOKEN')
    if not tok:
        print('缺少 GITHUB_TOKEN')
        return 2
    repo, branch, base = sys.argv[1], sys.argv[2], sys.argv[3]
    paths = sys.argv[4:]
    for rel in paths:
        local = os.path.join(base, rel)
        if not os.path.exists(local):
            print('跳过（本地不存在）', rel)
            continue
        url = '%s/repos/%s/contents/%s' % (API, repo, rel)
        st, cur = req('GET', url + '?ref=' + branch, tok)
        sha = cur.get('sha') if st == 200 else None
        raw = open(local, 'rb').read()
        payload = {
            'message': MSG,
            'branch': branch,
            'content': base64.b64encode(raw).decode('ascii'),
        }
        if sha:
            payload['sha'] = sha
        st2, res = req('PUT', url, tok, payload)
        ok = st2 in (200, 201)
        print('%-28s %s  %s' % (rel, 'OK' if ok else 'FAIL %d' % st2,
                                (res.get('commit') or {}).get('sha', res.get('message', ''))[:12]))
    return 0


if __name__ == '__main__':
    sys.exit(main())
