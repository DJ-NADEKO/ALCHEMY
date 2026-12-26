import { DatabaseSync } from "node:sqlite";
import { Decimal } from "decimal.js";

const minute = 60_000;
const strategies = ["cash", "hold", "average"];

// Local research storage. Each completed market interval and all fills commit together.
export function openSandbox(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS sandbox_progress (
      symbol TEXT PRIMARY KEY, open_time INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sandbox_account (
      symbol TEXT NOT NULL, strategy TEXT NOT NULL, cash TEXT NOT NULL,
      quantity TEXT NOT NULL, PRIMARY KEY (symbol, strategy)
    );
    CREATE TABLE IF NOT EXISTS sandbox_fill (
      symbol TEXT NOT NULL, strategy TEXT NOT NULL, open_time INTEGER NOT NULL,
      side TEXT NOT NULL, price TEXT NOT NULL, quantity TEXT NOT NULL, fee TEXT NOT NULL,
      PRIMARY KEY (symbol, strategy, open_time)
    );
  `);

  if (
    !db
      .prepare("PRAGMA table_info(sandbox_fill)")
      .all()
      .some((column) => column.name === "mode")
  )
    db.exec(
      "ALTER TABLE sandbox_fill ADD COLUMN mode TEXT NOT NULL DEFAULT 'legacy'",
    );

  return {
    close: () => db.close(),
    checkpoint(symbol) {
      return (
        db
          .prepare("SELECT open_time FROM sandbox_progress WHERE symbol = ?")
          .get(symbol)?.open_time ?? null
      );
    },
    advance(
      symbol,
      candles,
      observedAt = Date.now(),
      workerStartedAt = observedAt,
      target,
      gap,
      guard,
    ) {
      const rows = [...candles].sort(
        (a, b) => Number(a.openTime) - Number(b.openTime),
      );
      guard?.();
      db.exec("BEGIN IMMEDIATE");
      try {
        const progress = db
          .prepare("SELECT open_time FROM sandbox_progress WHERE symbol = ?")
          .get(symbol);
        let last = progress?.open_time;
        let processed = 0;
        const restarts = [];
        // Start with the newest completed interval. Earlier intervals are warmup.
        for (
          let index = last === undefined ? Math.max(20, rows.length - 1) : 20;
          index < rows.length;
          index++
        ) {
          let time = Number(rows[index].openTime);
          if (last !== undefined && time <= last) continue;
          const boundary = rows[index].resumedAfter;
          const firstTrade = time;
          if (last !== undefined && time !== last + minute) {
            if (
              boundary !== last + minute ||
              rows[index].kind !== "trade" ||
              time <= boundary ||
              time - boundary > 131 * minute ||
              index + 20 >= rows.length
            )
              break;
            index += 20;
            time = Number(rows[index].openTime);
            if (
              time !== firstTrade + 20 * minute ||
              time + minute > observedAt ||
              (target !== undefined && time > target)
            )
              break;
          }
          const history = rows.slice(index - 20, index);
          if (
            history.some(
              (row, offset) =>
                Number(row.openTime) !== time - (20 - offset) * minute,
            )
          )
            break;
          const open = new Decimal(rows[index].open);
          if (
            !open.gt(0) ||
            history.some((row) => !new Decimal(row.close).gt(0))
          )
            break;
          if (time !== firstTrade)
            restarts.push({ from: boundary, firstTrade, firstEligible: time });
          const average = history
            .reduce((sum, row) => sum.plus(row.close), new Decimal(0))
            .div(20);
          if (rows[index].kind === "no_trade") {
            last = time;
            processed++;
            continue;
          }
          for (const strategy of strategies) {
            const account = db
              .prepare(
                "SELECT cash, quantity FROM sandbox_account WHERE symbol = ? AND strategy = ?",
              )
              .get(symbol, strategy);
            let cash = new Decimal(account?.cash ?? "100000");
            let quantity = new Decimal(account?.quantity ?? "0");
            const invested =
              strategy === "hold" ||
              (strategy === "average" &&
                new Decimal(history.at(-1).close).gt(average));
            const side =
              invested && cash.gt(0)
                ? "buy"
                : !invested && quantity.gt(0)
                  ? "sell"
                  : null;
            if (side) {
              const price = open.times(side === "buy" ? "1.001" : "0.999");
              const filled =
                side === "buy" ? cash.div(price.times("1.001")) : quantity;
              const fee = filled.times(price).times("0.001");
              cash =
                side === "buy"
                  ? new Decimal(0)
                  : filled.times(price).minus(fee);
              quantity = side === "buy" ? filled : new Decimal(0);
              const mode =
                !history.some((row) => (row.evidenceThrough ?? 0) > time) &&
                time >= workerStartedAt &&
                time === Math.floor(observedAt / minute) * minute - minute
                  ? "scheduled"
                  : "replay";
              db.prepare(
                "INSERT INTO sandbox_fill (symbol, strategy, open_time, side, price, quantity, fee, mode) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
              ).run(
                symbol,
                strategy,
                time,
                side,
                price.toString(),
                filled.toString(),
                fee.toString(),
                mode,
              );
            }
            db.prepare(
              "INSERT OR REPLACE INTO sandbox_account VALUES (?, ?, ?, ?)",
            ).run(symbol, strategy, cash.toString(), quantity.toString());
          }
          last = time;
          processed++;
        }
        if (processed)
          db.prepare(
            "INSERT OR REPLACE INTO sandbox_progress VALUES (?, ?)",
          ).run(symbol, last);
        guard?.();
        db.exec("COMMIT");
        const expected =
          target ?? (rows.length ? Number(rows.at(-1).openTime) : null);
        const blocked =
          expected !== null && (last === undefined || last < expected);
        return {
          processed,
          ...(restarts.length ? { restarts } : {}),
          last: last ?? null,
          blocked,
          reason: blocked ? (gap ?? "warmup_or_discontinuity") : null,
        };
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
}
