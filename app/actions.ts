"use server";
import { redirect } from "next/navigation";
import { session, admin } from "../lib/session";
export async function login(form: FormData) {
  const email = form.get("email"),
    password = form.get("password");
  let ok = false;
  if (
    typeof email === "string" &&
    typeof password === "string" &&
    password.length <= 4096
  ) {
    try {
      const client = await session();
      const { error } = await client.auth.signInWithPassword({
        email,
        password,
      });
      ok = !error && (await admin());
      if (!ok && !error) await client.auth.signOut({ scope: "local" });
    } catch {
      /* Show the same message for all failures. */
    }
  }
  redirect(ok ? "/" : "/login?error=1");
}
export async function logout() {
  const db = await session();
  await db.auth.signOut({ scope: "local" });
  redirect("/login");
}
