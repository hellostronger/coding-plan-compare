// 定价页监控（双模式）
//   A. LLM 模式（配置 LLM_API_KEY 时启用，沿用 github-trending-weekly 的同一套 secrets）
//      → 抓页面正文交给模型，抽取结构化套餐/价格 JSON；价格是原子事实，可直接落库；
//        倍增倍数（multiple）依赖额度口径，永远保持人工确认。
//   B. 正则回退（无 key 或模型失败）→ 抽取页面金额集合做指纹比对，只报警不改数。
//
// 两者都会：变动写入 data/PRICE_ALERT.md（workflow 据此开 issue）+ Actions Summary。
import { readFile, writeFile, appendFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const root = process.cwd();
const sources = JSON.parse(await readFile(path.join(root, "data", "sources.json"), "utf8"));
const plansPath = path.join(root, "data", "plans.json");
const hashPath = path.join(root, "data", "page-hashes.json");
const extractPath = path.join(root, "data", "llm-extract.json");
const plans = JSON.parse(await readFile(plansPath, "utf8"));
const state = existsSync(hashPath) ? JSON.parse(await readFile(hashPath, "utf8")) : {};

const LLM = {
  key: process.env.LLM_API_KEY || "",
  baseUrl: (process.env.LLM_BASE_URL || "https://open.bigmodel.cn/api/paas/v4").replace(/\/+$/, ""),
  model: process.env.LLM_MODEL || "glm-4-flash",
};

const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

async function grab(url) {
  let lastErr;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml", "accept-language": "en-US,en;q=0.9" },
        signal: AbortSignal.timeout(12000),
        redirect: "follow",
      });
      if (res.ok) return res.text();
      lastErr = `HTTP ${res.status}`;
      if (res.status < 500) break;
    } catch (e) {
      lastErr = e.message;
    }
    if (attempt === 1) await new Promise(r => setTimeout(r, 1200));
  }
  throw new Error(lastErr);
}

// 总时长预算：超时后跳过剩余源，保证每天都能在合理时间内产出结果
const DEADLINE = Date.now() + 9 * 60 * 1000;
const budgetLeft = () => Date.now() < DEADLINE;

function toText(html) {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

// 按 candidates 顺序尝试，返回第一个能抓到正文的 URL
async function grabWithFallback(s) {
  const urls = s.candidates?.length ? s.candidates : [s.url];
  const errs = [];
  let renderBudget = s.render ? 1 : 0; // 每个源最多一次浏览器渲染，避免候选×渲染爆炸
  for (const u of urls) {
    try {
      const html = await grab(u);
      const text = toText(html);
      if (text.length < 400) {
        errs.push(`${u}: 正文过短(${text.length})`);
        continue;
      }
      // 静态 HTML 里没有金额 → 价格是 JS 渲染的，交给浏览器
      if (s.render && renderBudget > 0 && amounts(text).length === 0) {
        renderBudget--;
        const rendered = await renderText(u);
        if (rendered && amounts(rendered).length > 0) {
          console.log(`render ${s.id} ← ${u}`);
          return { url: u, text: rendered };
        }
        errs.push(`${u}: 渲染后仍无金额`);
        continue;
      }
      if (u !== urls[0]) console.log(`fallback ${s.id} → ${u}`);
      return { url: u, text };
    } catch (e) {
      errs.push(`${u}: ${e.message}`);
      // 整站拒绝非浏览器 UA 时，用唯一一次渲染预算兜底
      if (renderBudget > 0) {
        renderBudget--;
        try {
          const rendered = await renderText(u);
          if (rendered && rendered.length > 400) {
            console.log(`render-rescue ${s.id} ← ${u}`);
            return { url: u, text: rendered };
          }
        } catch (e2) {
          errs.push(`${u}(render): ${e2.message}`);
        }
      }
    }
  }
  throw new Error(errs.join("; ").slice(0, 220));
}

// Playwright 兜底（仅装了 playwright 时启用；未安装则抛错回退）
let browserPromise = null;
async function getBrowser() {
  if (!browserPromise) {
    browserPromise = (async () => {
      const { chromium } = await import("playwright");
      return chromium.launch({ args: ["--no-sandbox", "--disable-dev-shm-usage"] });
    })();
  }
  return browserPromise;
}

async function closeBrowser() {
  if (!browserPromise) return;
  try {
    const b = await browserPromise;
    await b.close();
  } catch { /* ignore */ }
  browserPromise = null;
}

async function renderText(url) {
  const browser = await getBrowser();
  const page = await browser.newPage({ userAgent: UA, viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 25000 });
    await page.waitForTimeout(2500); // 等 SPA 渲染出价格
    const text = await page.evaluate(() => document.body?.innerText || "");
    return text.replace(/\s+/g, " ").trim();
  } finally {
    await page.close().catch(() => {});
  }
}

