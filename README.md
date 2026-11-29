# coding-plan-compare

AI Coding 订阅性价比天梯图：横轴月费，纵轴「每 1 美元订阅费能撬动的 API 价值倍数」（API $ per $1）。图上 34 个点对应 34 个方案的档位明细，全部列出。

线上地址：**https://hellostronger.github.io/coding-plan-compare/**

## 数据口径

- 来源：Adam Holter（Ironwood AI CTO）2026-11-28 定价散点图，倍数为估算值；
- 各方案按其「当前最划算的模型」计算；Claude / ChatGPT / Google 计入近 30 天重置窗口与 banked credits；Gemini 初步估算；
- 标注「档位名推断」的条目（Tencent / Xiaomi / ChatGPT Pro 部分档）为依图中点位推断，未必与官方命名一致；
- 充值前以各家官网实时规则为准。

## 每日定时更新

GitHub Actions 每天北京时间 08:30（UTC 00:30）自动运行 [daily-update.yml](.github/workflows/daily-update.yml)：

1. `scripts/update.mjs` 合并 `data/pending.json`（若存在）→ 归档到 `data/pending-applied/`；
2. `scripts/monitor.mjs` 抓取 `data/sources.json` 里各家官方定价页，与 `data/page-hashes.json` 对比；
3. 页面内容有变化 → 生成 `data/PRICE_ALERT.md` 并**自动开 issue**，提醒人工核对；
4. 刷新 `data/meta.json`，有变更自动 commit 并重新部署 Pages。

### 价格监控的边界（重要）

监控抓的是**页面内容哈希**，不是结构化价格。所以：

- 网页改版、改文案、加活动 banner 都会触发报警 → **误报正常，宁多勿漏**；
- 抓不到或需要登录的页面（如腾讯云控制台价目）会记录到失败列表，不参与对比；
- 真正的倍数仍来自人工核对 Adam Holter 的图与新价格，脚本只负责「提醒你去看」。

### 更新数据

在 GitHub 网页直接编辑/新建 `data/pending.json`，等定时任务跑或手动点 "Run workflow"：

```json
{
  "dataDate": "2026-12-05",
  "plans": [
    { "id": "claude-pro", "multiple": 95, "note": "12 月新口径" },
    { "id": "tencent-std", "price": 25 }
  ]
}
```

- `id` 对应 `data/plans.json` 里的方案 id（存在则改，不存在则新增）；
- 支持字段：`plan` / `price` / `multiple` / `zone` / `note` / `dataDate`。

### 数据可信度说明

- 倍数为**目测读图估算**，1× 附近的点误差约 ±0.1×，因此不做「0.9× vs 1.0×」这种精度区分；
- 标注「档位名推断」的条目（Tencent / Xiaomi / ChatGPT Pro 部分档）名称按图中点位推断，未必与官方命名一致。

## 本地预览

```bash
npx serve .        # 或 python -m http.server
```

直接双击 index.html 也可以（fetch 本地 json 在 file:// 下会被浏览器拦，起个本地服务更稳）。
