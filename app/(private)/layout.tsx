import { admin } from "../../lib/session";
import { logout } from "../actions";
import { redirect } from "next/navigation";
import Link from "next/link";
export default async function Layout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (!(await admin())) redirect("/login");
  return (
    <>
      <header>
        <Link className="brand" href="/">
          ALCHEMY
        </Link>
        <nav>
          <Link href="/">市場概況</Link>
          <Link href="/market">銘柄詳細</Link>
          <Link href="/portfolio">資産管理</Link>
          <Link href="/lab">LAB模擬取引</Link>
          <Link href="/runtime">稼働状況</Link>
        </nav>
        <form action={logout}>
          <button>ログアウト</button>
        </form>
      </header>
      <main>{children}</main>
      <footer>AI分析・自動売買は今後の開発対象です。</footer>
    </>
  );
}
