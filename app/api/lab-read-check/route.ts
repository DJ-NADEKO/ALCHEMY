import { admin, session } from "../../../lib/session";
import { probeAccount } from "../../../lib/portfolio/lab-probe";

export const runtime = "nodejs";
const reply = (body: unknown, status: number) =>
  Response.json(body, {
    status,
    headers: { "Cache-Control": "private, no-store" },
  });
// POST triggers a same-origin check only. No writes to the portfolio, no service role.
export async function POST(req: Request) {
  if (!(await admin())) return reply({}, 403);
  if (
    req.headers.get("origin") !== new URL(req.url).origin ||
    req.headers.get("x-alchemy-check") !== "read-only" ||
    req.headers.has("transfer-encoding") ||
    (req.headers.get("content-length") ?? "0") !== "0"
  )
    return reply({}, 403);
  if (
    process.env.VERCEL_ENV !== "production" ||
    process.env.CI ||
    process.env.LAB_READ_CHECK !== "1"
  )
    return reply({ status: "DISABLED" }, 404);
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
