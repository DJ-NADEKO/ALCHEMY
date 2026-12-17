import { expect, test } from "@playwright/test";
test("runtime monitor and operations isolation", async ({ page, request }) => {
  await page.goto("/runtime");
  await expect(page).toHaveURL(/login/);
  await page.getByLabel("メールアドレス").fill("admin@example.test");
  await page.getByLabel("パスワード").fill("fixture-only");
  await page.getByRole("button", { name: "ログイン" }).click();
  await page.waitForURL("**/");
  await page.goto("/runtime");
  for (const status of ["ONLINE", "DEGRADED", "OFFLINE", "UNKNOWN"])
    await expect(
      page.getByRole("heading", { name: new RegExp(status) }),
    ).toBeVisible();
  const headers = { authorization: "Bearer " + "x".repeat(40) };
  expect((await request.get("/api/operations/runtime")).status()).toBe(401);
  expect(
    (await request.get("/api/operations/runtime", { headers })).status(),
  ).toBe(200);
  expect(
    (
      await request.post("/api/worker/runtime", {
        headers,
        data: { op: "acquire" },
      })
    ).status(),
  ).toBe(401);
  expect(
    (await request.post("/api/operations/runtime", { headers })).status(),
  ).toBe(405);
});
