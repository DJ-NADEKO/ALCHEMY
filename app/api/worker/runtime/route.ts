import { verifyWorker } from "../../../../lib/worker-signature.mjs";
import { input } from "../../../../lib/runtime";
import { control } from "../../../../lib/runtime-server";
export async function POST(req: Request) {
  try {
    const reader = req.body?.getReader();
    if (!reader) return new Response(null, { status: 400 });
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 4096) return new Response(null, { status: 413 });
      chunks.push(value);
    }
    const raw = Buffer.concat(chunks);
    const auth = verifyWorker(
      req.headers,
      req.method,
      new URL(req.url).pathname,
      raw,
      process.env.WORKER_PUBLIC_KEYS,
    );
    if (!auth.id) return new Response(null, { status: 401 });
    let body;
    try {
      body = input.parse(JSON.parse(raw.toString()));
    } catch {
      return new Response(null, { status: 400 });
    }

    const data = await control({
      op: body.op,
      rid: auth.id,
      sid: body.session,

      payload_in: body.sample ?? null,
      nonce_in: auth.nonce,
      stamp: auth.timestamp,
    });
    return Response.json(data, {
      status: data.error ?? 200,
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return new Response(null, { status: 503 });
  }
}
