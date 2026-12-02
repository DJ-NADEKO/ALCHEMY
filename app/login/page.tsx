import { login } from "../actions";
import { Button } from "../../components/ui/button";
export default async function Login({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  return (
    <main className="login">
      <div className="brand">ALCHEMY</div>
      <section className="panel">
        <h1>管理者ログイン</h1>
        <form action={login}>
          <label>
            メールアドレス
            <input name="email" autoComplete="username" type="email" required />
          </label>
          <label>
            パスワード
            <input
              name="password"
              autoComplete="current-password"
              type="password"
              required
            />
          </label>
          {(await searchParams).error && (
            <p role="alert">
              ログインできませんでした。認証情報と管理者設定を確認してください。
            </p>
          )}
          <Button>ログイン</Button>
        </form>
      </section>
    </main>
  );
}
