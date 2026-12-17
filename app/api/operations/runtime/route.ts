import { createHash, timingSafeEqual } from "node:crypto";
import { control } from "../../../../lib/runtime-server";
import { status, type Health } from "../../../../lib/runtime";
const digest = (s: string) => createHash("sha256").update(s).digest();
export async function GET(req: Request) {
  let code = 503;
  try {
    const key = process.env.RUNTIME_MONITOR_KEY;
    if (
      !key ||
      key.length < 32 ||
      !timingSafeEqual(
        digest(req.headers.get("authorization") ?? ""),
        digest("Bearer " + key),
      )
    )
      return new Response(null, { status: (code = 401) });
    const rows = await control();
    if (!Array.isArray(rows))
      return new Response(null, { status: (code = 429) });
    return Response.json(
      rows.map((row: Health) => ({
        ...row,
        status: status(row),
        mode: "SANDBOX",
        live: false,
      })),
      { status: (code = 200), headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return new Response(null, { status: 503 });
  } finally {
    console.info(
      JSON.stringify({
        event: "runtime_read",
        timestamp: new Date().toISOString(),
        status: code,
      }),
    );
  }
}
