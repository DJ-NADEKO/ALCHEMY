import { PGlite } from "@electric-sql/pglite";
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
test("migration・upsert・RLSをPostgreSQLで検証", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key);
 create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;
 insert into auth.users values ('11111111-1111-1111-1111-111111111111');`);
    await db.exec(
      await readFile(
        new URL("../supabase/migrations/001_market.sql", import.meta.url),
        "utf8",
      ),
    );
    await db.exec(
      "insert into alchemy_private.admin(user_id) select id from auth.users;set role service_role",
    );
    for (const [time, close] of [
      ["2025-02-01", "1"],
      ["2025-02-02", "2"],
      ["2025-02-01", "1"],
    ]) {
      const row = {
        open_time: "2025-01-01",
        open: "1",
        high: "2",
        low: "1",
        volume: "1",
        close,
        fetched_at: time,
        is_closed: true,
      };
      await db.query("select public.save_candles('BTC','1day',$1,$2)", [
        time,
        JSON.stringify([row]),
      ]);
    }
    await db.exec(
      "reset role;set role authenticated;set test.uid='11111111-1111-1111-1111-111111111111'",
    );
    assert.deepEqual(
      (await db.query("select close::text from public.candles")).rows,
      [{ close: "2" }],
    );
    await assert.rejects(db.exec("delete from public.candles"));
    await db.exec("set test.uid='22222222-2222-2222-2222-222222222222'");
    assert.deepEqual((await db.query("select * from public.candles")).rows, []);
    await assert.rejects(
      db.exec("select public.save_candles('BTC','1day',now(),'[]')"),
    );
    await db.exec("reset role;set role anon");
    await assert.rejects(db.exec("select * from public.candles"));
  } finally {
    await db.close();
  }
});
