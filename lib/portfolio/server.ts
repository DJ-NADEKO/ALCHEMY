import "server-only";
import { cookies } from "next/headers";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
import { session } from "../session";
import { asset, quantity, valueBalances } from "./model";
import {
  paths,
  parseBalances,
  parseHistory,
  privateRead,
  isExchangeCode,
  isBalanceError,
  historyQuery,
  type Query,
} from "./provider";
import { csvPreview } from "./csv";
import { summarize, type State } from "./state";
import { createHash } from "node:crypto";
const scopes = () =>
  new Set(
    (process.env.GMO_READ_SCOPES ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => Object.hasOwn(paths, s)),
  );
const connected = () =>
  (!process.env.VERCEL_ENV || process.env.VERCEL_ENV === "production") &&
  !process.env.CI &&
  !!(process.env.GMO_API_KEY && process.env.GMO_API_SECRET && scopes().size);
async function prices() {
  const res = await fetch("https://api.coin.z.com/public/v1/ticker", {
    cache: "no-store",
    redirect: "error",
    signal: AbortSignal.timeout(3500),
  });
  if (!res.ok) throw Error("PRICES");
  const ticks = z
    .object({
      status: z.literal(0),
      data: z.array(
        z.object({
          symbol: z.string(),
          last: quantity,
          timestamp: z.iso.datetime(),
        }),
      ),
    })
    .parse(await res.json()).data;
  return Object.fromEntries(
    ticks
      .filter(
        (t) =>
          asset.safeParse(t.symbol).success &&
          Number(t.last) > 0 &&
          Math.abs(Date.now() - Date.parse(t.timestamp)) <= 300000,
      )
      .map((t) => [t.symbol, t.last]),
  );
}
import { labPolicy } from "./lab-policy";

const labOrder = z.object({
  asset,
  side: z.enum(["buy", "sell"]),
  price: quantity,
  quantity,
});
const labInput = z.discriminatedUnion("op", [
  z.object({ op: z.literal("policy"), policy: labPolicy }),
  labOrder.extend({ op: z.literal("preview") }),
  labOrder.extend({
    op: z.literal("prepare"),
    id: z.uuid(),
    snapshotAt: z.iso.datetime({ offset: true }),
  }),
  z.object({ op: z.literal("fill"), id: z.uuid(), fillId: z.uuid(), quantity }),
  z.object({
    op: z.enum([
      "dispatch",
      "dispatch_lost",
      "dispatch_dropped",
      "reconcile",
      "cancel",
      "confirm_cancel",
    ]),
    id: z.uuid(),
  }),
  z.object({ op: z.enum(["stop", "resume"]) }),
]);
const labConflicts = [
  "LAB_STOPPED",
  "LAB_OPEN_ORDER",
  "LAB_ALLOCATION",
  "LAB_FUNDS",
];

