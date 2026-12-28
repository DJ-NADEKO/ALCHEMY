import { z } from "zod";
import { labPolicy } from "./lab-policy.ts";
import { quantity } from "./model.ts";

export const rehearsalStrategy = "knn-1h-v1";
export const rehearsalV2 = "knn-1h-shadow-v2";
const settings = {
  strategy: z.enum([rehearsalStrategy, rehearsalV2]),
  maxSpreadBps: z.number().int().min(1).max(25),
  ttlSeconds: z.number().int().min(10).max(3600),
};
export const rehearsalCommand = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("revoke") }),
  z.strictObject({
    op: z.literal("approve"),
    revision: z.uuid(),
    policy: labPolicy,
    ...settings,
    hours: z.number().int().min(1).max(24),
  }),
]);
const allocation = z.object({
  core: quantity.nullable(),
  lab: quantity.nullable(),
});
export const rehearsalState = z.object({
  revision: z.uuid(),
  policy: labPolicy.nullable(),
  stopped: z.boolean(),
  at: z.number().int().positive(),
  terms: z
    .strictObject({
      ...settings,
      validFrom: z.number().int().positive(),
      expires: z.number().int().positive().nullable(),
    })
    .nullable(),
  jpy: allocation,
  coin: allocation,
});
export type RehearsalState = z.infer<typeof rehearsalState>;
