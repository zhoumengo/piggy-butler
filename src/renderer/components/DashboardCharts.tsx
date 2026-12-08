import { lazy, Suspense, useMemo } from "react";
import type { BarSeriesOption, EChartsOption, YAXisComponentOption } from "echarts";
import { formatCents } from "../../shared/money";
import type { BreakdownBar, Member, MonthlyTrend } from "../../shared/types";
import palette from "../palette.json";
import { EmptyMascot } from "./PiggyMascot";

const ChartCanvas = lazy(() => import("./ChartCanvas"));
export type ComparisonMode = "grouped" | "stacked";
const currencyAxis = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });
const moneyAxis: YAXisComponentOption = {
  type: "value", name: "元", nameGap: 10, minInterval: 1, splitNumber: 4,
  nameTextStyle: { color: palette.chart.axis },
  axisLabel: { color: palette.chart.axis, formatter: (value: number) => currencyAxis.format(value / 100) },
  splitLine: { lineStyle: { color: palette.chart.grid, type: "dashed" } },
};
const legend = { type: "scroll", top: 2, left: 12, right: 12, selectedMode: false, itemWidth: 12, itemHeight: 9,
  textStyle: { color: palette.chart.axis } } as const;
const labelAxis = { type: "category", axisTick: { show: false }, axisLine: { lineStyle: { color: palette.chart.grid } },
  axisLabel: { color: palette.chart.axis, hideOverlap: true } } as const;
const grid = { top: 58, right: 20, bottom: 12, left: 12, containLabel: true };

function breakdownTooltip(bar: BreakdownBar): HTMLElement {
  const tooltip = document.createElement("div");
  tooltip.className = "breakdown-tooltip";
  const heading = document.createElement("strong");
  heading.textContent = bar.name;
  tooltip.append(heading);
  const summary = document.createElement("p");
  summary.textContent = `合计 ¥${formatCents(bar.amount_cents)} · 占比 ${percent.format(bar.share)}`;
  tooltip.append(summary);
  for (const member of bar.byMember) {
    const row = document.createElement("div");
    const dot = document.createElement("i");
    dot.style.backgroundColor = member.color;
    const name = document.createElement("span");
    name.textContent = member.name;
    const amount = document.createElement("b");
    amount.textContent = "¥" + formatCents(member.amount_cents);
    row.append(dot, name, amount);
    tooltip.append(row);
  }
  return tooltip;
}

export function BreakdownChart({ bars, members, mode, compare, selectedId, onSelect }: {
  bars: BreakdownBar[]; members: Member[]; mode: ComparisonMode; compare: boolean; selectedId?: number; onSelect(id: number): void;
}) {
  const option = useMemo<EChartsOption>(() => {
    const amounts = bars.map((bar) => new Map(bar.byMember.map((m) => [m.member_id, m.amount_cents])));
    const series: BarSeriesOption[] = members.map((member) => ({
      type: "bar", id: String(member.id), name: member.name, color: member.color, barMaxWidth: 44,
      stack: compare && mode === "stacked" ? "members" : undefined,
      data: bars.map((bar, i) => ({
        value: amounts[i]!.get(member.id) ?? 0,
        itemStyle: { opacity: selectedId === undefined || selectedId === bar.id ? 1 : 0.35,
          borderWidth: selectedId === bar.id ? 2 : 0, borderColor: palette.ink },
      })),
    }));
    return {
      animationDuration: 200, grid, legend: { ...legend, show: compare },
      xAxis: { ...labelAxis, data: bars.map((bar) => bar.name),
        axisLabel: { ...labelAxis.axisLabel, interval: 0, overflow: "truncate", width: 72 } },
      yAxis: moneyAxis, series,
      tooltip: { trigger: "axis", confine: true, axisPointer: { type: "shadow" },
        formatter(params) {
          const point = Array.isArray(params) ? params[0] : params;
          const bar = point && bars[point.dataIndex];
          return bar ? breakdownTooltip(bar) : "";
        } },
    };
  }, [bars, members, mode, compare, selectedId]);
  if (!bars.length) return <EmptyMascot variant="ledger" title="当前筛选条件下没有分类数据">
    换个日期或成员，看看各类收支的金额。
  </EmptyMascot>;
  const groupWidth = compare && mode === "grouped" ? Math.max(78, members.length * 14) : 78;
  return <Suspense fallback={<p className="empty-line">正在加载图表…</p>}>
    <ChartCanvas option={option} label="分类与子标签金额，按家庭成员比较" minWidth={bars.length * groupWidth + 80}
      onBarClick={(index) => { const bar = bars[index]; if (bar) onSelect(bar.id); }} />
  </Suspense>;
}

export function MonthlyTrendChart({ trend }: { trend: MonthlyTrend }) {
  const option = useMemo<EChartsOption>(() => {
    const months = trend.months;
    const scroll = months.length > 12;
    return {
      animationDuration: 200, grid: { ...grid, bottom: scroll ? 38 : grid.bottom }, legend,
      xAxis: { ...labelAxis, data: months.map((point) => point.month) },
      yAxis: moneyAxis,
      tooltip: { trigger: "axis", confine: true, renderMode: "richText",
        valueFormatter: (value) => typeof value === "number" ? "¥" + formatCents(value) : "" },
      dataZoom: scroll ? [{ type: "slider", startValue: months.length - 12, endValue: months.length - 1,
        height: 18, bottom: 4, brushSelect: false, showDetail: false }] : [],
      series: [
        { name: "支出", type: "bar", color: palette.expense.DEFAULT, barMaxWidth: 34, data: months.map((point) => point.expense_cents) },
        { name: "收入", type: "bar", color: palette.income.DEFAULT, barMaxWidth: 34, data: months.map((point) => point.income_cents) },
        { name: "结余", type: "line", color: palette.chart.plum, symbol: "circle", symbolSize: 7, data: months.map((point) => point.balance_cents) },
      ],
    };
  }, [trend]);
  if (!trend.months.some((point) => point.expense_cents || point.income_cents)) return <EmptyMascot variant="ledger" title="趋势区间内暂无收支记录">
    这段时间的收支会按月汇总在这里。
  </EmptyMascot>;
  return <Suspense fallback={<p className="empty-line">正在加载图表…</p>}>
    <ChartCanvas option={option} label="按月收支趋势，支出与收入为柱状、结余为折线" />
  </Suspense>;
}
