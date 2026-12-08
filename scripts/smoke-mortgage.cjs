// Run after npm.cmd run build: node scripts/smoke-mortgage.cjs
const assert = require("node:assert/strict");
const smoke = require("./electron-smoke.cjs");

async function verifyWindow({ ledger, baseUrl }, { api, check, all, scope, pause, wait, findButton, click, field, fill, toggle, closed, checkImages }) {
  check((await api.getMeta()).dataDir === ledger, "isolated ledger");
  const money = (cents) => "¥" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const card = (name) => all("article").find((el) => el.getAttribute("aria-label") === name);
  const overview = async (name) => (await api.mortgage.listPlans()).find((v) => v.plan.name === name);
  const value = (label, root = document) => all("dt", root).find((el) => el.textContent === label)?.nextElementSibling?.textContent;
  const selected = (name) => card(name)?.querySelector('button[aria-pressed="true"]');
  const syncLabel = "将本月银行卡自掏现金同步记入账本（住房 → 房贷）";
  const bills = () => api.transactions.list({ page: 1, pageSize: 20 });
  async function save(label) { await click(label); await closed(); }
  async function expectFunds(balance, monthly) {
    await wait("fund totals", () => value("全家公积金总余额") === money(balance) && value("全家每月双边缴存总额") === money(monthly));
  }
  async function advice(kind) {
    await checkImages("icon", "advisor");
    await click("生成" + kind + "分析建议");
    const report = await wait("formatted advice", () => scope().querySelector(".report-markdown h2")?.closest(".report-markdown"));
    check(report.querySelector("h2").textContent === "家庭房贷测算" && report.querySelector("strong")?.textContent === "现金结余" &&
      !report.querySelector("[data-smoke-markup], img, script"), "safe Markdown and skipped raw markup");
    await click("关闭");
  }

  await click("+ 记一笔");
  const today = field("记账日期").value;
  const month = today.slice(0, 7);
  await click("收入");
  await fill("金额（元）", "20000");
  await save("保存账单");
  await click("房贷与公积金");
  await click("+ 配置成员公积金");
  await fill("家庭成员", "成员A");
  await fill("当前余额（元）", "60000");
  await toggle("分别填写个人和公司月缴存额");
  await fill("个人月缴存额（元）", "500");
  await fill("公司月缴存额（元）", "500");
  await save("保存");
  await click("+ 配置成员公积金");
  await fill("家庭成员", "成员B");
  await fill("当前余额（元）", "20000");
  await fill("每月双边缴存额（元）", "500");
  await save("保存");
  await expectFunds(8000000, 150000);
  await click("一键登记本月实缴");
  await expectFunds(8150000, 150000);
  await click("登记月缴", card("成员A公积金账户"));
  await wait("existing contribution", () => field("实缴金额（元）")?.value === "1000.00" && findButton("更新本月实缴", scope()));
  await fill("实缴金额（元）", "1100");
  await save("更新本月实缴");
  await expectFunds(8160000, 150000);
  await click("公积金流水");
  await wait("fund history", () => all("tbody tr", scope()).filter((r) => r.textContent.includes("月度实缴")).length === 2);
  check(scope().textContent.includes("¥1,100.00"), "corrected contribution is displayed once");
  await click("关闭");

  const combo = "江畔组合贷";
  await click("+ 新建买房方案");
  await fill("方案名称", combo);
  await fill("房屋总价（万元）", "100");
  await click("20%");
  await click("组合贷");
  await fill("公积金贷款额（万元）", "30");
  check(field("首付金额（万元）").value === "20" && field("商业贷款额（万元）").value === "50", "price, down payment and automatic split");
  await fill("商业贷款额（万元）", "40.123456");
  check(field("公积金贷款额（万元）").value === "39.876544", "editable commercial leg preserves integer cents");
  await fill("公积金贷款额（万元）", "30");
  const fundLeg = all(".mortgage-leg", scope())[0];
  await click("二套公积金 3.075%", fundLeg);
  check(field("年利率（%）", fundLeg).value === "3.075", "three-decimal preset");
  await click("首套公积金 2.60%", fundLeg);
  await fill("贷款年数", "15", fundLeg);
  const preview = scope().querySelector('[aria-label="实时测算"]');
  const firstPayment = value("首月月供", preview);
  const firstCash = value("公积金抵扣后银行卡自掏", preview);
  check(firstPayment?.startsWith("¥") && firstCash !== firstPayment && value("还款总年数", preview) === "30 年", "live preview");
  await save("保存方案");
  const first = await overview(combo);
  check(first.plan.commercial_principal_cents === 50000000 && first.plan.fund_term_months === 180 && first.plan.commercial_term_months === 360 &&
    firstPayment === money(first.calculation.firstMonthPaymentCents) && firstCash === money(first.calculation.firstMonthCashCents), "persisted contract matches preview");
  const other = "城南公积金方案";
  await click("+ 新建买房方案");
  await fill("方案名称", other);
  await fill("房屋总价（万元）", "90");
  await fill("首付金额（万元）", "35");
  await click("20年");
  await click("等额本金");
  await save("保存方案");
  const comparison = await wait("two comparison columns", () => {
    const t = document.querySelector(".mortgage-comparison");
    return t?.querySelectorAll('th[scope="col"]').length === 3 && t;
  });
  check(comparison.textContent.includes(firstPayment) && comparison.textContent.includes(money(55000000)) &&
    comparison.textContent.includes("月供占收入比") && comparison.textContent.includes("等额本金"), "plan comparison");
  await click(combo, comparison);
  check(selected(combo), "plan selection");
  await wait("both ECharts SVGs rendered", () => all('.mortgage-chart-grid [role="img"] svg').length === 2 &&
    ["期末剩余本金", "提前还本", "公积金抵扣", "银行卡自掏"].every((s) => document.querySelector(".mortgage-chart-grid").textContent.includes(s)));
  check(value("月均收入") === money(2000000) && Boolean(document.querySelector('.pressure-ratio[data-tone="healthy"]')), "household pressure from real income");
  await click("逐月明细");
  await click("下一页");
  const schedule = document.querySelector('[aria-label="完整还款计划明细"]');
  check(schedule.textContent.includes("第 13 期") && schedule.querySelectorAll("tbody tr").length === 12, "monthly pagination");
  const chart = document.querySelector(".mortgage-chart-grid svg");
  window.scrollTo(0, 830);
  await pause(60);
  const scroll = window.scrollY;
  const oldNotice = document.querySelector(".toast")?.textContent;
  await click("一键登记本月实缴");
  await wait("idempotent refresh finished", () => document.querySelector(".toast")?.textContent !== oldNotice &&
    document.querySelector(".toast")?.textContent.includes("没有待登记") && !findButton("编辑", card(combo)).disabled);
  check(scroll > 0 && Math.abs(window.scrollY - scroll) <= 1 && chart.isConnected && schedule.isConnected && schedule.textContent.includes("第 13 期"), "scroll, charts and page retained on revision");
  const editPlan = findButton("编辑", card(combo));
  editPlan.scrollIntoView({ block: "center" });
  editPlan.focus({ preventScroll: true });
  const editScroll = window.scrollY;
  await click("编辑", card(combo));
  await fill("备注（选填）", "更新还款备注");
  await save("保存方案");
  await wait("edited plan refreshed", () => !findButton("编辑", card(combo)).disabled);
  check((await overview(combo)).plan.note === "更新还款备注" && editScroll > 0 && Math.abs(window.scrollY - editScroll) <= 1 &&
    chart.isConnected && schedule.isConnected && schedule.textContent.includes("第 13 期"), "scroll and selection retained after editing");
  await expectFunds(8160000, 150000);
  await click("AI 购房建议", card(combo));
  await click("前往设置与数据");
  check(document.querySelector('[aria-label="数据与备份"]').textContent.includes("房贷与公积金"), "v4 settings copy");
  await click("添加配置");
  await fill("服务预设", "本地 Ollama");
  await fill("配置名称", "本地房贷测算");
  await fill("Base URL", baseUrl);
  await fill("模型名称", "local-mortgage-smoke");
  await save("保存");
  await click("房贷与公积金");
  await wait("loaded buying plans", () => card(combo));
  await click("AI 购房建议", card(combo));
  await advice("购房");

  await click("转为在还房贷", card(combo));
  await fill("首次还款月份", month);
  await save("确认转为在还房贷");
  await wait("active KPI", () => value("剩余应还年限") === "30 年");
  await click("登记月度还贷");
  await wait("monthly split", () => field("公积金抵扣（元）")?.value === "1600.00");
  check(field("还款月份").value === month && field("从公积金账户扣减抵扣额").checked && !field(syncLabel).checked &&
    value("应还利息", scope()) === money(194167), "scheduled date, exact interest, corrected fund offset and opt-in defaults");
  await toggle(syncLabel);
  check(field("大类").selectedOptions[0].textContent === "住房" && field("子标签").selectedOptions[0].textContent === "房贷" &&
    findButton("家庭共用", scope()).getAttribute("aria-pressed") === "true", "default expense assignment");
  await save("确认登记还贷");
  await expectFunds(8000000, 150000);
  const paid = await overview(combo);
  const payment = paid.payments[0];
  const ledgerEntries = await bills();
  const expense = ledgerEntries.items.find((b) => b.id === payment.transaction_id);
  check(paid.payments.length === 1 && payment.interest_cents === 194167 && payment.fund_offset_cents === 160000 &&
    expense.amount_cents === payment.total_payment_cents - 160000 && expense.category_name === "住房" &&
    expense.subtag_name === "房贷" && expense.member_name === "家庭共用" && ledgerEntries.total === 2, "linked cash expense");
  check((await api.mortgage.listFundRecords()).filter((r) => r.record_type === "mortgage_offset")
    .reduce((sum, r) => sum + r.amount_cents, 0) === -160000, "posted household debits reconcile");
  await click("登记月度还贷");
  await fill("还款月份", month);
  await wait("duplicate month rejected", () => scope().querySelector('[role="alert"]')?.textContent.includes("已登记"));
  await click("重试");
  await wait("retry stays in payment dialog", () => field("还款月份") && scope().querySelector('[role="alert"]')?.textContent.includes("已登记"));
  await fill("还款月份", paid.nextDueMonth);
  await wait("changed month recovers", () => field("公积金抵扣（元）").value === "1500.00" && !scope().querySelector('[role="alert"]'));
  await click("取消");
  check((await bills()).total === 2, "read-only retry preserves ledger");
  const simulatorButton = "提前还本 / 公积金年冲模拟器";
  await click(simulatorButton);
  await fill("贷款分项", "商业贷款");
  await click("填入当前公积金总余额");
  await fill("金额单位", "万元");
  check(field("提前还本金额").value === "8", "fund balance filled, unit change preserves cents");
  const simulated = await api.mortgage.simulatePlanPrepayment(paid.plan.id, { month, loanLeg: "commercial", amount_cents: 8000000 });
  const strategies = await wait("side-by-side strategies", () => all(".mortgage-strategy", scope()).length === 2 && all(".mortgage-strategy", scope()));
  check(simulated.shorten_term.savedMonths > 0 && simulated.reduce_payment.monthlyReductionCents > 0 &&
    strategies[0].textContent.includes(money(simulated.shorten_term.savedInterestCents)) &&
    strategies[1].textContent.includes(money(simulated.reduce_payment.monthlyReductionCents)), "term and payment savings shown");
  strategies[1].click();
  strategies[0].click();
  await save("确认落账执行提前还本");
  await expectFunds(0, 150000);
  const after = await overview(combo);
  check(after.prepayments[0].strategy === "shorten_term" && after.remainingMonths === simulated.shorten_term.remainingMonthsAfter &&
    paid.remainingMonths - after.remainingMonths === simulated.shorten_term.savedMonths &&
    paid.remainingPrincipalCents - after.remainingPrincipalCents === 8000000, "shorter term and exact principal posted");
  await wait("new visible term and history", () => value("剩余应还年限") === after.remainingTermLabel &&
    document.querySelector('[aria-label="已登记还贷与提前还本记录"]').textContent.includes("提前还本 · 1 笔"));
  check((await bills()).total === 2, "fund-funded prepayment creates no extra expense");
  await click("AI 还贷策略建议");
  await advice("还贷");

  await click("设置与数据");
  await click("住房");
  const tagRow = all(".catalog-row").find((r) => r.firstElementChild.textContent === "房贷");
  await click("编辑", tagRow);
  await fill("名称", "按揭支出");
  await save("保存");
  await click("房贷与公积金");
  await click("在还房贷追踪");
  // A directly entered loan can be closed by a cash prepayment, with its own explicitly selected ledger expense.
  await click("+ 录入在还房贷");
  await fill("方案名称", "小额尾贷");
  await fill("房屋总价（万元）", "0.012345");
  await fill("首付金额（万元）", "0");
  const activePreview = await wait("spent credits in active preview", () => {
    const cash = value("公积金抵扣后银行卡自掏", scope());
    return cash && cash !== money(0) && cash;
  });
  await save("保存房贷");
  await wait("new active loan", () => selected("小额尾贷"));
  check(activePreview === money((await overview("小额尾贷")).estimatedCashCents), "active editor uses the same month's actual fund activity");
  await click(simulatorButton);
  await click("自有现金");
  const future = new Date(Number(month.slice(0, 4)), Number(month.slice(5)) + 1, 1);
  await fill("提前还本月份", future.getFullYear() + "-" + String(future.getMonth() + 1).padStart(2, "0"));
  await fill("提前还本金额", "100.00");
  await wait("future forecast cannot post unrecorded installments", () => scope().textContent.includes("结果包含预计归还的月供") &&
    findButton("确认落账执行提前还本", scope()).disabled);
  await toggle("测算时计入所选月份之前预计归还的月供");
  await fill("提前还本金额", "123.45");
  check(!field("将提前还本现金同步记入账本").checked, "cash prepayment sync initially off");
  await toggle("将提前还本现金同步记入账本");
  check(field("子标签").value === "0", "missing mortgage subtag requires an explicit choice");
  await click("确认落账执行提前还本");
  await wait("no posting with missing assignment", () => scope().querySelector('[role="alert"]')?.textContent.includes("请选择同步支出"));
  check((await bills()).total === 2 && !(await overview("小额尾贷")).prepayments.length, "incomplete assignment leaves both ledgers untouched");
  await fill("子标签", "按揭支出");
  await save("确认落账执行提前还本");
  await wait("paid-off state", () => value("剩余应还年限") === "已还清");
  const closedLoan = await overview("小额尾贷");
  check(closedLoan.plan.mode === "paid_off" && (await bills()).items.some((t) => t.id === closedLoan.prepayments[0].transaction_id &&
    t.amount_cents === 12345 && t.subtag_name === "按揭支出") && !findButton("登记月度还贷", document), "paid-off state and opt-in cash posting");

  await click(combo, card(combo));
  await click("登记月度还贷");
  await wait("next month's allowance", () => field("公积金抵扣（元）")?.value === "1500.00");
  await toggle("从公积金账户扣减抵扣额");
  await save("确认登记还贷");
  await expectFunds(0, 150000);
  check((await bills()).total === 3, "cash stays outside the ledger when sync is unchecked");
  await click("买房测算规划");
  await click("转为在还房贷", card(other));
  await fill("首次还款月份", after.nextDueMonth);
  await save("确认转为在还房贷");
  await wait("second mortgage tracking", () => selected(other));
  await click("登记月度还贷");
  await wait("reconciled offset consumes allowance", () => field("公积金抵扣（元）")?.value === "0.00");
  check(Number(field("银行卡自掏（元）").value) > 0 && !field("从公积金账户扣减抵扣额").checked, "second loan uses its own cash");
  await click("取消");
  await click("编辑", card(other));
  await toggle("月冲时月缴不足可动用公积金余额抵扣");
  await save("保存房贷");
  await click("登记月度还贷");
  await wait("empty balance cannot fund a second offset", () => field("公积金抵扣（元）")?.value === "0.00");
  check(!findButton("确认登记还贷", scope()).disabled, "cash-only payment remains available");
  await click("取消");
  return { fundAccounts: 2, buyingPlansCompared: 2, monthlyFundOffsetCents: payment.fund_offset_cents, linkedCashCents: expense.amount_cents,
    remainingBefore: paid.remainingTermLabel, remainingAfter: after.remainingTermLabel, savedMonths: simulated.shorten_term.savedMonths,
    savedInterestCents: simulated.shorten_term.savedInterestCents, renderedCharts: 2, safeAdviceReports: 2 };
}

smoke({ entry: __filename, name: "mortgage", verifyWindow,
  markdown: "## 家庭房贷测算\n\n请关注 **现金结余**。\n\n<div data-smoke-markup>原始标签</div>",
  verifyCompletions(requests) {
    assert.deepEqual(requests.map((r) => r.model), ["local-mortgage-smoke", "local-mortgage-smoke"]);
    const contexts = requests.map((r) => JSON.parse(r.messages.find((m) => m.role === "user").content));
    assert.deepEqual(contexts.map((c) => [c.房贷.名称, c.房贷.状态, c.公积金.账户.length]), [["江畔组合贷", "plan", 2], ["江畔组合贷", "active", 2]]);
    assert.equal(contexts[1].房贷.已执行提前还款.length, 1);
  },
});
