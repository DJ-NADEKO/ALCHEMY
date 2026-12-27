import { Decimal } from "decimal.js";
import { z } from "zod";
import { balance, quantity } from "./model.ts";
import {
  checkActiveOrders,
  parseBalances,
  privateRead,
  isExchangeCode,
} from "./provider.ts";

const D = Decimal.clone({ precision: 100 });
const snapshot = z.object({
  snapshots: z.array(
    z.object({
      captured_at: z.iso.datetime({ offset: true }),
      valuation: z.object({ details: z.array(balance) }),
    }),
  ),
  runs: z.array(
    z.object({
      status: z.string(),
      request: z.object({ unit: z.string().optional() }),
    }),
  ),
  allocations: z.array(
    z.object({ asset: z.string(), core: quantity, lab: quantity }),
  ),
});
type Rows = ReturnType<typeof parseBalances>;
const assets = ["JPY", "BTC", "ETH"] as const;
function compare(data: unknown, rows: Rows, now: number) {
  const s = snapshot.safeParse(data);
  if (!s.success) return "UNAVAILABLE";
  const { snapshots, runs, allocations } = s.data;
  const snap = snapshots[0];
  if (runs.some((r) => r.status === "running")) return "BUSY";
  if (
    !snap ||
    runs.find((r) => r.request.unit === "balances")?.status !== "success"
  )
    return "UNVERIFIED";
  const age = now - Date.parse(snap.captured_at);
  if (age < 0 || age > 300000) return "STALE";
  let unassigned = false;
  let zeroWithoutRecord = false;
  for (const asset of assets) {
    const actual = rows.find((r) => r.asset === asset);
    const prior = snap.valuation.details.filter((r) => r.asset === asset);
    const split = allocations.filter((r) => r.asset === asset);
    if (!actual || prior.length !== 1) return "INCOMPLETE";
    if (
      !new D(actual.total).eq(prior[0].total) ||
      !new D(actual.available).eq(prior[0].available)
    )
      return "MISMATCH";
    if (!new D(actual.total).eq(actual.available)) return "RESERVED";
    if (split.length > 1) return "UNSAFE";
    if (!split.length) {
      if (new D(actual.total).isZero()) zeroWithoutRecord = true;
      else unassigned = true;
      continue;
    }
    const sum = new D(split[0].core).plus(split[0].lab);
    if (sum.gt(actual.total) || new D(split[0].core).gt(actual.available))
      return "UNSAFE";
    if (sum.lt(actual.total)) unassigned = true;
  }
  if (unassigned) return "UNASSIGNED";
  return zeroWithoutRecord ? "ZERO_NO_ALLOCATION_RECORD" : "MATCH";
}
// No mutation or live-order dependency. Only status categories leave this boundary.
export async function probeAccount(
  env: Record<string, string | undefined>,
  readState: () => Promise<unknown>,
  request: typeof fetch,
  clock = Date.now,
) {
  const scopes = new Set(
    (env.GMO_READ_SCOPES ?? "").split(",").map((s) => s.trim()),
  );
  const key = env.GMO_API_KEY,
    secret = env.GMO_API_SECRET;
  if (!key || !secret || !scopes.has("balances"))
    return { status: "DISABLED" } as const;
  const started = clock();
  let phase = "balances";
  try {
    const rows = parseBalances(
      (
        await privateRead(
          { unit: "balances", symbol: "BTC", page: 1 },
          key,
          secret,
          scopes,
          request,
        )
      ).data,
    );
    const balances = assets.every((asset) =>
      rows.some((r) => r.asset === asset),
    )
      ? "OK"
      : "INCOMPLETE";
    const activeOrders: Record<string, string> = {
      BTC: "SCOPE_MISSING",
      ETH: "SCOPE_MISSING",
    };
    let failure: { phase: string; reason: string } | undefined;
    if (scopes.has("activeOrders")) {
      activeOrders.BTC = activeOrders.ETH = "NOT_CHECKED";
      for (const asset of ["BTC", "ETH"] as const) {
        phase = asset;
        try {
          activeOrders[asset] = await checkActiveOrders(
            asset,
            key,
            secret,
            scopes,
            request,
          );
        } catch (e) {
          // The owner observed zero in the UI, but GMO does not document {}
          // as an empty list. Record this shape independently for each GET.
          if (e instanceof Error && e.message === "GMO_RESPONSE_EMPTY_OBJECT") {
            activeOrders[asset] = "EMPTY_OBJECT_UNVERIFIED";
            failure ??= { phase: asset, reason: e.message };
            continue;
          }
          // Do not repeat an authorization failure on another symbol.
          activeOrders[asset] = "UNVERIFIED";
          failure = {
            phase: asset,
            reason:
              e instanceof Error && isExchangeCode(e.message)
                ? e.message
                : "INVALID_RESPONSE",
          };
          break;
        }
      }
    }
    phase = "portfolio";
    const raw = await readState().catch(() => null);
    const now = clock();
    const comparison =
      now < started || now - started > 10000
        ? "STALE"
        : compare(raw, rows, now);
    const ok =
      balances === "OK" &&
      Object.values(activeOrders).every((v) => v === "EMPTY") &&
      comparison === "MATCH";
    return {
      status: failure ? "INCONCLUSIVE" : ok ? "CHECKED" : "REVIEW",
      ...failure,
      balances,
      activeOrders,
      comparison,
    } as const;
  } catch (e) {
    return {
      status: "INCONCLUSIVE",
      phase,
      reason:
        e instanceof Error && isExchangeCode(e.message)
          ? e.message
          : "INVALID_RESPONSE",
    } as const;
  }
}
