import type { DateRange, DateRangePreset } from "./types";

const pad = (value: number) => String(value).padStart(2, "0");

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

export function isValidMonth(value: string): boolean {
  return typeof value === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(value) && !value.startsWith("0000");
}

export function isValidDate(value: string): boolean {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  if (!isValidMonth(value.slice(0, 7))) return false;
  const day = Number(value.slice(8));
  return day >= 1 && day <= daysInMonth(Number(value.slice(0, 4)), Number(value.slice(5, 7)));
}

/** UTC midnight is a civil-date counter. Never read it with local-time getters. */
export function calendarDate(date: string): Date {
  if (!isValidDate(date)) throw new RangeError("请输入有效的公历日期（YYYY-MM-DD）");
  return new Date(date + "T00:00:00Z");
}

export function clampDayOfMonth(month: string, day: number): string {
  if (!isValidMonth(month) || !Number.isInteger(day) || day < 1 || day > 31) {
    throw new RangeError("请输入有效年月和 1 至 31 之间的整数日期");
  }
  const last = daysInMonth(Number(month.slice(0, 4)), Number(month.slice(5)));
  return month + "-" + pad(Math.min(day, last));
}

export function localDate(date = new Date()): string {
  const value = String(date.getFullYear()).padStart(4, "0") + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate());
  if (!isValidDate(value)) throw new RangeError("无效的本地日期");
  return value;
}

/** Calendar arithmetic stays within the ledger's representable years (0001–9999). */
export function shiftMonth(month: string, offset: number): string {
  const index = (Number(month.slice(0, 4)) - 1) * 12 + Number(month.slice(5)) - 1 + offset;
  const bounded = Math.max(0, Math.min(9999 * 12 - 1, index));
  return String(Math.floor(bounded / 12) + 1).padStart(4, "0") + "-" + pad(bounded % 12 + 1);
}

/** Calendar presets use inclusive month/year boundaries, in the user's local calendar. */
export function getPresetRange(preset: DateRangePreset, today = localDate()): DateRange {
  if (!isValidDate(today)) throw new RangeError("无效的参考日期");
  const month = today.slice(0, 7);
  const year = today.slice(0, 4);
  if (preset === "全部") return {};
  if (preset === "今年") return { startDate: year + "-01-01", endDate: year + "-12-31" };
  const offset = { 本月: 0, 上月: 1, 近3个月: 2 }[preset];
  const startMonth = shiftMonth(month, -offset);
  if (preset === "上月" && startMonth === month) throw new RangeError("上月超出可表示的年份范围");
  return { startDate: startMonth + "-01", endDate: clampDayOfMonth(preset === "上月" ? startMonth : month, 31) };
}
