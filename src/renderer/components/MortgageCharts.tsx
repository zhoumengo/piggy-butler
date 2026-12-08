import { lazy, Suspense, useMemo } from "react";
import { ChartNoAxesCombined, Wallet } from "lucide-react";
import type { BarSeriesOption, EChartsOption } from "echarts";
import type { MortgageYear } from "../../shared/types";
import palette from "../palette.json";

const ChartCanvas = lazy(() => import("./ChartCanvas"));
const axisText = { color: palette.chart.axis };
const yuanAxis = { type: "value", axisLabel: axisText, nameTextStyle: axisText,
  splitLine: { lineStyle: { color: palette.chart.grid, type: "dashed" } } } as const;
const yuan = new Intl.NumberFormat("zh-CN", { style: "currency", currency: "CNY" });

export function MortgageCharts({ years }: { years: MortgageYear[] }) {
  const [repayment, sources] = useMemo(() => {
    const base: EChartsOption = { animationDuration: 200, grid: { top: 68, left: 12, right: 15, bottom: 12, containLabel: true },
      legend: { type: "scroll", top: 4, textStyle: axisText },
      tooltip: { trigger: "axis", confine: true, renderMode: "richText", valueFormatter: (v) => typeof v === "number" ? yuan.format(v) : "" },
      xAxis: { type: "category", data: years.map((y) => "第" + y.year + "年"), axisTick: { show: false },
        axisLabel: axisText, axisLine: { lineStyle: { color: palette.chart.grid } } } };
    function bars(name: string, field: keyof Omit<MortgageYear, "year">, color: string): BarSeriesOption {
      return { type: "bar", name, stack: "annual", barMaxWidth: 33, color, data: years.map((y) => y[field] / 100) };
    }
    const payments: EChartsOption = { ...base, yAxis: [{ ...yuanAxis, name: "还款额（元）" },
      { ...yuanAxis, name: "剩余本金（元）", splitLine: { show: false } }],
      series: [bars("本金", "principal_cents", palette.coral.DEFAULT), bars("利息", "interest_cents", palette.chart.ochre),
        bars("提前还本", "prepayment_cents", palette.chart.sage),
        { name: "期末剩余本金", type: "line", yAxisIndex: 1, showSymbol: years.length < 16, color: palette.chart.plum,
          data: years.map((y) => y.remaining_principal_cents / 100) }] };
    const funding: EChartsOption = { ...base, yAxis: { ...yuanAxis, name: "月供合计（元）" },
      series: [bars("公积金抵扣", "fund_offset_cents", palette.chart.sage), bars("银行卡自掏", "cash_paid_cents", palette.coral.DEFAULT)] };
    return [payments, funding] as const;
  }, [years]);
  return <div className="mortgage-chart-grid">
    {([{ title: "逐年还款本息构成与剩余本金", option: repayment, Icon: ChartNoAxesCombined },
      { title: "逐年还贷资金来源对比", option: sources, Icon: Wallet }]).map(({ title, option, Icon }) =>
      <section className="card" key={title}><header className="panel-head"><h3 className="section-title"><Icon size={17} />{title}</h3></header>
        <Suspense fallback={<div className="dashboard-chart empty-line" role="status">正在加载图表…</div>}>
          <ChartCanvas option={option} label={title} />
        </Suspense></section>)}
  </div>;
}
