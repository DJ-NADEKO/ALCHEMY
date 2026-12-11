import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { openSandbox } from "../scripts/sandbox-ledger.mjs";

test("sandbox restores progress, refuses gaps, and commits isolated fills once", () => {
  const directory = mkdtempSync(join(tmpdir(), "alchemy-sandbox-"));
  const path = join(directory, "sandbox.db");
  const rows = Array.from({ length: 23 }, (_, i) => ({
    openTime: String(1780000020000 + i * 60000),
    open: "100",
    close: i === 19 ? "200" : "100",
  }));
  try {
    const first = openSandbox(path);
    try {
      assert.equal(first.advance("BTC", rows.slice(0, 21), Number(rows[21].openTime), Number(rows[0].openTime)).processed, 1);
    } finally {
      first.close();
    }
    const restored = openSandbox(path);
    try {
      assert.equal(restored.advance("BTC", rows.filter((_, i) => i !== 21)).blocked, true);
      assert.equal(restored.advance("BTC", rows).processed, 2);
      assert.equal(restored.advance("BTC", rows).processed, 0);
    } finally {
      restored.close();
    }
    const db = new DatabaseSync(path);
    try {
      assert.deepEqual(
        db.prepare("SELECT strategy || ':' || side AS fill FROM sandbox_fill ORDER BY open_time, strategy").all().map((row) => row.fill),
        ["average:buy", "hold:buy", "average:sell"],
      );
      assert.deepEqual(db.prepare("SELECT DISTINCT mode FROM sandbox_fill ORDER BY mode").all().map((row) => row.mode), ["replay", "scheduled"]);
      assert.equal(db.prepare("SELECT cash FROM sandbox_account WHERE strategy = 'cash'").get()?.cash, "100000");
    } finally {
      db.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
