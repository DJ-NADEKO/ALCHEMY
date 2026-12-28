import "server-only";
import { createClient } from "@supabase/supabase-js";
import { z } from "zod";
export async function executionRpc(
  name: "lab_execution_gate" | "portfolio_write",
  op: string,
  body: object,
) {
  const db = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );
  const { data, error } = await db
    .rpc(name, {
      p_user: z.uuid().parse(process.env.ADMIN_USER_ID),
      p_op: op,
      p_body: body,
    })
    .abortSignal(AbortSignal.timeout(4000));
  if (error) throw Error("UNAVAILABLE");
  return data;
}
export const executionGate = (op: string, body: object) =>
  executionRpc("lab_execution_gate", op, body);
