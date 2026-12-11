import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { labPolicy } from "../lib/portfolio/lab-policy.ts";

test("LAB予約、障害照合、部分約定と取消、別DBへの復元、権限制御", async () => {
  let db = new PGlite();
  const uid = randomUUID();
  const id = randomUUID();
  const order = { id, asset: "BTC", side: "buy", price: "100", quantity: "2" };
  async function rpc(
    fn: "lab_sim" | "portfolio_write",
    op: string,
    body: object,
    user = uid,
  ) {
    return (
      await db.query<{ result: unknown }>(
        `select public.${fn}($1,$2,$3) as result`,
        [user, op, JSON.stringify(body)],
      )
    ).rows[0].result;
  }
  const lab = (op: string, body: object = {}) => rpc("lab_sim", op, body);
  const write = (op: string, body: object) => rpc("portfolio_write", op, body);
  const state = async () =>
    (await lab("state")) as {
      stopped: boolean;
      orders: {
        id: string;
        status: string;
        filled: string;
        reserved: string;
      }[];
    };
  async function restart() {
    const before = await state();
    const archive = await db.dumpDataDir();
    await db.close();
    db = new PGlite({ loadDataDir: archive });
    await db.exec("set role service_role");
    assert.deepEqual(await state(), before);
  }
  try {
    await db.exec(
      "create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql as $$select null::uuid$$;",
    );
    for (const name of ["001_market", "002_portfolio", "003_lab_simulation"]) {
      await db.exec(
        await readFile(
          new URL(`../supabase/migrations/${name}.sql`, import.meta.url),
          "utf8",
        ),
      );
    }
    await db.query("insert into auth.users values ($1)", [uid]);
    await db.query("insert into alchemy_private.admin(user_id) values ($1)", [
      uid,
    ]);
    await db.exec("set role authenticated");
    await assert.rejects(lab("state"), /permission denied/);
    await assert.rejects(
      db.exec("select * from public.lab_sim_orders"),
      /permission denied/,
    );
    await assert.rejects(
      db.exec("delete from public.lab_sim_orders"),
      /permission denied/,
    );
    await db.exec("set role service_role");
    await assert.rejects(
      rpc("lab_sim", "state", {}, randomUUID()),
      /FORBIDDEN/,
    );
    await assert.rejects(lab("preview", order), /STALE_BALANCE/);

    async function snapshot(total = "250", available = total) {
      const token = await write("begin", { unit: "balances" });
      await assert.rejects(lab("preview", order), /BUSY/);
      const at = new Date().toISOString();
      await write("finish", {
        token,
        at,
        valuation: { details: [{ asset: "JPY", total, available }] },
        rows: [],
      });
      return at;
    }
    const first = await snapshot();
    await write("allocate", {
      asset: "JPY",
      snapshotAt: first,
      core: "49.8",
      lab: "200.2",
      previousCore: "0",
      previousLab: "0",
    });
    await snapshot("249");
    await assert.rejects(lab("preview", order), /LAB_ALLOCATION/);
    const snapshotAt = await snapshot();
    await assert.rejects(
      lab("preview", { ...order, quantity: "2.01" }),
      /LAB_FUNDS/,
    );
    const preview = (await lab("preview", order)) as { reserved: string };
    assert.equal(Number(preview.reserved), 200.2);
    const outcomes = await Promise.allSettled([
      lab("prepare", { ...order, snapshotAt }),
      lab("prepare", { ...order, id: randomUUID(), snapshotAt }),
    ]);
    assert.equal(outcomes[0].status, "fulfilled");
    assert.equal(outcomes[1].status, "rejected");
    if (outcomes[1].status === "rejected")
      assert.match(String(outcomes[1].reason), /LAB_OPEN_ORDER/);
    await lab("prepare", { ...order, snapshotAt });
    await restart();
    await lab("dispatch_lost", { id });
    assert.equal((await state()).orders[0].status, "unknown");
    assert.equal(Number((await state()).orders[0].reserved), 200.2);
    await restart();
    await lab("stop");
    const policy = {
      symbol: "BTC",
      budget: "250",
      orderLimit: "200",
      dailyAmount: "250",
      dailyCount: 2,
      dailyLoss: "10",
      onStop: "review",
    };
    assert.equal(
      labPolicy.safeParse({ ...policy, orderLimit: "251" }).success,
      false,
    );
    assert.equal(
      labPolicy.safeParse({ ...policy, dailyCount: 1.5 }).success,
      false,
    );
    await lab("policy", labPolicy.parse(policy));
    assert.equal((await state()).stopped, true);
    assert.deepEqual(
      ((await lab("state")) as { policy: unknown }).policy,
      policy,
    );
    await assert.rejects(lab("preview", order), /LAB_STOPPED|CONFLICT/);
    await assert.rejects(lab("dispatch", { id }), /CONFLICT/);
    await lab("reconcile", { id });
    const fill = { id, fillId: randomUUID(), quantity: "0.5" };
    await lab("fill", fill);
    await restart();
    await lab("cancel", { id });
    await lab("fill", { id, fillId: randomUUID(), quantity: "0.25" });
    await lab("confirm_cancel", { id });
    await lab("fill", fill);
    const closed = (await state()).orders[0];
    assert.equal(closed.status, "cancelled");
    assert.equal(Number(closed.filled), 0.75);
    assert.equal(Number(closed.reserved), 0);
    await lab("resume");
    await assert.rejects(
      lab("preview", { ...order, id: randomUUID() }),
      /LAB_FUNDS/,
    );
    const dropped = { ...order, id: randomUUID(), quantity: "1", snapshotAt };
    await lab("prepare", dropped);
    await lab("dispatch_dropped", dropped);
    await lab("reconcile", dropped);
    assert.equal(
      (await state()).orders.find((item) => item.id === dropped.id)?.status,
      "cancelled",
    );
  } finally {
    await db.close();
  }
});
