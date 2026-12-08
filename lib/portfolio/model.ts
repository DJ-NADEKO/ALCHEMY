import { Decimal } from "decimal.js";
import { z } from "zod";
const D = Decimal.clone({ precision: 100 });
export const asset = z.string().regex(/^[A-Z][A-Z0-9]{1,11}$/);
export const quantity = z.string().regex(/^\d{1,32}(\.\d{1,24})?$/);

export const signed = z.string().regex(/^-?\d{1,32}(\.\d{1,24})?$/);
export const balance = z
  .object({ asset, total: quantity, available: quantity })
  .refine((b) => new D(b.available).lte(b.total));
export type Balance = z.infer<typeof balance>;
export const event = z
  .object({
    id: z.string().trim().min(1).max(96),
    asset,
    kind: z.enum(["BUY", "SELL", "DEPOSIT", "WITHDRAWAL", "OPENING", "VERIFY"]),
    at: z.iso
      .datetime({ offset: true })
      .transform((s) => new Date(s).toISOString()),
    quantity,
    price: quantity.nullable(),
    fee: signed,
    feeAsset: asset.nullable(),
    note: z.string().max(180).default(""),
  })
  .superRefine((e, ctx) => {
    if (!["OPENING", "VERIFY"].includes(e.kind) && !new D(e.quantity).gt(0))
      ctx.addIssue({ code: "custom", message: "数量は正数" });
    if (
      (["BUY", "SELL", "OPENING"].includes(e.kind) && e.price === null) ||
      (["BUY", "SELL"].includes(e.kind) &&
        e.price !== null &&
        new D(e.price).isZero())
    )
      ctx.addIssue({ code: "custom", message: "単価が必要" });
    if (
      ["OPENING", "VERIFY"].includes(e.kind) &&
      (!e.note.trim() || !new D(e.fee).isZero())
    )
      ctx.addIssue({
        code: "custom",
        message: "開始原価の根拠と手数料0が必要",
      });
  });
export type Entry = z.infer<typeof event>;
export function valueBalances(rows: Balance[], prices: Record<string, string>) {
  let known = new D(0),
    complete = true;
  const details = rows.map((b) => {
    const rate = b.asset === "JPY" ? "1" : (prices[b.asset] ?? null);
    const value = new D(b.total).isZero()
      ? "0"
      : rate
        ? new D(rate).mul(b.total).toFixed()
        : null;
    if (value === null) complete = false;
    else known = known.plus(value);
    return { ...b, rate, value };
  });
  return {
    known: known.toFixed(),
    total: complete ? known.toFixed() : null,
    details,
  };
}
export function movingAverage(
  rows: Entry[],
  balance: string,
  marketValue: string | null,
  through: string,
) {
  const sorted = rows
    .filter((e) => e.at <= through)
    .sort((a, b) => a.at.localeCompare(b.at));
  const start = sorted.findLastIndex((e) => e.kind === "OPENING");
  if (start < 0) return null;
  let units = new D(0),
    cost = new D(0),
    realized = new D(0);
  const period = sorted.slice(start);
  if (start > 0 && sorted[start - 1].at === period[0].at) return null;
  for (const [i, e] of period.entries()) {
    if (i && period[i - 1].at === e.at) return null;
    if (
      !new D(e.fee).isZero() &&
      (e.feeAsset !== "JPY" || new D(e.fee).isNegative())
    )
      return null;
    const q = new D(e.quantity);
    if (e.kind === "BUY" || e.kind === "OPENING") {
      units = units.plus(q);
      cost = cost.plus(q.mul(e.price!)).plus(e.fee);
    } else if (e.kind === "SELL" && q.lte(units) && units.gt(0)) {
      const removed = cost.mul(q).div(units);
      realized = realized.plus(q.mul(e.price!)).minus(e.fee).minus(removed);
      cost = cost.minus(removed);
      units = units.minus(q);
    } else return null;
  }
  if (!units.eq(balance)) return null;
  return {
    since: period[0].at,
    cost: cost.toFixed(),
    realized: realized.toFixed(),
    unrealized:
      marketValue === null ? null : new D(marketValue).minus(cost).toFixed(),
  };
}
