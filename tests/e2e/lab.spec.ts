import { expect, test } from "@playwright/test";

test("管理者がLAB画面から予約し、応答消失を照合する", async ({ page }) => {
  const path = "**/api/portfolio/lab";
  let order: Record<string, unknown> | undefined;
  let policy: object | null = null;
  const snapshotAt = "2026-01-01T00:00:00Z";
  await page.goto("/login");
  await page.getByLabel("メールアドレス").fill("admin@example.test");
  await page.getByLabel("パスワード").fill("fixture-only");
  await page.getByRole("button", { name: "ログイン" }).click();
  await page.route(path, async (route) => {
    if (route.request().method() === "GET")
      return route.fulfill({
        json: { stopped: false, orders: order ? [order] : [], policy },
      });
    const body = route.request().postDataJSON();
    switch (body.op) {
      case "policy":
        expect(body.policy.dailyCount).toBe(2);
        policy = body.policy;
        break;
      case "preview":
        expect(body).toEqual({
          op: "preview",
          asset: "BTC",
          side: "buy",
          price: "100",
          quantity: "2",
        });
        return route.fulfill({
          json: {
            snapshotAt,
            notional: "200",
            fee: "0.2",
            reserved: "200.2",
            reservedAsset: "JPY",
          },
        });
      case "prepare":
        expect(body.snapshotAt).toBe(snapshotAt);
        order = { ...body, status: "prepared", filled: "0", reserved: "200.2" };
        break;
      case "dispatch_lost":
        expect(body.id).toBe(order?.id);
        order = { ...order, status: "unknown" };
        break;
      case "reconcile":
        expect(body.id).toBe(order?.id);
        order = { ...order, status: "open" };
        break;
      default:
        throw Error("Unexpected LAB operation");
    }
    return route.fulfill({ json: true });
  });
  await page.getByRole("link", { name: "LAB模擬取引" }).click();
  await page.getByLabel("対象銘柄").selectOption("BTC");
  await page.getByLabel("LAB資金上限（円）").fill("250");
  await page.getByLabel("1注文上限（円）").fill("200");
  await page.getByLabel("日次取引金額上限（円）").fill("250");
  await page.getByLabel("日次注文件数上限").fill("2");
  await page.getByLabel("日次損失上限（円）").fill("10");
  await page.getByLabel("停止時の未決注文").selectOption("review");
  await page.getByRole("button", { name: "運用条件を保存" }).click();
  await expect(page.getByText("運用条件を保存しました。")).toBeVisible();
  await page.getByLabel("指値（円）").fill("100");
  await page.getByLabel("数量", { exact: true }).fill("2");
  await page.getByRole("button", { name: "プレビュー" }).click();
  await expect(page.getByText(/予約 200.2 JPY/)).toBeVisible();
  await page.getByRole("button", { name: "模擬注文を予約" }).click();
  await page.getByRole("button", { name: "受付後の応答消失を再現" }).click();
  await expect(
    page.getByRole("heading", { name: /送信結果不明/ }),
  ).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("LAB資金上限（円）")).toHaveValue("250");
  await page.getByRole("button", { name: "送信結果を照合" }).click();
  await expect(page.getByRole("heading", { name: /受付済み/ })).toBeVisible();
});
