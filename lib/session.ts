import "server-only";
import { cookies } from "next/headers";
import { createServerClient } from "@supabase/ssr";
export async function session() {
  const jar = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => jar.getAll(),
        setAll(values) {
          try {
            for (const { name, value, options } of values)
              jar.set(name, value, options);
          } catch {
            /* Server Components cannot write cookies. */
          }
        },
      },
    },
  );
}
export async function admin() {
  if (!(await cookies()).getAll().some((c) => c.name.startsWith("sb-")))
    return false;
  try {
    const db = await session();
    const {
      data: { user },
    } = await db.auth.getUser();
    if (!user || user.id !== process.env.ADMIN_USER_ID) return false;
    const { data, error } = await db.rpc("is_alchemy_admin");
    return !error && data === true;
  } catch {
    return false;
  }
}
