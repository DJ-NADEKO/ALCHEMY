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
  await expect(
    page.getByText(/算出不可（連続する確定足が20本必要）/),
  ).toBeVisible();
  await page.getByText("バックテスト · 買い持ちと20本移動平均").click();
  await expect(page.getByText(/連続確定足21本以上/)).toBeVisible();
  await page.unroute("**/api/market/candles?**");
  await page.route("**/api/market/candles?**", (route) =>
    route.fulfill({
      json: snapshot(
        Array.from({ length: 21 }, (_, index) => ({
          openTime: String(Date.UTC(2024, 11, 30) + index * 3600000),
          open: "100",
          high: "100",
          low: "100",
          close: "100",
          volume: "1",
        })),
      ),
    }),
  );
  await page.getByRole("button", { name: "手動更新" }).click();
  await expect(page.getByText(/純損益 -399.20/)).toBeVisible();
  await page.getByLabel("初期資金（円）").fill("200000");
  await expect(page.getByText(/純損益 -798.40/)).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: /結果を保存/ }).click();
  expect((await download).suggestedFilename()).toBe(
    "alchemy-ETH-1hour-backtest.json",
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
