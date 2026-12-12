import { generateKeyPairSync } from "node:crypto";
import { signer, verifyWorker, workerPath } from "../lib/worker-signature.mjs";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { PGlite } from "@electric-sql/pglite";
import { validateWorkerBatch } from "../lib/worker-market.ts";
import { workerApi } from "../scripts/worker-api.mjs";

const now = Date.parse("2026-12-12T00:01:00Z");
const bar = {
  openTime: String(now - 60000),
  open: "1",
  high: "2",
  low: "1",
  close: "2",
  volume: "0",
};
const batch = { symbol: "BTC", interval: "1min", candles: [bar] };
const pair = generateKeyPairSync("ed25519");
const credentials = {
  id: "test-worker",
  pem: pair.privateKey.export({ type: "pkcs8", format: "pem" }),
};
const registry = JSON.stringify({
  [credentials.id]: pair.publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64"),
});

test("worker credentials and batch are restricted", () => {
  const body = JSON.stringify(batch);
  const headers = new Headers(
    signer(credentials.id, credentials.pem)(body, now),
  );
  const check = (
    method = "POST",
    path = workerPath,
    bytes = body,
    keys = registry,
    time = now,
  ) => verifyWorker(headers, method, path, bytes, keys, time);
  const replacement = generateKeyPairSync("ed25519");
  const newId = "replacement";
  const publicValue = replacement.publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64");
  const newHeaders = new Headers(
    signer(
      newId,
      replacement.privateKey.export({ type: "pkcs8", format: "pem" }),
    )(body, now),
  );
  const overlap = JSON.stringify({
    ...JSON.parse(registry),
    [newId]: publicValue,
  });
  assert.equal(check("POST", workerPath, body, overlap).id, credentials.id);
  assert.equal(
    verifyWorker(newHeaders, "POST", workerPath, body, overlap, now).id,
    newId,
  );
  assert.equal(
    check("POST", workerPath, body, JSON.stringify({ [newId]: publicValue }))
      .error,
    "UNAUTHORIZED",
  );
  assert.equal(check().id, credentials.id);
  assert.equal(check("GET").error, "INVALID_SIGNATURE");
  assert.equal(check("POST", "/other").error, "INVALID_SIGNATURE");
  assert.equal(
    check("POST", workerPath, body + " ").error,
    "INVALID_SIGNATURE",
  );
  assert.equal(check("POST", workerPath, body, "{}").error, "UNAUTHORIZED");
  assert.equal(
    check("POST", workerPath, body, registry, now + 301000).error,
    "SIGNATURE_EXPIRED",
  );
  assert.equal(
    check("POST", workerPath, body, registry, now - 301000).error,
    "SIGNATURE_EXPIRED",
  );
  assert.equal(
    verifyWorker(
      new Headers({ authorization: "Bearer obsolete" }),
      "POST",
      workerPath,
      body,
      registry,
      now,
    ).error,
    "UNAUTHORIZED",
  );
  assert.ok(validateWorkerBatch(batch, now));
  for (const invalid of [
    { ...batch, symbol: "SOL" },
    { ...batch, interval: "5min" },
    { ...batch, candles: [bar, bar] },
    { ...batch, candles: Array(301).fill(bar) },
    { ...batch, candles: [{ ...bar, openTime: String(now) }] },
    { ...batch, candles: [{ ...bar, openTime: String(now - 60001) }] },
    { ...batch, candles: [{ ...bar, high: "1" }] },
    { ...batch, candles: [{ ...bar, volume: "-1" }] },
    { ...batch, candles: [{ ...bar, is_closed: false }] },
  ])
    assert.equal(validateWorkerBatch(invalid, now), null);
});

test("worker retries ambiguous server failures with the same body and stops at rate limits", async () => {
  const requests: RequestInit[] = [];
  const send = workerApi(
    "https://fixture.invalid/api/worker/market",
    credentials,
    async (_url, options) => {
      assert.ok(options);
      requests.push(options);
      return requests.length === 1
        ? new Response(null, { status: 503 })
        : Response.json({ saved: 0 });
    },
    async () => {},
  );
  assert.equal(await send("BTC", [bar]), null);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].body, requests[1].body);
  assert.equal(requests[0].redirect, "error");
  assert.notEqual(
    new Headers(requests[0].headers).get("x-worker-nonce"),
    new Headers(requests[1].headers).get("x-worker-nonce"),
  );
  const limited = workerApi(
    "https://fixture.invalid/api/worker/market",
    credentials,
    async () => new Response(null, { status: 429 }),
    async () => assert.fail("do not retry 429 immediately"),
  );
  assert.deepEqual(await limited("BTC", [bar]), {
    code: "HTTP",
    status: 429,
    retries: 0,
  });
});

