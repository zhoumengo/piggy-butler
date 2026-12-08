// Run after npm.cmd run build: node scripts/smoke-inventory.cjs
const assert = require("node:assert/strict");
const smoke = require("./electron-smoke.cjs");

// Executes in the production renderer. Every mutation below originates from a visible form or button.
async function verifyWindow({ ledger, baseUrl }, { api, check, all, scope, wait, findButton, click, field, fill, toggle, closed }) {
  const batch = (name, zone) => all(".stock-batch").find((el) => el.getAttribute("aria-label") === name + " · " + zone);
  const rows = () => all(".stock-linked-row", scope());
  const bills = () => api.transactions.list({ page: 1, pageSize: 10 });
  const chip = (label, days, root = scope()) => click("+" + days + "天", root.querySelector('[aria-label="' + label + '快捷日期"]'));
  const badge = () => document.querySelector(".stock-nav-badge");
  async function expectBadge(level, count) {
    await wait("navigation badge " + level + " / " + count, () => {
      const el = badge();
      if (!count) return !el;
      if (el?.dataset.alert !== level || el.textContent !== String(count)) return false;
      const [red, green, blue] = getComputedStyle(el).backgroundColor.match(/\d+/g).map(Number);
      return red > green && (level === "expired" ? blue > green : green > blue);
    });
  }
  function shift(date, days) {
    const value = new Date(date + "T00:00:00Z");
    value.setUTCDate(value.getUTCDate() + days);
    return value.toISOString().slice(0, 10);
  }

  check((await api.getMeta()).dataDir === ledger, "isolated temporary data directory");
  await expectBadge("", 0);
  await click("+ 记一笔");
  const today = field("记账日期").value;
  await fill("记账日期", shift(today, -8));
  await fill("金额（元）", "120.00");
  await fill("备注（选填）", "超市买菜");
  await fill("子标签", "买菜");
  await toggle("同时入库到食材库");
  check(rows().length === 1 && scope().classList.contains("wide"), "one row in wide dialog");
  const first = rows()[0];
  check(field("品名", first).value === "超市买菜" && field("成本（元）", first).value === "120.00" &&
    field("食材小类", first).selectedOptions[0].textContent === "蔬菜", "bill defaults");
  await fill("品名", "牛腩", first);
  await fill("存储分区", "冰柜", first);
  await fill("食材小类", "肉禽蛋", first);
  await fill("重量（g）", "2000", first);
  await fill("份数（选填）", "4", first);
  await fill("份数单位", "袋", first);
  await fill("成本（元）", "100", first);
  await chip("保质期", 14, first);
  await click("再加一样食材");
  const second = rows()[1];
  check(!field("成本（元）", second).value, "extra row does not copy the whole bill amount");
  await fill("品名", "青菜", second);
  await fill("存储分区", "冰箱冷藏", second);
  await fill("成本（元）", "20.00", second);
  await chip("保质期", 7, second);
  check(field("保质期", second).value === shift(today, -1), "expiry chip uses transaction date");
  await toggle("保存并继续记一笔");
  await click("保存账单");
  await wait("invalid second weight", () => scope().querySelector("[role=alert]")?.textContent.includes("重量"));
  check((await bills()).total === 0 && !(await api.inventory.listBatches()).length && !(await api.inventory.listMovements()).length,
    "invalid second item rolls back bill, batches and movements");
  await fill("重量（g）", "300", second);
  await click("保存账单");
  await wait("keep-open reset", () => rows().length === 1 && !field("金额（元）").value);
  check(!field("品名", rows()[0]).value && !field("成本（元）", rows()[0]).value && !field("备注（选填）").value, "empty next bill");
  await fill("大类", "交通");
  check(field("同时入库到食材库"), "manual link outside food");
  await click("收入");
  check(!field("同时入库到食材库") && !rows().length, "income cannot link stale rows");
  await click("关闭");
  await expectBadge("expired", 2);
  all(".nav-item").find((el) => el.textContent.startsWith("食材库存")).click();
  await expectBadge("", 0);
  await click("统计看板");
  await expectBadge("", 0);
  await click("食材库存");
  const receipt = await bills();
  const purchased = await api.inventory.listBatches();
  check(receipt.total === 1 && receipt.items[0].amount_cents === 12000 && purchased.length === 2 &&
    purchased.every((b) => b.transaction_id === receipt.items[0].id), "one expense and two linked items");

  await click("分区与品类管理");
  await click("添加存储分区");
  await fill("名称", "冰柜1层");
  await fill("保质期提前预警（天）", "9");
  await fill("温区类型", "冰柜");
  check(field("保质期提前预警（天）").value === "9" && field("赏味期提前预警（天）").value === "14",
    "keep custom thresholds while applying temperature defaults to untouched fields");
  await click("保存");
  await wait("saved custom zone thresholds", () => all(".stock-catalog-list li", scope()).some((row) =>
    row.textContent.includes("冰柜1层") && row.textContent.includes("保质期提前 9 天") && row.textContent.includes("赏味期提前 14 天")));
  await click("关闭");
  await click("移库/解冻", await wait("beef batch", () => batch("牛腩", "冰柜")));
  await fill("目标分区", "冰柜1层");
  await click("确认移库");
  await closed();
  const source = await wait("custom zone batch", () => batch("牛腩", "冰柜1层"));
  await click("取用", source);
  await click("部分取用");
  await fill("操作重量（g）", "500");
  await fill("扣减份数（选填）", "1");
  check(scope().querySelector(".stock-preview").textContent.includes("1500g"), "consume preview");
  await click("确认取用");
  await closed();
  await wait("same card refreshed in place", () => source.isConnected && source.textContent.includes("1500g") && source.textContent.includes("3 / 4 袋"));
  await click("移库/解冻", source);
  await click("拆分部分移库");
  await fill("操作重量（g）", "500");
  await fill("扣减份数（选填）", "1");
  await fill("目标分区", "冰箱冷藏");
  await chip("移库后最佳赏味期", 2);
  await chip("移库后保质期", 3);
  await click("确认移库");
  await closed();
  const moved = await api.inventory.listBatches();
  const child = moved.find((b) => b.source_batch_id);
  check(child.zone_name === "冰箱冷藏" && child.remaining_weight_g === 500 && child.remaining_count === 1 &&
    child.cost_cents === 2500 && child.transaction_id === receipt.items[0].id &&
    child.expiry_date === shift(today, 3) && child.best_before_date === shift(today, 2), "split and defrost dates");
  await click("流水", source);
  await wait("source movement history", () => all("tbody tr", scope()).some((el) => el.textContent.includes("取用-500g-1")));
  check(!scope().textContent.includes("青菜") && scope().textContent.includes("移出-500g"), "batch-specific transfer history");
  await click("关闭");

  const vegetable = batch("青菜", "冰箱冷藏");
  await click("丢弃", vegetable);
  await click("部分丢弃");
  await fill("操作重量（g）", "100");
  check(scope().querySelector(".stock-preview").textContent.includes("¥6.67"), "partial waste rounded to cents");
  await click("确认丢弃");
  await closed();
  await wait("partial waste visible", () => document.querySelector(".stock-metrics").textContent.includes("¥6.67"));
  await click("丢弃", vegetable);
  await click("全部丢弃");
  await click("确认丢弃");
  await closed();
  await expectBadge("", 0);
  const summary = await api.inventory.summary();
  await wait("30-day waste KPI updated", () => document.querySelector(".stock-metrics").textContent.includes("¥20.00"));
  check(summary.consumedWeightG === 500 && summary.discardedWeightG === 300 && summary.estimatedWasteCents === 2000, "30-day totals and KPI");
  await click("出入库流水");
  await wait("global movement history", () => scope().textContent.includes("丢弃-200g") && scope().textContent.includes("移入+500g"));
  await click("关闭");
  await click("AI 清冰箱建议");
  await click("前往设置与数据");
  await click("添加配置");
  await fill("服务预设", "本地 Ollama");
  await fill("配置名称", "食材测试模型");
  await fill("Base URL", baseUrl);
  await fill("模型名称", "local-inventory-smoke");
  await click("保存");
  await closed();
  const nav = all(".nav-item").find((el) => el.textContent.startsWith("食材库存"));
  nav.click();
  await click("AI 清冰箱建议");
  await click("生成清冰箱与备菜建议");
  await wait("rendered Markdown", () => scope().querySelector(".report-markdown h2")?.textContent === "今晚清冰箱菜单");
  check(scope().querySelector(".report-markdown strong")?.textContent === "冷藏牛腩" && !scope().querySelector("[data-smoke-markup]"),
    "AI result uses safe Markdown");
  await click("关闭");
  await click("取用", batch("牛腩", "冰柜1层"));
  await click("全部吃完");
  await click("确认取用");
  await closed();
  await expectBadge("", 0);

  await click("食材入库");
  await fill("品名", "豆腐");
  await fill("重量（g）", "240");
  await fill("成本（元）", "6.80");
  await chip("最佳赏味期", 3);
  await toggle("顺带记一笔支出");
  check(field("大类").selectedOptions[0].textContent === "食物", "standalone expense defaults to food");
  await click("确认入库");
  await closed();
  const tofu = await wait("standalone inbound", () => batch("豆腐", "冰箱冷藏"));
  const linked = (await bills()).items.find((t) => t.note === "豆腐" && t.amount_cents === 680);
  check(linked && (await api.inventory.listBatches()).some((b) => b.name === "豆腐" && b.transaction_id === linked.id),
    "standalone inbound links expense");
  await click("编辑", tofu);
  await fill("剩余重量（g）", "200");
  await click("保存更改");
  await closed();
  await click("流水", tofu);
  await wait("adjustment history", () => scope().textContent.includes("调整-40g"));
  await click("关闭");
  await click("删除", tofu);
  check(scope().textContent.includes("关联的账本交易会保留"), "delete confirmation explains ledger retention");
  await click("确认删除");
  await closed();
  check((await bills()).total === 2 && !(await api.inventory.listBatches()).some((b) => b.name === "豆腐"), "linked bill retained");

  // Each batch is valid on its own. An unrepresentable inventory total must leave the rest of the ledger usable.
  await click("食材入库");
  await fill("品名", "汇总边界批次");
  await fill("重量（g）", String(Number.MAX_SAFE_INTEGER));
  await click("确认入库");
  await closed();
  await wait("inventory summary range error", () => all("[role=alert]").some((el) => el.textContent.includes("在库总克数")));
  await click("设置与数据");
  check(findButton("导出全量备份 (.json)", document), "settings and backup remain accessible");
  await click("+ 记一笔");
  await fill("金额（元）", "1");
  await fill("备注（选填）", "汇总异常期间的普通支出");
  await click("保存账单");
  await closed();
  check((await bills()).total === 3, "ordinary bill saved during summary error");
  nav.click();
  const oversized = await wait("correctable inventory batch", () => batch("汇总边界批次", "冰箱冷藏"));
  await click("删除", oversized);
  await click("确认删除");
  await closed();
  await wait("aggregate recovered", () => !all("[role=alert]").length && document.querySelector(".stock-metrics")?.textContent.includes("总重量 500g"));
  return { linkedExpenseCents: receipt.items[0].amount_cents, linkedBatches: purchased.length, consumedG: summary.consumedWeightG,
    discardedG: summary.discardedWeightG, wasteCents: summary.estimatedWasteCents, badge: ["red 2", "orange 1", "hidden"] };
}

smoke({ entry: __filename, name: "inventory", verifyWindow,
  markdown: "## 今晚清冰箱菜单\n\n- 优先使用 **冷藏牛腩**。\n\n<div data-smoke-markup>原始标签</div>",
  verifyCompletions(requests) {
    const completion = requests.at(-1);
    assert.equal(completion?.model, "local-inventory-smoke");
    const context = JSON.parse(completion.messages.find((m) => m.role === "user").content);
    assert.deepEqual(context.items.map((b) => [b.zone, b.remainingWeightG]), [["冰柜1层", 1000], ["冰箱冷藏", 500]]);
    assert.deepEqual(context.last30Days, { consumedWeightG: 500, discardedWeightG: 300, estimatedWasteYuan: "20.00 元" });
  },
});
