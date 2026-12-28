import { notFound } from "next/navigation";
import { admin } from "../../lib/session";
import Check from "./check";
import { checkWindow } from "../../lib/portfolio/lab-window";
export const dynamic = "force-dynamic";
export default async function Page() {
  if (
    process.env.VERCEL_ENV !== "production" ||
    process.env.CI ||
    !checkWindow(process.env.LAB_READ_CHECK) ||
    !(await admin())
  )
    notFound();
  return (
    <main className="p-6 space-y-4">
      <h1>LAB 口座の参照検査</h1>
      <p>
        JPY・BTC・ETHの残高と割当、BTC・ETHの未決注文を検査します。同期や発注は行いません。結果は発注許可を意味しません。
      </p>
      <Check />
    </main>
  );
}
