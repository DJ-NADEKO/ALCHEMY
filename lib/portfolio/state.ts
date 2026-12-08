import { Decimal } from "decimal.js";
import { movingAverage, type Entry, type valueBalances } from "./model.ts";
import type { Query } from "./provider.ts";
import type { Stored } from "./csv.ts";
export type State = {
  snapshots: {
    captured_at: string;
    valuation: ReturnType<typeof valueBalances>;
  }[];
  events: Stored[];
  allocations: { asset: string; core: string; lab: string }[];
  runs: {
    started_at: string;
    finished_at: string | null;
    status: string;
    request: Query;
    coverage: { range: string; excluded: number; next: Query | null } | null;
    error_code: string | null;
  }[];
  audit: {
    created_at: string;
    reason: string;
    before_value: Entry | null;
    after_value: Entry;
  }[];
};
export function summarize(state: State) {
  const snap = state.snapshots[0];
  const D = Decimal.clone({ precision: 100 });
  const balances = (snap?.valuation.details ?? []).map((b) => {
    const allocation = state.allocations.find((a) => a.asset === b.asset);
    const core = allocation?.core ?? "0",
      lab = allocation?.lab ?? "0";
    const unassigned = new D(b.total).minus(core).minus(lab).toFixed();
    const events = state.events.filter((x) => x.payload.asset === b.asset);
    // Keep both originals for audit. Use one API fill only for an exact, identified match.
    const apiRows = events.filter((e) => e.source === "api");
    let ambiguous = false;
    const accounting = events.filter(({ source, payload: c }) => {
      if (source === "api") return true;
      const matches = apiRows.filter(
        ({ payload: a }) =>
          a.kind === c.kind && (a.id === c.id || a.at === c.at),
      );
      if (!matches.length) return true;
      const a = matches.find(({ payload }) => payload.id === c.id)?.payload;
      const samePrice =
        a &&
        (a.price === null || c.price === null
          ? a.price === c.price
          : new D(a.price).eq(c.price));
      if (
        !a ||
        a.at !== c.at ||
        !samePrice ||
        !new D(a.quantity).eq(c.quantity) ||
        !new D(a.fee).eq(c.fee) ||
        (!new D(a.fee).isZero() && a.feeAsset !== c.feeAsset)
      )
        ambiguous = true;
      return false;
    });
    const through = new Date(snap.captured_at).toISOString();
    const verified = events.some(
      (x) =>
        x.source === "csv" &&
        x.payload.kind === "VERIFY" &&
        x.payload.at === through &&
        new D(x.payload.quantity).eq(b.total),
    );
    const book =
      !verified || b.asset === "JPY" || ambiguous
        ? null
        : movingAverage(
            accounting.map((x) => x.payload).filter((e) => e.kind !== "VERIFY"),
            b.total,
            b.value,
            new Date(snap.captured_at).toISOString(),
          );
    const total = snap.valuation.total;
    const share =
      total && new D(total).gt(0) && b.value !== null
        ? new D(b.value).div(total).mul(100).toFixed(2)
        : null;
    return { ...b, core, lab, unassigned, book, share };
  });
  const orphans = state.allocations.filter(
    (a) =>
      !balances.some((b) => b.asset === a.asset) &&
      new D(a.core).plus(a.lab).gt(0),
  );
  const anchor = snap ? Date.parse(snap.captured_at) - 86400000 : 0;
  // Compare only observed snapshots within five minutes of the 24h reference.
  const reference = state.snapshots
    .slice(1)
    .filter(
      (p) =>
        Math.abs(Date.parse(p.captured_at) - anchor) <= 300000 &&
        p.valuation.total !== null,
    )
    .sort(
      (a, b) =>
        Math.abs(Date.parse(a.captured_at) - anchor) -
        Math.abs(Date.parse(b.captured_at) - anchor),
    )[0];
  const comparison =
    reference && snap.valuation.total !== null
      ? {
          at: reference.captured_at,
          delta: new D(snap.valuation.total)
            .minus(reference.valuation.total!)
            .toFixed(),
        }
      : null;
  return { ...state, balances, orphans, comparison };
}
export type Summary = ReturnType<typeof summarize> & {
  connected: boolean;
  scopes: string[];
};
