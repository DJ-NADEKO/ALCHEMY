import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { performance } from "node:perf_hooks";

const [psql, port] = process.argv.slice(2);
if (!psql || !/^\d+$/.test(port ?? ""))
  throw Error(
    "Usage: node scripts/verify-worker-postgres.mjs <psql> <local-port>",
  );

async function query(sql, file) {
  const child = spawn(psql, [
    "-X",
    "-w",
    "-h",
    "127.0.0.1",
    "-p",
    port,
    "-U",
    "postgres",
    "-d",
    "postgres",
    "-At",
    "-v",
    "ON_ERROR_STOP=1",
    ...(file ? ["-f", file] : ["-c", sql]),
  ]);
  let stdout = "",
    stderr = "";
  child.stdout.on("data", (data) => {
    stdout += data;
  });
  child.stderr.on("data", (data) => {
    stderr += data;
  });
  const [code] = await once(child, "close");
  if (code !== 0) throw Error(stderr);
  return stdout.trim();
}

await query(
  "create role anon; create role authenticated; create role service_role bypassrls; create schema auth; create table auth.users(id uuid primary key); create function auth.uid() returns uuid language sql as $$select null::uuid$$;",
);
for (const name of ["001_market", "005_worker_market", "006_worker_signature"])
  await query(null, "supabase/migrations/" + name + ".sql");

const row = JSON.stringify([
  {
    open_time: "2025-01-01T00:00:00Z",
    open: "1",
    high: "2",
    low: "1",
    close: "2",
    volume: "0",
    fetched_at: "2025-01-01T00:01:00Z",
    is_closed: true,
  },
]);
const invoke = (nonce) =>
  query(
    "set role service_role; select public.worker_save_signed_candles('fixture','" +
      nonce +
      "',floor(extract(epoch from clock_timestamp()))::bigint,'BTC','" +
      row +
      "');",
  ).then((out) => Number(out.split(/\r?\n/).at(-1)));
const nonce = (index) => index.toString(16).padStart(32, "0");
assert.deepEqual(
  (await Promise.all([invoke(nonce(1)), invoke(nonce(1))])).sort(),
  [-2, 1],
);
assert.deepEqual(
  await Promise.all([invoke(nonce(2)), invoke(nonce(3))]),
  [0, 0],
);
assert.equal(await query("select count(*) from public.candles"), "1");
await query(
  "update alchemy_private.worker_market_quota set window_start=date_trunc('minute', clock_timestamp()) + interval '10 years', requests=58",
);
while (
  Number(await query("select extract(second from clock_timestamp())")) > 50
)
  await new Promise((resolve) => setTimeout(resolve, 500));
await query(
  "update alchemy_private.worker_market_quota set window_start=date_trunc('minute', clock_timestamp()), requests=58",
);
assert.deepEqual(
  (await Promise.all([4, 5, 6, 7, 8, 9].map((i) => invoke(nonce(i))))).sort(),
  [-1, -1, -1, -1, 0, 0],
);

const legacy = () =>
  query(
    "set role service_role; select save_candles('ETH','1min',clock_timestamp(),'" +
      row +
      "');",
  );
const base = performance.now();
await legacy();
const baselineMs = Math.round(performance.now() - base);
await query("truncate alchemy_private.worker_market_quota");
const holder = query(
  "set role service_role; begin; select worker_save_signed_candles('fixture','" +
    nonce(10) +
    "',floor(extract(epoch from clock_timestamp()))::bigint,'BTC','" +
    row +
    "'); select pg_sleep(2); commit;",
);
await Promise.race([
  holder,
  (async () => {
    for (let i = 0; i < 30; i++) {
      if (
        (await query(
          "select count(*) from pg_locks where relation='public.candles'::regclass and mode='ShareRowExclusiveLock' and granted",
        )) === "1"
      )
        return;
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    throw Error("Worker lock was not observed");
  })(),
]);
const blocked = performance.now();
await legacy();
const blockedMs = Math.round(performance.now() - blocked);
await holder;
assert.ok(blockedMs >= 300);
console.log(
  JSON.stringify({
    sameNonce: [-2, 1],
    differentNonces: [0, 0],
    quota: [-1, -1, -1, -1, 0, 0],
    baselineMs,
    blockedMs,
  }),
);
