import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const interval = Number(process.env.MARKET_COLLECTION_INTERVAL_MS ?? 300000);
if (!Number.isSafeInteger(interval) || interval < 60000 || interval > 86400000)
  throw Error("Collection interval must be between one minute and one day.");

while (true) {
  const result = await new Promise((resolve) => {
    const child = spawn(process.execPath, ["--experimental-strip-types", "scripts/collect-market.mjs"], { stdio: "inherit" });
    child.once("error", () => resolve(null));
    child.once("close", resolve);
  });
  if (result !== 0) console.error("Market collection failed. Retrying at the next interval.");
  await delay(interval);
}
