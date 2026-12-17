import { main } from "./ledger-tools.mjs";
try {
  await main(process.argv.slice(2));
  console.log("Ledger operation succeeded");
} catch {
  console.error("Ledger operation failed");
  process.exitCode = 1;
}