test("worker RPC is service-only, ignores existing closed candles and enforces shared quota", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth; create table auth.users(id uuid primary key);
      create function auth.uid() returns uuid language sql as $$select null::uuid$$;`);
    const migration = (name: string) =>
      readFile(
        new URL("../supabase/migrations/" + name + ".sql", import.meta.url),
        "utf8",
      );
    await db.exec(await migration("001_market"));
    const workerSql = await migration("005_worker_market");
    await assert.rejects(
      db.exec(workerSql.replace("commit;", "select 1 / 0; commit;")),
    );
    await db.exec("rollback");
    assert.deepEqual(
      (
        await db.query(`
      select to_regclass('alchemy_private.worker_market_quota') as quota,
             to_regprocedure('public.worker_save_candles(text,jsonb)') as rpc
    `)
      ).rows,
      [{ quota: null, rpc: null }],
    );
    await db.exec(workerSql);
    const { openTime, ...prices } = bar;
    const data = {
      ...prices,
      open_time: new Date(Number(openTime)).toISOString(),
      fetched_at: new Date(now).toISOString(),
      is_closed: true,
    };
    const sql = "select worker_save_candles('BTC',$1) as saved";
    const acl = await db.query(`
      select name, has_function_privilege(name, 'public.worker_save_candles(text,jsonb)', 'EXECUTE') as allowed
      from (values ('anon'), ('authenticated'), ('service_role')) as roles(name)
      order by name
    `);
    assert.deepEqual(acl.rows, [
      { name: "anon", allowed: false },
      { name: "authenticated", allowed: false },
      { name: "service_role", allowed: true },
    ]);
    assert.deepEqual(
      (
        await db.query(`
      select exists (
        select 1 from pg_proc p, lateral aclexplode(p.proacl) a
        where p.oid = 'public.worker_save_candles(text,jsonb)'::regprocedure
        and a.grantee = 0 and a.privilege_type = 'EXECUTE'
      ) as allowed
    `)
      ).rows,
      [{ allowed: false }],
    );
    await db.exec("set role anon");
    await assert.rejects(db.query(sql, [JSON.stringify([data])]));
    await db.exec("reset role; set role authenticated");
    await assert.rejects(db.query(sql, [JSON.stringify([data])]));
    await db.exec("reset role; set role service_role");
    assert.deepEqual((await db.query(sql, [JSON.stringify([data])])).rows, [
      { saved: 1 },
    ]);
    assert.deepEqual(
      (await db.query(sql, [JSON.stringify([{ ...data, close: "1" }])])).rows,
      [{ saved: 0 }],
    );
    assert.deepEqual((await db.query("select close::text from candles")).rows, [
      { close: "2" },
    ]);
    const next = {
      ...data,
      open_time: new Date(now).toISOString(),
      fetched_at: new Date(now - 60_000).toISOString(),
    };
    await db.query("select public.save_candles('BTC','1min',now(),$1)", [
      JSON.stringify([{ ...next, is_closed: false }]),
    ]);
    assert.deepEqual(
      (
        await db.query(sql, [
          JSON.stringify([
            { ...next, fetched_at: new Date(now).toISOString() },
          ]),
        ])
      ).rows,
      [{ saved: 1 }],
    );
    assert.deepEqual(
      (await db.query("select distinct is_closed from candles")).rows,
      [{ is_closed: true }],
    );
    await db.exec(
      "reset role; update alchemy_private.worker_market_quota set requests=60, window_start=date_trunc('minute',clock_timestamp()); set role service_role",
    );
    assert.deepEqual((await db.query(sql, [JSON.stringify([data])])).rows, [
      { saved: -1 },
    ]);
    await db.exec("reset role; truncate alchemy_private.worker_market_quota");
    await db.exec(await migration("006_worker_signature"));
    await db.exec("set role service_role");
    await assert.rejects(db.query(sql, [JSON.stringify([data])]));
    await assert.rejects(
      db.query("select * from alchemy_private.worker_market_nonce"),
    );
    const signed =
      "select worker_save_signed_candles('test-worker',$1,floor(extract(epoch from clock_timestamp()))::bigint,'BTC',$2) as saved";
    const args = ["a".repeat(32), JSON.stringify([data])];
    const results = await Promise.all([
      db.query(signed, args),
      db.query(signed, args),
    ]);
    assert.deepEqual(
      results.map(({ rows }) => rows),
      [[{ saved: 0 }], [{ saved: -2 }]],
    );
    await db.exec(
      "reset role; drop index alchemy_private.worker_market_nonce_expires_at_idx; alter table alchemy_private.worker_market_nonce rename to worker_nonce_unavailable; set role service_role",
    );
    await assert.rejects(
      db.query(signed, ["b".repeat(32), JSON.stringify([data])]),
    );
  } finally {
    await db.close();
  }
});

test("API-mode collector runs with both Supabase variables empty", async () => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, writeFileSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const dir = mkdtempSync(join(tmpdir(), "alchemy-sign-"));
  const path = join(dir, "key.pem");
  try {
    writeFileSync(path, credentials.pem, { mode: 0o600 });
    const bootstrap = `
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      if (url.hostname === "api.coin.z.com") {
        const openTime = String(Math.floor(Date.now() / 60000) * 60000 - 60000);
        return Response.json({ status: 0, data: url.pathname.endsWith("/symbols")
          ? [{ symbol: "BTC" }, { symbol: "ETH" }]
          : [{ openTime, open: "1", high: "1", low: "1", close: "1", volume: "0" }] });
      }
      if (url.hostname !== "worker.fixture.invalid" || init?.method !== "POST" ||
          init.headers["x-worker-key-id"] !== "test-worker" || !init.headers["x-worker-signature"])
        throw Error("Unexpected outbound request");
      return Response.json({ saved: 1 });
    };
  `;
    const run = spawnSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--import",
        "data:text/javascript," + encodeURIComponent(bootstrap),
        "scripts/collect-market.mjs",
      ],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          NEXT_PUBLIC_SUPABASE_URL: "",
          SUPABASE_SERVICE_ROLE_KEY: "",
          SANDBOX_DB_PATH: "",
          MARKET_ALERT_WEBHOOK_URL: "",
          ALCHEMY_WORKER_API_URL:
            "https://worker.fixture.invalid/api/worker/market",
          WORKER_KEY_ID: credentials.id,
          WORKER_PRIVATE_KEY_PATH: path,
        },
      },
    );
    assert.equal(run.status, 0);
    assert.doesNotMatch(
      run.stdout + run.stderr,
      /PRIVATE KEY|x-worker-signature/,
    );
    const summary = run.stdout
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line))
      .find((entry) => entry.event === "collection_summary");
    assert.deepEqual(
      summary.report.map((row: { saved: number }) => row.saved),
      [1, 1],
    );
  } finally {
    rmSync(path, { force: true });
    rmSync(dir, { force: true, recursive: true });
  }
});

test("signed HTTP request reaches only the replay-protected RPC; storage failure is closed", async () => {
  const { POST } = await import("../app/api/worker/market/route.ts");
  const savedEnv = { ...process.env };
  const realFetch = globalThis.fetch;
  let calls = 0;
  try {
    process.env.WORKER_PUBLIC_KEYS = registry;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.invalid";
    process.env.SUPABASE_SERVICE_ROLE_KEY = "fixture-service";
    const body = JSON.stringify({
      ...batch,
      candles: [
        {
          ...bar,
          openTime: String(Math.floor(Date.now() / 60_000) * 60_000 - 60_000),
        },
      ],
    });
    const headers = signer(credentials.id, credentials.pem)(body);
    globalThis.fetch = async (input) => {
      assert.match(String(input), /\/rpc\/worker_save_signed_candles$/);
      calls++;
      return calls === 1
        ? Response.json(1)
        : calls === 2
          ? Response.json(-2)
          : Response.json({}, { status: 503 });
    };
    const send = (content = body) =>
      POST(
        new Request("https://fixture.invalid" + workerPath, {
          method: "POST",
          body: content,
          headers,
        }),
      );
    assert.equal((await send(body + " ")).status, 401);
    assert.equal(calls, 0);
    assert.equal((await send()).status, 200);
    assert.equal((await send()).status, 409);
    assert.equal((await send()).status, 503);
  } finally {
    globalThis.fetch = realFetch;
    process.env = savedEnv;
  }
});
