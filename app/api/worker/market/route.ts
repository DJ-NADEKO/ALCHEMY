import { createClient } from "@supabase/supabase-js";
import { validateWorkerBatch } from "../../../../lib/worker-market.ts";
import { verifyWorker } from "../../../../lib/worker-signature.mjs";

export const runtime = "nodejs";
const limit = 96 * 1024;

export async function POST(request: Request) {
  const started = performance.now();
  function reply(
    status: number,
    code: string,
    symbol: string | null = null,
    saved?: number,
  ) {
    const entry = {
      timestamp: new Date().toISOString(),
      level: status < 400 ? "info" : status < 500 ? "warn" : "error",
      phase: "worker_market_ingest",
      target: "SUPABASE",
      httpStatus: status,
      errorCode: status < 400 ? null : code,
      classification: code,
      symbol,
      retries: 0,
      durationMs: Math.round(performance.now() - started),
      summary: code,
    };
    console.log(JSON.stringify(entry));
    return Response.json(saved === undefined ? { code } : { saved }, {
      status,
      headers: {
        "Cache-Control": "no-store",
        ...(status === 429 ? { "Retry-After": "60" } : {}),
      },
    });
  }
  if (!request.headers.has("x-worker-key-id"))
    return reply(401, "UNAUTHORIZED");

  let raw: Buffer;
  try {
    const reader = request.body?.getReader();
    if (!reader) return reply(400, "INVALID_BODY");
    const chunks: Uint8Array[] = [];
    let bytes = 0;

    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > limit) {
        await reader.cancel();
        return reply(413, "BODY_TOO_LARGE");
      }
      chunks.push(value);
    }
    raw = Buffer.concat(chunks);
  } catch {
    return reply(400, "INVALID_BODY");
  }
  const now = Date.now();
  const proof = verifyWorker(
    request.headers,
    request.method,
    new URL(request.url).pathname,
    raw,
    process.env.WORKER_PUBLIC_KEYS,
    now,
  );
  if (proof.error) return reply(401, proof.error);
  let input: unknown;
  try {
    input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw));
  } catch {
    return reply(400, "INVALID_BODY");
  }
  const batch = validateWorkerBatch(input, now);
  if (!batch) return reply(400, "INVALID_BATCH");
  try {
    const db = createClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.SUPABASE_SERVICE_ROLE_KEY!,
      {
        auth: { persistSession: false, autoRefreshToken: false },
      },
    );
    const fetchedAt = new Date(now).toISOString();
    const { data, error } = await db
      .rpc("worker_save_signed_candles", {
        p_key_id: proof.id,
        p_nonce: proof.nonce,
        p_timestamp: proof.timestamp,
        p_symbol: batch.symbol,
        p_rows: batch.candles.map(({ openTime, ...values }) => ({
          ...values,
          open_time: new Date(Number(openTime)).toISOString(),
          fetched_at: fetchedAt,
          is_closed: true,
        })),
      })
      .abortSignal(AbortSignal.timeout(8000));
    if (error || !Number.isInteger(data))
      return reply(503, "STORAGE_UNAVAILABLE", batch.symbol);
    if (data === -2) return reply(409, "REPLAY_REJECTED", batch.symbol);
    if (data === -3) return reply(401, "SIGNATURE_EXPIRED", batch.symbol);
    if (data === -1) return reply(429, "RATE_LIMITED", batch.symbol);
    return reply(200, "SAVED", batch.symbol, data);
  } catch {
    return reply(503, "STORAGE_UNAVAILABLE", batch.symbol);
  }
}
