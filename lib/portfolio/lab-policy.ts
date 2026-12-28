import { z } from "zod";
import { Decimal } from "decimal.js";
import { candidates } from "../domain.ts";
import { quantity } from "./model.ts";

const positive = quantity.refine((value) => new Decimal(value).gt(0));
export const labPolicy = z
  .object({
    symbol: z.enum(candidates),
    budget: positive,
    orderLimit: positive,
    dailyAmount: positive,
    dailyCount: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    dailyLoss: positive,
    onStop: z.enum(["review", "cancel"]),
    maxSpreadBps: z.number().int().min(1).max(25).optional(),
    ttlSeconds: z.number().int().min(10).max(3600).optional(),
    hours: z.number().int().min(1).max(24).optional(),
    runtime: z.literal("continuous").optional(),
  })
  .refine((p) => !p.runtime || p.hours === undefined)
  .refine(
    ({ orderLimit, budget, dailyAmount }) =>
      new Decimal(orderLimit).lte(budget) &&
      new Decimal(orderLimit).lte(dailyAmount),
  );
export type LabPolicy = z.infer<typeof labPolicy>;
