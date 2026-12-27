import { expect, test } from "@playwright/test";
test("おまかせ→手動調整→保存→再読込。注文や承認はしない", async ({ page }) => {
  let policy: unknown = null;
  let writes = 0;
  await page.route("**/api/market/**", (r) =>
    r.fulfill({ status: 503, json: {} }),
  );
  await page.route("**/api/portfolio/lab", (r) => {
    if (r.request().method() === "GET")
      return r.fulfill({ json: { policy, orders: [], stopped: false } });
    const body = r.request().postDataJSON();
    expect(body.op).toBe("policy");
    writes++;
    policy = body.policy;
    return r.fulfill({ json: true });
  });
  await page.route("**/api/lab-quotes", (r) =>
    r.fulfill({
      json: ["BTC", "ETH"].map((symbol, i) => ({
        symbol,
        bid: "10000",
        ask: i ? "10002" : "10004",
        timestamp: new Date().toISOString(),
      })),
    }),
  );
  await page.goto("/login");
  await page.getByLabel("メールアドレス").fill("admin@example.test");
  await page.getByLabel("パスワード").fill("fixture-only");
  await page.getByRole("button", { name: "ログイン" }).click();
  await page.getByRole("link", { name: "LAB模擬取引" }).click();
  await page.getByLabel("LAB資金上限（円）").fill("500");
  await page.getByLabel("日次損失上限（円）").fill("50");
  await page.getByText("おまかせで案を作成").click();
  await expect(page.getByLabel("対象銘柄")).toHaveValue("ETH");
  expect(writes).toBe(0);
  await page.getByLabel("指値の有効秒数").fill("45");
  await page.getByText("運用条件を保存", { exact: true }).click();
  await expect(page.getByText("運用条件を保存しました。")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("指値の有効秒数")).toHaveValue("45");
  await expect(page.getByLabel("1注文上限（円）")).toHaveValue("50");
  expect(writes).toBe(1);
});
