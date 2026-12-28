import { z } from "zod";
import { verifyWorker, signer } from "../worker-signature.mjs";
import { preparation, type readAccount } from "./lab-account.ts";
import { spec } from "./spot-rules.ts";
import { balance } from "./model.ts";
type Gate = (op: string, body: object) => Promise<unknown>;
const headers = { "Cache-Control": "private, no-store" };
const deny = (status: number) => new Response(null, { status, headers });
export async function stopRequest(
  req: Request,
  admin: () => Promise<boolean>,
  gate: Gate,
) {
  try {
    const url = new URL(req.url);
    // Next can normalize loopback URLs to localhost. Preserve the actual Host
    // for an exact browser origin check including the port.
    const host = req.headers.get("host") ?? url.host;
    if (
      !["GET", "POST"].includes(req.method) ||
      (req.body && !(await req.body.getReader().read()).done) ||
      url.search
    )
      return deny(400);
    if (
      req.method === "POST" &&
      (req.headers.get("origin") !== url.protocol + "//" + host ||
        req.headers.get("x-alchemy-stop") !== "1")
    )
      return deny(403);
    if (!(await admin())) return deny(401);
    const result = z
      .object({
        stopped: z.boolean(),
        stoppedAt: z.string().nullable(),
        unresolved: z.boolean(),
      })
      .parse(await gate(req.method === "POST" ? "stop" : "status", {}));
    if (req.method === "POST" && !result.stopped) return deny(503);
    return Response.json(result, { headers });
  } catch {
    return deny(503);
  }
}
const path = "/api/lab-executor";
const identity = z.strictObject({
  id: z.string().regex(/^[0-9a-f]{32}$/),
  cut: z.int().positive(),
});
const input = z.discriminatedUnion("op", [
  z.strictObject({
    op: z.enum(["prepare", "state", "refresh"]),
    body: z.strictObject({}),
  }),
  z.strictObject({
    op: z.enum(["funds", "preflight"]),
    body: z.strictObject({ symbol: z.enum(["BTC", "ETH"]) }),
  }),
  z.strictObject({
    op: z.enum(["claim", "dispatch"]),
    body: identity.extend({
      revision: z.uuid(),
      until: z.int().positive(),
      snapshot: preparation.shape.snapshot,
    }),
  }),
  z.strictObject({ op: z.literal("settle"), body: identity }),
]);
type Relay = {
  id: string;
  key: string;
  marketKeys: string;
  gate: Gate;
  account: ReturnType<typeof readAccount>;
  refreshBalances: () => Promise<void>;
};
export async function relay(req: Request, io: Relay, clock = Date.now) {
  try {
    const url = new URL(req.url);
    if (
      req.method !== "POST" ||
      url.pathname !== path ||
      url.search ||
      !req.body
    )
      return deny(400);
    const reader = req.body.getReader(),
      parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4096) return deny(413);
      parts.push(value);
    }
    const raw = Buffer.concat(parts);
    const auth = verifyWorker(
      req.headers,
      req.method,
      path,
      raw,
      JSON.stringify({ [io.id]: io.key }),
      clock(),
    );
    if (
      !auth.id ||
      auth.id !== io.id ||
      !auth.timestamp ||
      Math.abs(clock() - auth.timestamp * 1000) > 15000
    )
      return deny(401);
    const keys = z
      .record(z.string(), z.string())
      .parse(JSON.parse(io.marketKeys));
    if (
      Object.hasOwn(keys, io.id) ||
      Object.values(keys).some((k) =>
        Buffer.from(k, "base64").equals(Buffer.from(io.key, "base64")),
      )
    )
      return deny(403);
    const parsed = input.safeParse(JSON.parse(raw.toString()));
    if (!parsed.success) return deny(400);
    if (
      (await io.gate("nonce", { nonce: auth.nonce, stamp: auth.timestamp })) !==
      true
    )
      return deny(403);
    const { op, body } = parsed.data;
    if (op === "refresh") {
      await io.refreshBalances();
      return Response.json(true, { headers });
    }
    if (op === "funds" || op === "preflight")
      return Response.json(await io.account[op](body.symbol), { headers });
    return Response.json(await io.gate(op, body), { headers });
  } catch {
    return deny(503);
  }
}
const funds = z.object({ at: z.int().positive(), jpy: balance, coin: balance });
export function remotePorts(
  id: string,
  pem: string,
  send: (req: Request) => Promise<Response>,
  clock = Date.now,
) {
  const sign = signer(id, pem, path);
  const gate = async (op: string, body: object) => {
    const raw = JSON.stringify(input.parse({ op, body }));
    const req = new Request("https://alchemy-lake-one.vercel.app" + path, {
      method: "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        "Content-Type": "application/json",
        ...sign(Buffer.from(raw), clock()),
      },
      body: raw,
      signal: AbortSignal.timeout(
        op === "refresh" || op === "preflight" ? 10000 : 4500,
      ),
    });
    const res = await send(req);
    if (res.status !== 200 || res.redirected)
      throw Error("CONTROL_UNAVAILABLE");
    return (await res.json()) as unknown;
  };
  const account: Relay["account"] = {
    funds: async (symbol) => funds.parse(await gate("funds", { symbol })),
    preflight: async (symbol) =>
      z
        .object({ balances: funds, rules: spec })
        .parse(await gate("preflight", { symbol })),
  };
  return {
    account,
    gate,
    async refreshBalances() {
      z.literal(true).parse(await gate("refresh", {}));
    },
  };
}
