import { Decimal } from "decimal.js";
import { z } from "zod";
import { quantity, signed } from "./model.ts";
const D = Decimal.clone({ precision: 160 });
const symbol = z.enum(["BTC", "ETH"]);
const pos = quantity.refine((s) => new D(s).gt(0));
export const spec = z.object({
  symbol,
  minOrderSize: pos,
  maxOrderSize: pos,
  sizeStep: pos,
  tickSize: pos,
  takerFee: signed,
  makerFee: signed,
});
