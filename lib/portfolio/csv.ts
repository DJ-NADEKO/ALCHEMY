import { parse } from "csv-parse/sync";
import { event, type Entry } from "./model.ts";
export const fields = [
  "id",
  "kind",
  "asset",
  "at",
  "quantity",
  "price",
  "fee",
  "feeAsset",
  "note",
] as const;
export type Stored = { source: "api" | "csv"; payload: Entry };
export function csvPreview(
  text: string,
  map: Record<string, string>,
  stored: Stored[],
) {
  const table: string[][] = parse(text, {
    bom: true,
    skip_empty_lines: true,
    trim: true,
    max_record_size: 4000,
  });
  const [header, ...lines] = table;
  if (
    !header ||
    !lines.length ||
    lines.length > 200 ||
    new Set(header).size !== header.length
  )
    throw Error("CSV");
  const seen = new Set<string>(),
    originals: Record<string, Entry> = {};
  const items = lines.map((line, i) => {
    const raw = Object.fromEntries(
      fields.map((k) => [
        k,
        line[header.indexOf(map[k] ?? k)] ||
          (["price", "feeAsset"].includes(k)
            ? null
            : k === "note"
              ? ""
              : undefined),
      ]),
    );
    const result = event.safeParse(raw);
    if (!result.success) return { line: i + 2, status: "invalid" as const };
    const e = result.data,
      key = e.kind + ":" + e.id;
    const prior = stored.find(
      (x) =>
        x.source === "csv" &&
        x.payload.kind === e.kind &&
        x.payload.id === e.id,
    )?.payload;
    const duplicate = stored.some(
      (x) =>
        x.payload !== prior &&
        x.payload.kind === e.kind &&
        (x.payload.id === e.id ||
          (x.payload.asset === e.asset && x.payload.at === e.at)),
    );
    const signature = [e.kind, e.asset, e.at].join("/");
    const status =
      duplicate || seen.has(key) || seen.has(signature)
        ? "hold"
        : prior
          ? fields.every((k) => prior[k] === e[k])
            ? "same"
            : "correct"
          : "new";
    seen.add(key);
    seen.add(signature);
    if (prior) originals[key] = prior;
    return {
      line: i + 2,
      status,
      entry: e,
      prior: status === "correct" ? prior : undefined,
    };
  });
  return { items, originals };
}
