// Explicit diagnostic-only grant. Never extend the portfolio/worker scopes.
export function checkWindow(value: string | undefined, now = Date.now()) {
  const match = /^fills,orders,lookup:([0-9]{13})$/.exec(value ?? "");
  const left = Number(match?.[1]) - now;
  return left > 0 && left <= 1800000;
}
