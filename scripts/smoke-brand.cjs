// Run after npm.cmd run build: node scripts/smoke-brand.cjs
const assert = require("node:assert/strict");
const smoke = require("./electron-smoke.cjs");

async function verifyWindow({ ledger, baseUrl }, { api, check, all, wait, click, fill, closed, checkImages }) {
  check((await api.getMeta()).dataDir === ledger, "isolated ledger");
  const nav = await wait("navigation", () => document.querySelector('nav[aria-label="主导航"]'));
  const pages = [
    ["统计看板", '[aria-label="关联账单明细"] .empty-mascot', "ledger"],
    ["账单明细", '[aria-label="收支流水"] .empty-mascot', "ledger"],
    ["周期与预算", '[aria-label="预算配置范围"]'],
    ["食材库存", ".stock-list .empty-mascot", "fridge"],
    ["房贷与公积金", '[aria-label="房贷方案"] .empty-mascot', "home"],
    ["AI 财务顾问", ".archive-pane .empty-mascot", "advisor"],
    ["设置与数据", '[aria-label="数据与备份"]'],
  ];
  check(all(".nav-item", nav).length === pages.length, "all navigation entries covered");
  await wait("connected", () => document.querySelector(".sidebar-foot strong")?.textContent === "猪猪管家已就位");
  for (const [label, ready, ...variants] of pages) {
    await click(label, nav);
    await wait(label, () => document.querySelector(ready));
    check(document.title === "猪猪管家" && location.protocol === "file:" && document.querySelector("h1").textContent === label &&
      document.querySelector(".breadcrumb").textContent === "猪猪管家" + label, "desktop title and breadcrumb on " + label);
    check(!document.querySelector("[role=alert]") && document.documentElement.scrollWidth <= window.innerWidth,
      "usable page without alerts or horizontal overflow: " + label);
    await checkImages("icon", ...variants);
    if (label === "食材库存") {
      await click("AI 清冰箱建议");
      await wait("inventory advisor header", () => document.querySelector("dialog .dialog-head .advisor-badge"));
      await checkImages("advisor");
      await click("关闭");
    }
    if (label === "房贷与公积金") {
      await click("在还房贷追踪");
      await wait("empty active mortgages", () => document.querySelector(".empty-title")?.textContent === "尚未录入在还房贷");
      await checkImages("home");
    }
  }

  function luminance(rgb) {
    const [r, g, b] = rgb.match(/[\d.]+/g).slice(0, 3).map((n) => Number(n) / 255)
      .map((n) => n <= 0.04045 ? n / 12.92 : ((n + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  const selectedRow = document.querySelector('.catalog-row[data-selected="true"]');
  const editInk = getComputedStyle(selectedRow.querySelector(".text-button")).color;
  check((luminance(getComputedStyle(selectedRow).backgroundColor) + 0.05) / (luminance(editInk) + 0.05) >= 4.5,
    "readable edit action on the selected blush row");

  await click("账单明细", nav);
  await click("+ 记一笔");
  await fill("金额（元）", "12.34");
  await click("保存账单");
  await closed();
  await wait("populated ledger", () => document.querySelector(".ledger-table .expense")?.textContent === "-¥12.34");
  await fill("关键词", "找不到的备注");
  await wait("filtered ledger", () => document.querySelector('[aria-label="收支流水"] .empty-mascot'));
  await checkImages("ledger");
  await click("统计看板", nav);
  await wait("populated charts", () => all(".dashboard-chart svg").length === 2);
  check(!document.querySelector(".empty-mascot"), "matching transactions replace the ledger illustrations");

  await click("设置与数据", nav);
  await click("添加配置");
  await fill("服务预设", "本地 Ollama");
  await fill("配置名称", "本地顾问");
  await fill("Base URL", baseUrl);
  await fill("模型名称", "local-brand-smoke");
  await click("保存");
  await closed();
  await click("AI 财务顾问", nav);
  await click("生成家庭财务分析报告");
  await click("对比分析家庭成员之间的消费习惯差异");
  await click("发送追问");
  const reply = await wait("assistant reply", () => document.querySelector(".chat-bubble.assistant .advisor-badge"));
  check(reply.textContent === "猪猪顾问" && reply.querySelector("img")?.dataset.variant === "advisor", "assistant attribution");
  await checkImages("icon", "advisor");
  return { title: document.title, pages: pages.map(([label]) => label), mascots: ["icon", "ledger", "fridge", "home", "advisor"] };
}

smoke({ entry: __filename, name: "brand", verifyWindow, markdown: "## 家庭收支\n\n本期已记录一笔支出。",
  verifyCompletions(requests) {
    assert.deepEqual(requests.map((request) => request.model), ["local-brand-smoke", "local-brand-smoke"]);
  },
});
