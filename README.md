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
2. 刷新 `data/meta.json`（lastRun / dataDate）；
3. 有变更自动 commit，并重新部署 GitHub Pages。

**日常更新数据的方式**：直接在 GitHub 网页上编辑/新建 `data/pending.json`（格式见下），等当天定时任务跑，或到 Actions 页手动点 "Run workflow" 立即生效。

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

## 本地预览

```bash
npx serve .        # 或 python -m http.server
```

直接双击 index.html 也可以（fetch 本地 json 在 file:// 下会被浏览器拦，起个本地服务更稳）。
