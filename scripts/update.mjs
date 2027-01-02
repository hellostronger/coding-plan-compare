// 每日数据更新脚本（GitHub Actions 定时调用，也可手动 node scripts/update.mjs）
// 职责：
//   1. 若存在 data/pending.json（人工/自动提交的增量修改），按 id 合并进 plans.json 并归档；
//   2. 刷新 data/meta.json 的 lastRun / dataDate；
//   3. 由 workflow 负责 commit + Pages 部署。
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const plansPath = path.join(root, "data", "plans.json");
const metaPath = path.join(root, "data", "meta.json");
const pendingPath = path.join(root, "data", "pending.json");
const archiveDir = path.join(root, "data", "pending-applied");

const now = new Date();
const beijing = new Date(now.getTime() + 8 * 3600 * 1000);
const today = beijing.toISOString().slice(0, 10);

const plans = JSON.parse(await readFile(plansPath, "utf8"));
const meta = existsSync(metaPath)
  ? JSON.parse(await readFile(metaPath, "utf8"))
  : { lastRun: null, dataDate: plans.dataDate, appliedBatches: 0 };

let applied = 0;
if (existsSync(pendingPath)) {
  const pending = JSON.parse(await readFile(pendingPath, "utf8"));
  const items = Array.isArray(pending) ? pending : pending.plans || [];
  const byId = new Map(plans.plans.map(p => [p.id, p]));
  const add = [];
  for (const item of items) {
    const cur = byId.get(item.id);
    if (cur) {
      for (const k of ["price", "multiple", "note", "zone", "plan", "dataDate"]) {
        if (item[k] !== undefined) cur[k] = item[k];
      }
    } else {
      add.push(item);
    }
    applied++;
  }
  plans.plans.push(...add);
  if (add.length) for (const a of add) byId.set(a.id, a);

  plans.dataDate = pending.dataDate || today;
  meta.dataDate = plans.dataDate;
  meta.appliedBatches = (meta.appliedBatches || 0) + 1;

  if (!existsSync(archiveDir)) await mkdir(archiveDir, { recursive: true });
  await rename(pendingPath, path.join(archiveDir, `${beijing.toISOString().replace(/[:.]/g, "-")}.json`));
  console.log(`applied ${applied} pending updates`);
}

meta.lastRun = beijing.toISOString();
await writeFile(plansPath, JSON.stringify(plans, null, 2) + "\n", "utf8");
await writeFile(metaPath, JSON.stringify(meta, null, 2) + "\n", "utf8");
console.log(`ok: plans=${plans.plans.length} dataDate=${plans.dataDate} lastRun=${meta.lastRun}`);
