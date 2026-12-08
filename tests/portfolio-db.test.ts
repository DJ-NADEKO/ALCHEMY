import test from "node:test";
import assert from "node:assert/strict";
import { summarize, type State } from "../lib/portfolio/state.ts";
import { PGlite } from "@electric-sql/pglite";
import { readFile } from "node:fs/promises";
test("001からの増分適用、所有トークン・再開・割当競合・CSV訂正・RLS", async () => {
  const db = new PGlite(),
    uid = "11111111-1111-1111-1111-111111111111";
  const write = (op: string, body: unknown) =>
    db.query<{ r: string }>("select public.portfolio_write($1,$2,$3) r", [
      uid,
      op,
      JSON.stringify(body),
    ]);
  try {
    await db.exec(
      "create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select current_setting('test.uid',true)::uuid$$;grant usage on schema auth to authenticated;",
    );
    const migration = (name: string) =>
      readFile(
        new URL("../supabase/migrations/" + name + ".sql", import.meta.url),
        "utf8",
      );
    await db.exec(await migration("001_market"));
    const sql = await migration("002_portfolio");
    await assert.rejects(db.exec(sql.replace("commit;", "select 1/0;commit;")));
    await db.exec("rollback");
    assert.deepEqual(
      (
        await db.query(
          "select to_regclass('public.equity_snapshots')::text added,to_regclass('public.candles')::text existing",
        )
      ).rows,
      [{ added: null, existing: "candles" }],
    );
    await db.exec(sql);
    await db.exec(
      `insert into auth.users values ('${uid}');insert into alchemy_private.admin(user_id) values('${uid}');set role service_role`,
    );
    const token = (await write("begin", { unit: "balances" })).rows[0].r;
    await assert.rejects(write("begin", {}), /BUSY/);
    await db.exec(
      "update public.portfolio_sync_runs set expires_at=now()-interval '1 minute'",
    );
    const current = (await write("begin", { unit: "balances" })).rows[0].r;
    await assert.rejects(write("finish", { token }), /EXPIRED/);
    const snapshotAt = new Date().toISOString();
    await write("finish", {
      token: current,
      at: snapshotAt,
      valuation: { details: [{ asset: "BTC", total: "1" }] },
      rows: [],
      coverage: { next: null },
    });
    const a = {
      snapshotAt,
      asset: "BTC",
      core: "0.8",
      lab: "0.2",
      previousCore: "0",
      previousLab: "0",
    };
    const active = (await write("begin", { unit: "balances" })).rows[0].r;
    await assert.rejects(write("allocate", a), /BUSY/);
    await write("fail", { token: active, error: "SYNC_FAILED" });
    await assert.rejects(
      write("allocate", { ...a, snapshotAt: "2001-01-01" }),
      /CONFLICT/,
    );
    await db.exec(
      "update public.equity_snapshots set captured_at=now()-interval '6 minutes'",
    );
    await assert.rejects(write("allocate", a), /STALE_BALANCE/);
    await db.query("update public.equity_snapshots set captured_at=$1", [
      snapshotAt,
    ]);
    await write("allocate", a);
    await assert.rejects(write("allocate", a), /CONFLICT/);
    await assert.rejects(
      write("allocate", {
        ...a,
        core: "1",
        previousCore: "0.8",
        previousLab: "0.2",
      }),
      /OVERALLOCATED/,
    );
    const row = {
      kind: "BUY",
      asset: "BTC",
      id: "1",
      at: snapshotAt,
      price: "2",
    };
    await write("import", { rows: [row], originals: {}, reason: "source" });
    await write("import", {
      rows: [{ ...row, price: "3" }],
      originals: { "BUY:1": row },
      reason: "correction",
    });
    assert.equal(
      (await db.query("select * from public.portfolio_import_audit")).rows
        .length,
      2,
    );
    const failed = (await write("begin", { unit: "fills", page: 2 })).rows[0].r;
    await write("fail", { token: failed, error: "EXCHANGE" });
    await db.exec(`reset role;set role authenticated;set test.uid='${uid}'`);
    const state = (
      await db.query<{ s: { snapshots: unknown[]; runs: unknown[] } }>(
        "select public.portfolio_state() s",
      )
    ).rows[0].s;
    assert.equal(state.snapshots.length, 1);
    assert.equal(state.runs.length, 4);
    await assert.rejects(write("begin", {}));
    await db.exec("set test.uid='22222222-2222-2222-2222-222222222222'");
    assert.equal(
      (await db.query("select * from public.equity_snapshots")).rows.length,
      0,
    );
    await db.exec("reset role;set role service_role");
    for (const [asset, csvFirst] of [
      ["ETH", true],
      ["SOL", false],
    ] as const) {
      const common = {
        asset,
        quantity: "1",
        fee: "0",
        feeAsset: null,
        note: "fixture",
      };
      const trade = {
        ...common,
        id: "fill-" + asset,
        quantity: "2",
        at: "2024-01-02T00:00:00.000Z",
        kind: "BUY",
        price: "12",
      };
      const sale = {
        ...common,
        id: "sell-" + asset,
        kind: "SELL",
        at: "2024-01-03T00:00:00.000Z",
        price: "18",
      };
      const opening = {
        ...common,
        id: "opening-" + asset,
        at: "2024-01-01T00:00:00.000Z",
        quantity: "0",
        kind: "OPENING",
        price: "0",
      };
      const check = {
        ...common,
        id: "check-" + asset,
        at: snapshotAt,
        kind: "VERIFY",
        price: null,
      };
      const add = (rows: unknown[]) =>
        write("import", { rows, originals: {}, reason: "fixture" });
      await add([opening, check]);
      if (csvFirst) await add([trade, sale]);
      const t = (await write("begin", { unit: "fills" })).rows[0].r;
      await write("finish", { token: t, rows: [trade, sale, trade, sale] });
      if (!csvFirst) {
        await assert.rejects(add([trade]), /DUPLICATE/);
        await assert.rejects(add([sale]), /DUPLICATE/);
      }
      await db.exec(
        "reset role;set role authenticated;set test.uid='" + uid + "'",
      );
      const saved = (
        await db.query<{ s: State }>("select public.portfolio_state() s")
      ).rows[0].s;
      saved.snapshots = [
        {
          captured_at: snapshotAt,
          valuation: {
            known: "20",
            total: "20",
            details: [
              { asset, total: "1", available: "1", value: "20", rate: "20" },
            ],
          },
        },
      ];
      assert.deepEqual(summarize(saved).balances[0].book, {
        since: opening.at,
        cost: "12",
        realized: "6",
        unrealized: "8",
      });
      if (csvFirst) {
        const csv = saved.events.find(
          (x) => x.source === "csv" && x.payload.id === trade.id,
        )!;
        csv.payload.id = "unknown-id";
        assert.equal(summarize(saved).balances[0].book, null);
      }
      await db.exec("reset role;set role service_role");
    }
    // Simulate the lease expiring after the initial check but before the final update.
    const late = (await write("begin", { unit: "fills" })).rows[0].r;
    await db.exec(
      "reset role;create function expire_during_insert() returns trigger language plpgsql as $$begin update public.portfolio_sync_runs set expires_at=clock_timestamp() where status='running';return new;end$$;create trigger test_expiry after insert on public.portfolio_events for each row execute function expire_during_insert();set role service_role",
    );
    await assert.rejects(
      write("finish", { token: late, rows: [{ ...row, id: "expired-fill" }] }),
      /EXPIRED/,
    );
    assert.equal(
      (
        await db.query(
          "select * from public.portfolio_events where external_id='expired-fill'",
        )
      ).rows.length,
      0,
    );
    await db.exec("reset role;set role anon");
    await assert.rejects(db.query("select public.portfolio_state()"));
    await assert.rejects(db.query("select * from public.portfolio_events"));
  } finally {
    await db.close();
  }
});
