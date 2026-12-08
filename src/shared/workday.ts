import { calendarDate } from "./date";
import type { CalendarDayInfo, CalendarOverrideInput } from "./types";

/** Only commute backfills have a lower bound. Manual bills and calendar overrides keep the full date range. */
export const earliestCommuteDate = "2000-01-01";

export function enumerateDates(startDate: string, endDate: string): string[] {
  const day = calendarDate(startDate);
  const end = calendarDate(endDate);
  const dates: string[] = [];
  for (; day <= end; day.setUTCDate(day.getUTCDate() + 1)) dates.push(day.toISOString().slice(0, 10));
  return dates;
}

// Inclusive holiday periods from SPEC §6.1, including the weekends inside each published break.
const holidayPeriods = [
  ["2025-01-01", "2025-01-01"], ["2025-01-28", "2025-02-04"], ["2025-04-04", "2025-04-06"],
  ["2025-05-01", "2025-05-05"], ["2025-05-31", "2025-06-02"], ["2025-10-01", "2025-10-08"],
  ["2026-01-01", "2026-01-03"], ["2026-02-15", "2026-02-23"], ["2026-04-04", "2026-04-06"],
  ["2026-05-01", "2026-05-05"], ["2026-06-19", "2026-06-21"], ["2026-09-25", "2026-09-27"],
  ["2026-10-01", "2026-10-07"],
  ["2027-01-01", "2027-01-03"], ["2027-02-05", "2027-02-13"], ["2027-04-03", "2027-04-05"],
  ["2027-05-01", "2027-05-05"], ["2027-06-09", "2027-06-09"], ["2027-09-15", "2027-09-15"],
  ["2027-10-01", "2027-10-07"],
] as const;
const holidays = new Set(holidayPeriods.flatMap(([start, end]) => enumerateDates(start, end)));
const makeupDays = new Set([
  "2025-01-26", "2025-02-08", "2025-04-27", "2025-09-28", "2025-10-11",
  "2026-01-04", "2026-02-14", "2026-02-28", "2026-05-09", "2026-09-20", "2026-10-10",
  "2027-01-31", "2027-02-14", "2027-05-08", "2027-09-26", "2027-10-09",
]);

type Overrides = readonly CalendarOverrideInput[] | ReadonlyMap<string, CalendarOverrideInput>;

export function describeCalendarDay(date: string, overrides: Overrides = []): CalendarDayInfo {
  const weekday = calendarDate(date).getUTCDay();
  const override = "get" in overrides ? overrides.get(date) : overrides.find((item) => item.date === date);
  if (override) {
    const isWorkday = override.day_type === "workday";
    return { date, isWorkday, source: "override", label: isWorkday ? "手动工作日" : "手动休息日" };
  }
  if (holidays.has(date)) return { date, isWorkday: false, source: "holiday", label: "法定节假日" };
  if (makeupDays.has(date)) return { date, isWorkday: true, source: "makeup", label: "调休补班" };
  if (weekday === 0 || weekday === 6) return { date, isWorkday: false, source: "weekend", label: "周末" };
  return { date, isWorkday: true, source: "weekday", label: "法定工作日" };
}

export function isStatutoryWorkday(date: string, overrides: Overrides = []): boolean {
  return describeCalendarDay(date, overrides).isWorkday;
}
