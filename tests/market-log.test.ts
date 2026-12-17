import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gmo, GmoPublicError } from "../lib/gmo.ts";

test("GMO records HTTP status and actual retry count without retaining response contents", async () => {
  let calls = 0;
  const provider = gmo(
    async () => {
      calls++;
      return new Response("secret-response-body", { status: 503 });
    },
    async () => {},
  );
  await assert.rejects(provider.symbols(), (error: unknown) => {
    assert.ok(error instanceof GmoPublicError);
    assert.equal(error.httpStatus, 503);
    assert.equal(error.retries, 2);
    assert.doesNotMatch(error.message, /secret-response-body/);
    return true;
  });
  assert.equal(calls, 3);
});

test("collector emits safe JSON for configuration errors, including webhook configuration", () => {
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", "scripts/collect-market.mjs"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        NEXT_PUBLIC_SUPABASE_URL: "invalid-connection-secret",
        SUPABASE_SERVICE_ROLE_KEY: "fixture-private-key",
        MARKET_ALERT_WEBHOOK_URL: "http://localhost/webhook-secret",
        SANDBOX_DB_PATH: "",
      },
    },
  );
  assert.equal(result.status, 1);
  assert.doesNotMatch(
    result.stderr + result.stdout,
    /invalid-connection-secret|fixture-private-key|webhook-secret/,
  );
  const events = result.stderr
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    events.map((entry) => entry.event),
    ["operation_failed", "collection_failed", "notification_failed"],
  );
  assert.equal(events[0].target, "SUPABASE");
  assert.equal(events[0].phase, "configure");
  assert.equal(events[0].httpStatus, null);
  assert.equal(events[0].errorCode, "CONFIG");
  assert.equal(events[0].retries, 0);
  assert.match(events[0].timestamp, /Z$/);
  assert.ok(events[0].durationMs >= 0);
});

test("collector distinguishes partial failure, data gap and blocked SANDBOX", () => {
  const directory = mkdtempSync(join(tmpdir(), "alchemy-log-"));
  const preload = `
    globalThis.fetch = async (input) => {
      const url = new URL(typeof input === "string" ? input : input.url);
      if (url.hostname === "api.coin.z.com") {
        const openTime = String(Math.floor(Date.now() / 60000) * 60000 - 60000);
        const data = url.pathname.endsWith("/symbols") ? [{ symbol: "BTC" }] :
          [{ openTime, open: "1", high: "1", low: "1", close: "1", volume: "1" }];
        return Response.json({ status: 0, data });
      }
      return new Response(null, { status: 204 });
    };
  `;
  try {
    const result = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--import",
        "data:text/javascript," + encodeURIComponent(preload),
        "scripts/collect-market.mjs",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          NEXT_PUBLIC_SUPABASE_URL: "https://fixture.invalid",
          SUPABASE_SERVICE_ROLE_KEY: "fixture-private-key",
          MARKET_ALERT_WEBHOOK_URL: "",
          RUNTIME_ID: "fixture",
          SANDBOX_DB_PATH: join(directory, "sandbox.sqlite"),
        },
      },
    );
    assert.equal(result.status, 1);
    const events = result.stderr
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.deepEqual(
      events.map((entry) => entry.event),
      ["data_gap", "sandbox_stopped", "collection_partial_failure"],
    );
    assert.equal(events[0].symbol, "BTC");
    assert.equal(events[1].target, "SQLITE");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
