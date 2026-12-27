import { admin } from "../../../lib/session";
import { gmo } from "../../../lib/gmo";
export async function GET() {
  const headers = { "Cache-Control": "private, no-store" };
  if (!(await admin())) return Response.json({}, { status: 403, headers });
  try {
    const quotes = (await gmo().tickers()).filter(
      (t) => t.symbol === "BTC" || t.symbol === "ETH",
    );
    return Response.json(quotes, { headers });
  } catch {
    return Response.json({}, { status: 503, headers });
  }
}
