import { admin } from "./session";
import { market } from "./market";
export async function marketResponse(kind: string, request: Request) {
  const json = (body: unknown, status = 200) =>
    Response.json(body, {
      status,
      headers: { "Cache-Control": "private, no-store" },
    });
  if (!(await admin()))
    return json(
      {
        code: "UNAUTHORIZED",
        message: "管理者ログインが必要です",
        retryable: false,
      },
      401,
    );
  try {
    return json(await market(kind, new URL(request.url).searchParams));
  } catch (error) {
    return error instanceof RangeError
      ? json(
          {
            code: "INVALID_QUERY",
            message: "銘柄・時間足・日付を確認してください",
            retryable: false,
          },
          400,
        )
      : json(
          {
            code: "MARKET_UNAVAILABLE",
            message: "市場データの取得または保存に失敗しました",
            retryable: true,
          },
          503,
        );
  }
}
