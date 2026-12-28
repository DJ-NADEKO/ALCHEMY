import { admin, session } from "../../../lib/session";
import { probeAccount } from "../../../lib/portfolio/lab-probe";
import {
  probeOrderHistory,
  probeLookupAccess,
} from "../../../lib/portfolio/provider";
import { checkWindow } from "../../../lib/portfolio/lab-window";

export const runtime = "nodejs";
const reply = (body: unknown, status: number) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
// POST triggers a same-origin check only. No writes to the portfolio, no service role.
export async function POST(req: Request) {
  if (!(await admin())) return reply({}, 403);
  const mode = req.headers.get("x-alchemy-check");
  if (
    req.headers.get("origin") !== new URL(req.url).origin ||
    (mode !== "read-only" && mode !== "history" && mode !== "lookup") ||
    req.headers.has("transfer-encoding") ||
    (req.headers.get("content-length") ?? "0") !== "0"
  )
    return reply({}, 403);
  if (
    process.env.VERCEL_ENV !== "production" ||
    process.env.CI ||
    !checkWindow(process.env.LAB_READ_CHECK) ||
    req.headers.get("host") !== "alchemy-lake-one.vercel.app"
  )
    return reply({ status: "DISABLED" }, 404);
  if (mode === "history" || mode === "lookup") {
    const env = {
      GMO_API_KEY: process.env.GMO_API_KEY,
      GMO_API_SECRET: process.env.GMO_API_SECRET,
      GMO_READ_SCOPES: "fills,orders,lookup",
    };
    if (mode === "lookup") {
      const result = await probeLookupAccess(env, fetch);
      return reply(result, result.status === "LOOKUP_RESPONDED" ? 200 : 409);
    }
    const result = await probeOrderHistory(env, fetch);
    return reply(result, result.status === "HISTORY_MATCH" ? 200 : 409);
  }
  const result = await probeAccount(
    process.env,
    async () => {
      const db = await session();
      const { data, error } = await db
        .rpc("portfolio_state")
        .abortSignal(AbortSignal.timeout(4000));
      return error ? null : data;
    },
    fetch,
  );
  return reply(
    result,
    result.status === "INCONCLUSIVE"
      ? 503
      : result.status === "DISABLED"
        ? 409
        : 200,
  );
}