// ---------- A. LLM 抽取 ----------
async function llmExtract(name, text) {
  const prompt = `你是定价数据抽取器。下面是一个 AI 产品定价页的正文文本。
请抽取页面中出现的「订阅套餐」及其价格，只输出 JSON，不要任何解释。

要求：
- 只抽取确定的订阅套餐（月度/年度/一次性），不确定的不要编；
- price 为数字，currency 为 USD/CNY 等；interval 为 month/year/one-time；
- 若价格为区间或"起"，把最低价填入 price 并在 raw 里保留原文；
- 最多 12 条，按价格升序；
- 页面里没有价格就输出 []。

输出格式：
{"plans":[{"name":"套餐名","price":19.99,"currency":"USD","interval":"month","raw":"原文价格片段"}]}

产品：${name}
页面正文：
${text.slice(0, 26000)}`;

  const res = await fetch(`${LLM.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${LLM.key}` },
    body: JSON.stringify({
      model: LLM.model,
      messages: [{ role: "user", content: prompt }],
      temperature: 0.1,
      response_format: { type: "json_object" },
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error(`LLM HTTP ${res.status} ${(await res.text()).slice(0, 160)}`);
  const data = await res.json();
  const raw = data.choices?.[0]?.message?.content || "{}";
  const json = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  const list = Array.isArray(json.plans) ? json.plans : [];
  return list
    .filter(p => p && p.name && typeof p.price === "number" && Number.isFinite(p.price))
    .slice(0, 12);
}

// ---------- B. 正则回退 ----------
function amounts(text) {
  const set = new Set();
  const re = /(?:\$|USD\s?|US\$)\s?(\d{1,4}(?:[.,]\d{1,4})?)|(\d{1,4}(?:\.\d{1,2})?)\s?(?:元|美元)/gi;
  let m;
  while ((m = re.exec(text))) {
    const v = (m[1] || m[2] || "").replace(/,/g, "");
    if (v) set.add(String(parseFloat(v)));
  }
  return [...set].sort((a, b) => parseFloat(a) - parseFloat(b));
}

// ---------- 主流程 ----------
const alerts = [];
const failed = [];
const okSources = [];
const extracted = { generatedAt: new Date().toISOString(), model: LLM.key ? LLM.model : null, sources: {} };

for (const s of sources) {
  if (!budgetLeft()) {
    failed.push(`${s.id}: 跳过（超出 9 分钟预算）`);
    continue;
  }
  try {
    const { url: usedUrl, text } = await grabWithFallback(s);
    if (usedUrl !== s.url) s.url = usedUrl; // 记录实际可用地址（回写到 sources 由人工/pending 决定）

    if (LLM.key) {
      // —— LLM 模式
      let list;
      try {
        list = await llmExtract(s.name, text);
      } catch (e) {
        console.log(`llm-fail ${s.id}: ${e.message} → 回退正则`);
        list = null;
      }
      if (list && list.length) {
        extracted.sources[s.id] = { url: s.url, plans: list, via: "llm" };
        // 与当前数据对比：同 vendor 下 price 变化 → 报警（倍数不动，等人工确认）
        const sameVendor = plans.plans.filter(p => p.vendor === s.id);
        const diffs = [];
        for (const cur of sameVendor) {
          const cand = list.find(x => norm(x.name) === norm(cur.plan)) ||
            list.find(x => Math.abs(x.price - cur.price) < 0.01);
          if (cand && Math.abs(cand.price - cur.price) >= 0.5 && cand.currency === "USD") {
            diffs.push(`  - ${cur.plan}：$${cur.price} → $${cand.price}（页面原文「${(cand.raw || "").slice(0, 40)}」）`);
          }
        }
        if (diffs.length) alerts.push(`- **${s.name}** — ${s.url}\n${diffs.join("\n")}`);
        okSources.push(`${s.id}(llm:${list.length})`);
        console.log(`ok ${s.id} llm-plans=${list.length} diffs=${diffs.length}`);
      } else if (list === null || list.length === 0) {
        // 回退正则
        const vals = amounts(text);
        const fp = createHash("sha256").update(vals.join(",")).digest("hex").slice(0, 16);
        const prev = state[s.id];
        if (prev?.fingerprint && prev.fingerprint !== fp && vals.length) {
          alerts.push(`- **${s.name}** — ${s.url}\n  - 金额集合变动：${vals.slice(0, 12).join(", ")}（模型未抽出结构化价格，需人工看）`);
        }
        state[s.id] = { fingerprint: fp, values: vals, checkedAt: new Date().toISOString(), via: "regex" };
        okSources.push(`${s.id}(regex:${vals.length})`);
        console.log(`ok ${s.id} regex-amounts=${vals.length}`);
      }
    } else {
      // —— 纯正则模式
      const vals = amounts(text);
      if (!vals.length) {
        failed.push(`${s.id}: 页面未渲染出金额（可能需 JS 或登录）`);
        continue;
      }
      const fp = createHash("sha256").update(vals.join(",")).digest("hex").slice(0, 16);
      const prev = state[s.id];
      if (prev?.fingerprint && prev.fingerprint !== fp) {
        const added = vals.filter(v => !(prev.values || []).includes(v));
        const removed = (prev.values || []).filter(v => !vals.includes(v));
        alerts.push(
          `- **${s.name}** — ${s.url}\n  - 新增：${added.length ? added.join(", ") : "—"}\n  - 消失：${removed.length ? removed.join(", ") : "—"}`
        );
      }
      state[s.id] = { fingerprint: fp, values: vals, checkedAt: new Date().toISOString(), via: "regex" };
      okSources.push(`${s.id}(regex:${vals.length})`);
      console.log(`ok ${s.id} amounts=${vals.length}`);
    }
  } catch (e) {
    failed.push(`${s.id}: ${e.message}`);
    console.log(`fail ${s.id}: ${e.message}`);
  }
}

function norm(s) { return String(s).toLowerCase().replace(/[\s\-_·]/g, ""); }

// 关闭浏览器实例，否则 Node 进程不会退出（CI 里会一直挂到 step 超时）
await closeBrowser();

await writeFile(hashPath, JSON.stringify(state, null, 2) + "\n", "utf8");
if (Object.keys(extracted.sources).length) {
  await writeFile(extractPath, JSON.stringify(extracted, null, 2) + "\n", "utf8");
}

// 运行报告落到仓库里，站点可展示；也便于日志被截断时排查
await writeFile(
  path.join(root, "data", "monitor-report.json"),
  JSON.stringify(
    {
      checkedAt: new Date().toISOString(),
      mode: LLM.key ? `llm:${LLM.model}` : "regex",
      ok: okSources,
      failed,
      alerts: alerts.length,
    },
    null,
    2
  ) + "\n",
  "utf8"
);

const summaryPath = process.env.GITHUB_STEP_SUMMARY;
if (summaryPath) {
  const lines = [
    "### 定价页监控",
    `- 模式：${LLM.key ? `LLM（${LLM.model}）` : "正则回退（未配置 LLM_API_KEY）"}`,
    `- 成功：${okSources.join(", ") || "无"}`,
    `- 失败：${failed.length} 个`,
    `- 价格变动：${alerts.length} 个`,
    failed.length ? `\n<details><summary>失败明细</summary>\n\n${failed.map(f => "- " + f).join("\n")}\n\n</details>` : "",
  ];
  await appendFile(summaryPath, lines.join("\n") + "\n", "utf8");
}

if (alerts.length) {
  const body =
    "# ⚠️ 官方定价页检测到价格变动\n\n以下来源与当前 `data/plans.json` 不一致，请人工核对：\n\n" +
    alerts.join("\n\n") +
    "\n\n---\n\n> 说明：**价格是原子事实，倍数不是**——价格变动不等于性价比变动（套餐额度、可用模型也可能同时调整），因此倍数需人工确认。\n> 核对后改 `data/pending.json`（格式见 README），下次定时任务自动合并上线。\n" +
    (failed.length ? `\n本次抓取失败（未参与对比）：\n${failed.map(f => "- " + f).join("\n")}\n` : "");
  await writeFile(path.join(root, "data", "PRICE_ALERT.md"), body, "utf8");
  console.log(`CHANGED ${alerts.length}`);
} else {
  console.log(`no price changes (ok=${okSources.length} failed=${failed.length})`);
}
