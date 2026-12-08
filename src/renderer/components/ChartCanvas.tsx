import { useLayoutEffect, useRef } from "react";
import { init, use, type EChartsType } from "echarts/core";
import { BarChart, LineChart } from "echarts/charts";
import { DataZoomComponent, GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { EChartsOption } from "echarts";

use([BarChart, LineChart, GridComponent, LegendComponent, TooltipComponent, DataZoomComponent, SVGRenderer]);

export default function ChartCanvas({ option, label, minWidth, onBarClick }: {
  option: EChartsOption; label: string; minWidth?: number; onBarClick?(index: number): void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const chart = useRef<EChartsType>();
  useLayoutEffect(() => {
    const element = host.current!;
    const instance = init(element, undefined, { renderer: "svg" });
    chart.current = instance;
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(element);
    return () => {
      observer.disconnect();
      instance.dispose();
      chart.current = undefined;
    };
  }, []);
  useLayoutEffect(() => {
    chart.current!.setOption(option, { notMerge: true });
  }, [option]);
  useLayoutEffect(() => {
    if (!onBarClick) return;
    const instance = chart.current!;
    const click = (event: { dataIndex: number }) => onBarClick(event.dataIndex);
    instance.on("click", "series.bar", click);
    return () => { instance.off("click", click); };
  }, [onBarClick]);
  return <div className="chart-scroll"><div ref={host} className="dashboard-chart" style={{ minWidth }} role="img" aria-label={label} /></div>;
}
