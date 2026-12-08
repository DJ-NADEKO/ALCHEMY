import { test, expect } from "@playwright/test";
test("未認証の画面・API", async ({ request }) => {
  for (const url of ["/", "/market", "/portfolio"])
    expect(
      (await request.get(url, { maxRedirects: 0 })).headers().location,
    ).toBe("/login");
  for (const url of [
    "/api/portfolio/summary",
    "/api/portfolio/balances",
    "/api/portfolio/snapshots",
    "/api/portfolio/executions",
    "/api/portfolio/cash-flows",
    "/api/health",
    "/api/market/tickers",
    "/api/market/symbols",
    "/api/market/candles",
  ])
    expect((await request.get(url)).status()).toBe(401);
});
test("モバイル画面でログイン・更新失敗・銘柄と足の切替", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const snapshot = (data: unknown) => ({
    data,
    fetchedAt: "2025-01-01T00:00:00Z",
    stale: false,
  });
  let fail = false;
  await page.route("**/api/health", (r) =>
    r.fulfill({ json: snapshot("OPEN") }),
  );
  await page.route("**/api/market/tickers", (r) =>
    fail
      ? r.fulfill({ status: 503 })
      : r.fulfill({
          json: snapshot([
            { symbol: "BTC", last: "1234567", change: "1.20", timestamp: null },
          ]),
        }),
  );
  await page.route("**/api/market/symbols", (r) =>
    r.fulfill({ json: snapshot(["BTC", "ETH"]) }),
  );
  await page.route("**/api/market/candles?**", (r) =>
    r.fulfill({
      json: snapshot([
        {
          openTime: "1735689600000",
          open: "10",
          high: "12",
          low: "9",
          close: "11",
          volume: "1",
        },
      ]),
    }),
  );
  await page.goto("/login");
  await page.getByLabel("メールアドレス").fill("admin@example.test");
  await page.getByLabel("パスワード").fill("fixture-only");
  await page.getByRole("button", { name: "ログイン" }).click();
  await expect(page.getByText("¥1,234,567")).toBeVisible();
  fail = true;
  await page.getByRole("button", { name: "手動更新" }).click();
  await expect(page.getByText(/古いデータ/)).toBeVisible();
  await expect(page.getByText("¥1,234,567")).toBeVisible();
  await page.getByRole("link", { name: "銘柄詳細" }).click();
  await page
    .getByRole("combobox", { name: "銘柄", exact: true })
    .selectOption("ETH");
  const changed = page.waitForResponse((r) =>
    r.url().includes("symbol=ETH&interval=1hour"),
  );
  await page
    .getByRole("combobox", { name: "時間足", exact: true })
    .selectOption("1hour");
  await changed;
  await expect(page.locator("canvas").first()).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