async function write(
  user: string,
  op: string,
  body: unknown,
  rpc = "portfolio_write",
) {
  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { error, data } = await db
    .rpc(rpc, {
      p_user: user,
      p_op: op,
      p_body: body,
    })
    .abortSignal(AbortSignal.timeout(6000));
  if (error)
    throw Error(
      [
        "EXPIRED",
        "BUSY",
        "CONFLICT",
        "OVERALLOCATED",
        "STALE_BALANCE",
        "DUPLICATE",
        "FORBIDDEN",
        "INPUT",
        ...labConflicts,
      ].includes(error.message)
        ? error.message
        : "STORAGE",
    );
  return data;
}
async function sync(user: string, q: Query) {
  if (!connected() || !scopes().has(q.unit)) throw Error("DISABLED");
  const token = await write(user, "begin", q);
  try {
    const { data, params } = await privateRead(
      q,
      process.env.GMO_API_KEY!,
      process.env.GMO_API_SECRET!,
      scopes(),
    );
    const at = new Date().toISOString();
    if (q.unit === "balances") {
      const rows = parseBalances(data);
      const valuation = valueBalances(rows, await prices().catch(() => ({})));
      await write(user, "finish", {
        token,
        at,
        valuation,
        rows: [],
        coverage: { range: at, excluded: 0, next: null },
      });
    } else {
      const result = parseHistory(q, data);
      const end = params.toTimestamp;
      const next =
        end && Date.parse(end) < Date.now() - 1000
          ? { ...q, from: end }
          : result.next;
      const range = end
        ? q.from + " ～ " + end
        : q.unit === "fills"
          ? "直近1日・ページ " + q.page
          : "指定した約定ID";
      await write(user, "finish", {
        token,
        rows: result.rows,
        coverage: { range, next, excluded: result.excluded },
      });
    }
  } catch (error) {
    const code =
      error instanceof Error &&
      (isExchangeCode(error.message) ||
        isBalanceError(error.message) ||
        ["INPUT", "STORAGE", "EXPIRED"].includes(error.message))
        ? error.message
        : error instanceof z.ZodError && q.unit === "balances"
          ? "INVALID_BALANCES"
          : "SYNC_FAILED";
    await write(user, "fail", { token, error: code }).catch(() => {});
    throw Error(code);
  }
}
const csvBody = z.object({
  text: z.string().max(200000),
  map: z.record(z.string(), z.string()).default({}),
  confirm: z.string().optional(),
  reason: z.string().trim().max(180).default(""),
});
export async function portfolio(req: Request, kind: string) {
  const json = (body: unknown, status = 200) =>
    Response.json(body, {
      status,
      headers: { "Cache-Control": "private, no-store" },
    });
  try {
    if (!(await cookies()).getAll().some((c) => c.name.startsWith("sb-")))
      return json({ code: "UNAUTHORIZED" }, 401);
    const db = await session();
    const {
      data: { user },
    } = await db.auth.getUser();
    if (!user) return json({ code: "UNAUTHORIZED" }, 401);
    if (
      user.id !== process.env.ADMIN_USER_ID ||
      (await db.rpc("is_alchemy_admin")).data !== true
    )
      return json({ code: "FORBIDDEN" }, 403);
    async function state() {
      const { data, error } = await db.rpc("portfolio_state");
      if (error) throw Error("STORAGE");
      return data as State;
    }
    if (req.method === "GET") {
      if (kind === "lab")
        return json(await write(user.id, "state", {}, "lab_sim"));
      const s = summarize(await state());
      switch (kind) {
        case "summary":
          return json({ ...s, connected: connected(), scopes: [...scopes()] });
        case "balances":
          return json(s.balances);
        case "snapshots":
          return json(s.snapshots);
        case "executions":
          return json(
            s.events.filter((e) => ["BUY", "SELL"].includes(e.payload.kind)),
          );
        case "cash-flows":
          return json(
            s.events.filter((e) =>
              ["DEPOSIT", "WITHDRAWAL"].includes(e.payload.kind),
            ),
          );
        default:
          return json({ code: "NOT_FOUND" }, 404);
      }
    }
    if (req.headers.get("origin") !== new URL(req.url).origin)
      return json({ code: "ORIGIN" }, 403);
    if (!req.headers.get("content-type")?.startsWith("application/json"))
      return json({ code: "INPUT" }, 415);
    const raw = await req.text();
    if (raw.length > 300000) return json({ code: "INPUT" }, 413);
    const body = JSON.parse(raw);
    if (kind === "lab") {
      const { op, ...input } = labInput.parse(body);
      return json(
        await write(
          user.id,
          op,
          "policy" in input ? input.policy : input,
          "lab_sim",
        ),
      );
    }
    if (kind === "sync") await sync(user.id, historyQuery.parse(body));
    else if (kind === "allocations")
      await write(
        user.id,
        "allocate",
        z
          .object({
            asset,
            core: quantity,
            lab: quantity,
            snapshotAt: z.iso.datetime({ offset: true }),
            previousCore: quantity,
            previousLab: quantity,
          })
          .parse(body),
      );
    else if (kind === "imports") {
      const input = csvBody.parse(body);
      let preview;
      try {
        preview = csvPreview(input.text, input.map, (await state()).events);
      } catch {
        throw Error("CSV");
      }
      const digest = createHash("sha256")
        .update(JSON.stringify([input.text, input.map, preview]))
        .digest("hex");
      if (!input.confirm) return json({ items: preview.items, token: digest });
      if (
        input.confirm !== digest ||
        !input.reason ||
        preview.items.some((i) => ["invalid", "hold"].includes(i.status))
      )
        throw Error("CONFLICT");
      await write(user.id, "import", {
        rows: preview.items
          .filter((i) => i.status !== "same")
          .map((i) => i.entry),
        originals: preview.originals,
        reason: input.reason,
      });
    } else return json({ code: "NOT_FOUND" }, 404);
    return json({ ok: true });
  } catch (e) {
    const safe = [
      "STORAGE",
      "SYNC_FAILED",
      "EXCHANGE_AUTH",
      "EXPIRED",
      "BUSY",
      "CONFLICT",
      "OVERALLOCATED",
      "STALE_BALANCE",
      "DUPLICATE",
      "DISABLED",
      "CSV",
      "INPUT",
      ...labConflicts,
    ];
    const code =
      e instanceof Error &&
      (safe.includes(e.message) ||
        isExchangeCode(e.message) ||
        isBalanceError(e.message))
        ? e.message
        : e instanceof z.ZodError || e instanceof SyntaxError
          ? "INPUT"
          : "UNAVAILABLE";
    return json(
      { code },
      ["INPUT", "CSV"].includes(code)
        ? 400
        : [
              "BUSY",
              "CONFLICT",
              "EXPIRED",
              "DISABLED",
              "DUPLICATE",
              "OVERALLOCATED",
              "STALE_BALANCE",
              ...labConflicts,
            ].includes(code)
          ? 409
          : 503,
    );
  }
}
