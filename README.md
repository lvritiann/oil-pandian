# 成品油抽盘工作台

在线抽盘：选站 → 导入数据 → 下钻到罐/枪 → AI 识别液位仪 → 生成抽盘表打印。

**网页（GitHub Pages，直接用）**：数据来自本仓库 `data/pandian_data.json`，零令牌。

## 数据更新（抽盘当天跑一次，或挂计划任务）

```bat
cd /d D:\高速延长公司综合管理平台\_抽盘验证
python refresh_push.py 9      &rem 数字=抽盘日号（9=12-09）
```

链路：抓金山在线 15 站 → 聚合数据包 → 推本仓库 → Pages 约 1 分钟后可取新数。

## 现场资料：拖入即可

- **流水文件（Excel/CSV）**：直接拖到左侧虚线框，或点击选择。
- **液位仪照片**：拖入（支持一次多张），拖拽时框会琥珀高亮。
- 拖入后会显示在下方；照片同时进入识别队列。

> 当前未配归档地址时，文件只在浏览器本地暂存（刷新即丢，仅作本次核对与识别）。
> 需长期留档请配腾讯云存储/云函数归档端点。

## AI 识别液位仪（可选增强）

网页上传照片后点「AI 识别读数」。识别走**本机 API + 视觉大模型**，key 只存本机、不进网页：

```bat
cd /d D:\高速延长公司综合管理平台\_抽盘验证\pandian_webapp\api
set VLM_BASE_URL=https://api.deepseek.com/v1        &rem 三选一：DeepSeek / 智谱GLM / 阿里Qwen
set VLM_API_KEY=sk-xxxx                              &rem 你的 key
set VLM_MODEL=视觉模型名                              &rem 例：deepseek 视觉版 / glm-4v-plus / qwen3-vl-plus
python server.py 8765
```

然后网页顶栏「数据服务地址」填 `http://localhost:8765`（手机/外网用 cloudflared 隧道地址）。

识别结果先展示核对、可手工改数，确认后才填入 L 列并重算盈亏。

## 打印

「生成抽盘表」后打印：A4 横向，西/东各一页，白底正式表单。
