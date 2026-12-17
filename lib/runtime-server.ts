import "server-only";
import { createClient } from "@supabase/supabase-js";
export async function control(args: Record<string, unknown> = {}) {
  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { data, error } = await db
    .rpc("runtime_control", {
      op: "read",
      rid: null,
      sid: null,

      payload_in: null,
      nonce_in: null,
      stamp: null,
      ...args,
    })
    .abortSignal(AbortSignal.timeout(5000));
  if (error || !data) throw Error("Runtime unavailable");
  return data;
}
export async function readRuntime() {
  return { rows: await control().catch(() => null), now: Date.now() };
}
