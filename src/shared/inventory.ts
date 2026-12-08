import { calendarDate } from "./date";
import type { InventoryBatch, InventoryFreshness, StorageZone } from "./types";

export function diffCalendarDays(later: string, earlier: string): number {
  return (calendarDate(later).getTime() - calendarDate(earlier).getTime()) / 86_400_000;
}

export function evaluateBatchFreshness(batch: Pick<InventoryBatch, "inbound_date"> & Partial<Pick<InventoryBatch, "expiry_date" | "best_before_date">>,
  zone: Pick<StorageZone, "expiry_warn_days" | "best_before_warn_days">, todayDate: string): InventoryFreshness {
  const storedDays = Math.max(0, diffCalendarDays(todayDate, batch.inbound_date));
  const { expiry_date = null, best_before_date = null } = batch;
  const daysToExpiry = expiry_date === null ? null : diffCalendarDays(expiry_date, todayDate);
  const daysToBestBefore = best_before_date === null ? null : diffCalendarDays(best_before_date, todayDate);
  const days = { storedDays, daysToExpiry, daysToBestBefore };
  if (daysToExpiry !== null && daysToExpiry < 0) {
    return { ...days, alertLevel: "expired", urgencyRank: 0, statusLabel: `已过期 ${-daysToExpiry} 天` };
  }
  if (daysToExpiry !== null && daysToExpiry <= zone.expiry_warn_days) {
    return { ...days, alertLevel: "expiring", urgencyRank: 1,
      statusLabel: daysToExpiry === 0 ? "今日到期" : `剩 ${daysToExpiry} 天到期` };
  }
  if (daysToBestBefore !== null && daysToBestBefore <= zone.best_before_warn_days) {
    return { ...days, alertLevel: "best_before", urgencyRank: 2,
      statusLabel: daysToBestBefore < 0 ? `已过最佳赏味期 ${-daysToBestBefore} 天` : `距最佳赏味剩 ${daysToBestBefore} 天` };
  }
  return { ...days, alertLevel: "fresh", urgencyRank: 3,
    statusLabel: daysToExpiry === null ? "未设到期日" : `新鲜 · 剩 ${daysToExpiry} 天` };
}

export function formatWeightGrams(grams: number): string {
  if (!Number.isSafeInteger(grams)) throw new RangeError("重量必须为整数克");
  if (Math.abs(grams) < 1000) return grams + "g";
  const digits = String(Math.abs(grams));
  const fraction = digits.slice(-3).replace(/0+$/, "");
  return (grams < 0 ? "-" : "") + digits.slice(0, -3) + (fraction ? "." + fraction : "") + `kg (${grams}g)`;
}

/** Round a portion of the batch's cost to the nearest cent without losing precision in the product. */
export function inventoryPortionCost(batch: Pick<InventoryBatch, "cost_cents" | "initial_weight_g">, grams: number): number | null {
  if (batch.cost_cents === null) return null;
  const basis = BigInt(batch.initial_weight_g);
  return Number((BigInt(batch.cost_cents) * BigInt(grams) + basis / 2n) / basis);
}
