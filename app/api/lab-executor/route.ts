import { relay } from "../../../lib/portfolio/lab-relay";
import {
  executionGate,
  executionRpc,
} from "../../../lib/portfolio/execution-server";
import { accountPorts } from "../../../lib/portfolio/lab-account";
export async function POST(req: Request) {
  const e = process.env;
  if (
    e.VERCEL_ENV !== "production" ||
    e.CI ||
    e.LAB_EXECUTOR_ENABLED !== "1" ||
    !e.LAB_EXECUTOR_ID ||
    !e.LAB_EXECUTOR_PUBLIC_KEY ||
    !e.WORKER_PUBLIC_KEYS ||
    !e.GMO_API_KEY ||
    !e.GMO_API_SECRET
  )
    return new Response(null, { status: 503 });
  const { account, refreshBalances } = accountPorts(
    e.GMO_API_KEY,
    e.GMO_API_SECRET,
    new Set(e.GMO_READ_SCOPES?.split(",").map((s) => s.trim())),
    fetch,
    (name, op, body) => {
      if (name !== "portfolio_write") throw Error("FORBIDDEN");
      return executionRpc(name, op, body);
    },
  );
  return relay(req, {
    id: e.LAB_EXECUTOR_ID,
    key: e.LAB_EXECUTOR_PUBLIC_KEY,
    marketKeys: e.WORKER_PUBLIC_KEYS,
    gate: executionGate,
    account,
    refreshBalances,
  });
}
