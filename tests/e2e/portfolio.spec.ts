import { test, expect } from "@playwright/test";
test("資産管理の未接続・部分失敗・モバイル表示・ログアウト", async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/login");
  await page.getByLabel("メールアドレス").fill("admin@example.test");
  await page.getByLabel("パスワード").fill("fixture-only");
  await page.getByRole("button", { name: "ログイン" }).click();
  await page.getByRole("link", { name: "資産管理" }).click();
  await expect(page.getByText(/未接続 · GMO/)).toBeVisible();
  await expect(page.getByRole("button", { name: "同期する" })).toBeDisabled();
  const cross = await context.request.post("/api/portfolio/sync", {
    headers: { Origin: "https://other.example" },
    data: { unit: "balances" },
  });
  expect(cross.status()).toBe(403);
  let failed = false;
  await page.route("**/api/portfolio/summary", (r) =>
    r.fulfill({
      json: {
        connected: true,
        scopes: ["balances"],
        snapshots: [
          {
            captured_at: "2025-01-01T00:00:00Z",
            valuation: { total: "123", known: "123", details: [] },
          },
        ],
        balances: [],
        orphans: [],
        events: [],
        audit: [],
        runs: failed
          ? [
              {
                started_at: "2025-01-02T00:00:00Z",
                request: { unit: "balances" },
                status: "failed",
                coverage: null,
              },
            ]
          : [],
      },
    }),
  );
  await page.route("**/api/portfolio/sync", (r) => {
    failed = true;
    return r.fulfill({ status: 503, json: { code: "SYNC_FAILED" } });
  });
  await page.getByRole("button", { name: "表示を更新" }).click();
  await page.getByRole("button", { name: "同期する" }).click();
  await expect(page.getByText(/最終成功時の値/)).toBeVisible();
  await expect(page.locator("b").first()).toHaveText("123 円");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "ログアウト" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect((await context.request.get("/api/portfolio/summary")).status()).toBe(
    401,
  );
});

test("模擬Authで非管理者403と期限間近の管理者セッション更新", async ({
  browser,
}) => {
  const { createServerClient } = await import("@supabase/ssr");
  for (const [email, status] of [
    ["other@example.test", 403],
    ["expired@example.test", 200],
  ] as const) {
    const ctx = await browser.newContext();
    try {
      const db = createServerClient("http://127.0.0.1:14388", "fixture", {
        cookies: {
          getAll: async () =>
            (await ctx.cookies()).map(({ name, value }) => ({ name, value })),
          setAll: async (values) =>
            ctx.addCookies(
              values.map(({ name, value }) => ({
                name,
                value,
                url: "http://127.0.0.1:14389",
              })),
            ),
        },
      });
      expect(
        (await db.auth.signInWithPassword({ email, password: "fixture-only" }))
          .error,
      ).toBeNull();
      const before = (await ctx.cookies())[0].value;
      const r = await ctx.request.get(
        "http://127.0.0.1:14389/api/portfolio/summary",
      );
      expect(r.status()).toBe(status);
      if (status === 200)
        expect((await ctx.cookies())[0].value).not.toBe(before);
    } finally {
      await ctx.close();
    }
  }
});
