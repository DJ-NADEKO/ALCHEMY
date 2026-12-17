import { z } from "zod";
const time = z.number().int().positive();
const sample = z.strictObject({
  started: time,
  sent: time,
  interval: z.number().int().min(30).max(600),
  session: z.uuid(),
  state: z.enum(["running", "degraded", "stopped"]),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  commit: z
    .string()
    .regex(/^[a-f0-9]{40}$/)
    .nullable(),
  lastSuccess: time.nullable(),
  integrity: z.boolean().nullable(),
  fills: z.number().int().nonnegative().nullable(),
  backup: z.strictObject({ at: time, ok: z.boolean() }).nullable(),
  assets: z
    .array(
      z.strictObject({
        symbol: z.enum(["BTC", "ETH"]),
        last: time.nullable(),
        coverage: z.number().min(0).max(1).nullable(),
        blocked: z.boolean(),
      }),
    )
    .max(2),
});
export const input = z
  .strictObject({
    op: z.literal("heartbeat"),
    session: z.uuid(),

    sample,
  })
  .refine((x) =>
    x.op === "heartbeat" ? x.sample?.session === x.session : !x.sample,
  );
export type Health = {
  id: string;
  received: string;
  firstSeen: string;
  observed: number;
  sample: z.infer<typeof sample>;
};
export function status(row: Health, now = Date.now()) {
  const s = row.sample,
    age = now - Date.parse(row.received);
  if (s.state === "stopped") return "OFFLINE";
  if (!Number.isFinite(age) || age < 0 || age > 3 * s.interval * 1000)
    return "UNKNOWN";
  if (
    age > 2 * s.interval * 1000 ||
    s.state !== "running" ||
    !s.integrity ||
    !s.lastSuccess ||
    now - s.lastSuccess > 900000 ||
    s.assets.length !== 2 ||
    s.assets.some(
      (a) =>
        a.blocked ||
        !a.last ||
        a.coverage === null ||
        a.coverage < 1 ||
        now - a.last > 3900000,
    ) ||
    s.backup?.ok === false
  )
    return "DEGRADED";
  return "ONLINE";
}
