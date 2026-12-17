import {once} from "node:events";
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

import { snapshot, restore, inspectLedger } from "../scripts/ledger-tools.mjs";
import { openSandbox } from "../scripts/sandbox-ledger.mjs";
import { status, type Health } from "../lib/runtime.ts";

test("lease race, replay, expiry, stale renewal and release", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      "create role anon;create role authenticated;create role service_role bypassrls;create schema alchemy_private;create table alchemy_private.worker_market_nonce(key_id text,nonce text,expires_at timestamptz,primary key(key_id,nonce));",
    );
    await db.exec(readFileSync("tests/fixtures/phase2-runtime.sql", "utf8"));
    const session = crypto.randomUUID();
    const sql =
      "select public.runtime_control($1,$2,$3,$4,$5,$6,floor(extract(epoch from clock_timestamp()))::bigint) as result";
    const call = async (
      op: string,
      id: string,
      token: number | null = null,
      nonce = crypto.randomUUID(),
    ) =>
      (
        await db.query<{ result: { token: number; error: number } }>(sql, [
          op,
          id,
          session,
          token,
          JSON.stringify({ started: 1, sent: 2, interval: 60 }),
          nonce,
        ])
      ).rows[0].result;
    await db.exec("set role authenticated");
    await assert.rejects(call("read", "a"));
    await db.exec("reset role;set role service_role");
    const nonce = crypto.randomUUID();
    const [a, b] = await Promise.all([
      call("acquire", "a", null, nonce),
      call("acquire", "b"),
    ]);
    assert.equal(a.token, 1);
    assert.equal(b.error, 423);
    assert.equal((await call("acquire", "a", null, nonce)).error, 409);
    await call("heartbeat", "a");
    assert.equal(Array.isArray(await call("read", "a")), true);
    await db.exec(
      "reset role;update alchemy_private.runtime_lease set deadline=now()-interval '1 second';set role service_role",
    );
    assert.equal((await call("acquire", "b")).token, 2);
    assert.equal((await call("renew", "a", 1)).error, 423);
    assert.equal((await call("release", "a", 1)).error, 423);
    await call("release", "b", 2);
    assert.equal((await call("acquire", "a")).token, 3);
  } finally {
    await db.close();
  }
});
test("interruption at commit roll back SQLite; consistent restore and rollback", async () => {
  const dir = mkdtempSync(join(tmpdir(), "alchemy-runtime-"));
  const path = join(dir, "test.sqlite");
  const db = openSandbox(path);
  try {
    const bars = Array.from({ length: 21 }, (_, i) => ({
      openTime: String(1700000000000 + i * 60000),
      open: "100",
      close: "100",
    }));
    let checks = 0;
    assert.throws(() =>
      db.advance("BTC", bars, Date.now(), 0, undefined, undefined, () => {
        if (++checks === 2) throw Error("stale");
      }),
    );
    assert.equal(db.checkpoint("BTC"), null);
    db.advance("BTC", bars);
    const copy = await snapshot(path, dir);
    const dst = join(dir, "target.sqlite");
    await restore(copy, dst);
    assert.deepEqual(inspectLedger(path), inspectLedger(dst));
    await assert.rejects(restore(copy, dst));
    appendFileSync(copy, "corrupt");
    await assert.rejects(restore(copy, join(dir, "bad.sqlite")));
    assert.equal(db.checkpoint("BTC"), Number(bars[20].openTime));
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("heartbeat absence is unknown, explicit termination is offline", () => {
  const now = Date.now();
  const row: Health = {
    id: "test",
    firstSeen: new Date(now).toISOString(),
    received: new Date(now).toISOString(),
    observed: 0,
    sample: {
      session: crypto.randomUUID(),
      started: now,
      sent: now,
      state: "running",
      interval: 60,
      lastSuccess: now,
      integrity: true,
      fills: 0,
      version: "1.0.0",
      commit: null,
      backup: null,
      assets: ["BTC", "ETH"].map((symbol) => ({
        symbol: symbol as "BTC" | "ETH",
        coverage: 1,
        last: now,
        blocked: false,
      })),
    },
  };
  assert.equal(status(row, now), "ONLINE");
  assert.equal(status(row, now + 125000), "DEGRADED");
  assert.equal(status(row, now + 190000), "UNKNOWN");
  row.sample.state = "stopped";
  assert.equal(status(row, now), "OFFLINE");
});

test("runtime heartbeat uses a distinct signed path and rejects failed transport", async () => {
  const { runtimeClient } = await import("../scripts/runtime.mjs");
  const { generateKeyPairSync } = await import("node:crypto");
  const { writeFileSync } = await import("node:fs");
  const { verifyWorker } = await import("../lib/worker-signature.mjs");
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const folder = mkdtempSync(join(tmpdir(), "alchemy-pulse-"));
  const file = join(folder, "test.pem");
  try {
    writeFileSync(file, privateKey.export({ type: "pkcs8", format: "pem" }), {
      mode: 0o600,
    });
    const env: NodeJS.ProcessEnv = {
      NODE_ENV: "test",
      RUNTIME_ID: "test",
      WORKER_KEY_ID: "test",
      WORKER_PRIVATE_KEY_PATH: file,
      SANDBOX_DB_PATH: join(folder, "db"),
      ALCHEMY_WORKER_API_URL: "https://fixture.invalid/api/worker/market",
    };
    const registry = JSON.stringify({
      test: publicKey
        .export({ type: "spki", format: "der" })
        .toString("base64"),
    });
    const client = runtimeClient(env, async (_, init) => {
      const headers = new Headers(init?.headers);
      assert.equal(
        verifyWorker(
          headers,
          "POST",
          "/api/worker/runtime",
          init?.body,
          registry,
        ).id,
        "test",
      );
      assert.equal(
        verifyWorker(
          headers,
          "POST",
          "/api/worker/market",
          init?.body,
          registry,
        ).error,
        "INVALID_SIGNATURE",
      );
      return Response.json({ ok: true });
    });
    assert.ok(client);
    assert.ok(
      (await client("heartbeat", crypto.randomUUID(), undefined, {})).ok,
    );
    const broken = runtimeClient(env, async () => {
      throw Error("offline");
    });
    assert.ok(broken);
    await assert.rejects(
      broken("heartbeat", crypto.randomUUID(), undefined, {}),
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test("14 generations, forward restore, new fill and reverse migration", async () => {
  const dir = mkdtempSync(join(tmpdir(), "runtime-move-"));
  const source = join(dir, "source.sqlite"),
    dest = join(dir, "dest.sqlite"),
    back = join(dir, "back.sqlite");
  const rows = Array.from({ length: 22 }, (_, i) => ({
    openTime: String(1700000000000 + i * 60000),
    open: "100",
    close: i === 19 ? "110" : "100",
  }));
  try {
    const db = openSandbox(source);
    try {
      db.advance("BTC", rows.slice(0, 21));
    } finally {
      db.close();
    }
    const { readdirSync } = await import("node:fs");
    for (let i = 0; i < 14; i++) await snapshot(source, dir);
    const copy = await snapshot(source, dir);
    assert.equal(
      readdirSync(dir).filter((f) => f.endsWith(".sqlite.json")).length,
      14,
    );
    await restore(copy, dest);
    assert.deepEqual(inspectLedger(dest), inspectLedger(source));
    const next = openSandbox(dest);
    try {
      assert.equal(next.advance("BTC", rows).processed, 1);
    } finally {
      next.close();
    }
    assert.equal(
      Reflect.get(inspectLedger(dest), "sandbox_fill").count,
      Reflect.get(inspectLedger(source), "sandbox_fill").count + 1,
    );
    const newer = await snapshot(dest, dir, 2);
    assert.equal(
      readdirSync(dir).filter((f) => f.endsWith(".sqlite.json")).length,
      2,
    );
    await restore(newer, back);
    assert.deepEqual(inspectLedger(back), inspectLedger(dest));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("single runtime rejects second process, recovers after kill, rejects empty ID", async () => {
  const { spawn, spawnSync } = await import("node:child_process");

  const dir = mkdtempSync(join(tmpdir(), "alchemy-lock-"));
  try {
    for (const role of ["scheduler", "writer"]) {
      const code =
        'import {localLock} from "./scripts/local-lock.mjs"; const lock=localLock("' +
        role +
        '"); console.log("locked");';
      const env: NodeJS.ProcessEnv = { NODE_ENV:"test",
        RUNTIME_ID: "home-test",
        SANDBOX_DB_PATH: join(dir, "test.sqlite"),
      };
      const args = ["--input-type=module", "-e"];
      const child = spawn(
        process.execPath,
        [...args, code + "setInterval(()=>{},1000)"],
        { env },
      );
      try {
        await once(child.stdout, "data");
        const attempt = () =>
          spawnSync(process.execPath, [...args, code], {
            env,
            encoding: "utf8",
          });
        assert.match(attempt().stderr, /Local runtime lock unavailable/);
        const done = once(child, "exit");
        child.kill("SIGKILL");
        await done;
        assert.equal(attempt().status, 0);
        env.RUNTIME_ID = "";
        assert.match(attempt().stderr, /Invalid runtime identity/);
      } finally {
        if (child.exitCode === null && !child.signalCode) child.kill();
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("single runtime heartbeat to DB and read-only monitoring, no lease operations", async () => {
  const db = new PGlite();
  try {
    await db.exec(
      "create role anon;create role authenticated;create role service_role bypassrls;create schema alchemy_private;create table alchemy_private.worker_market_nonce(key_id text,nonce text,expires_at timestamptz,primary key(key_id,nonce));",
    );
    await db.exec(readFileSync("supabase/migrations/007_runtime.sql", "utf8"));
    const session = crypto.randomUUID();
    const call = async (op: string, nonce = crypto.randomUUID()) =>
      (
        await db.query<{ result: unknown }>(
          "select public.runtime_control($1,'home-test',$2,$3,$4,floor(extract(epoch from clock_timestamp()))::bigint) as result",
          [
            op,
            session,
            JSON.stringify({
              started: 1,
              sent: 2,
              interval: 60,
              state: "running",
            }),
            nonce,
          ],
        )
      ).rows[0].result;
    await db.exec("set role authenticated");
    await assert.rejects(call("read"));
    await db.exec("reset role;set role service_role");
    await assert.rejects(call("acquire"));
    const nonce = crypto.randomUUID();
    assert.deepEqual(await call("heartbeat", nonce), { ok: true });
    assert.deepEqual(await call("heartbeat", nonce), { error: 409 });
    const rows = (await call("read")) as Health[];
    assert.equal(rows[0].id, "home-test");
    assert.equal(rows[0].sample.state, "running");
  } finally {
    await db.close();
  }
});
