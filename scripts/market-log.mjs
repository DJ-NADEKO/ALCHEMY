import { GmoPublicError } from "../lib/gmo.ts";

const errors = {
  UNAUTHORIZED: ["authentication", "Worker authentication was rejected."],
  INVALID_SIGNATURE: ["authentication", "Worker signature was invalid."],
  SIGNATURE_EXPIRED: [
    "authentication",
    "Worker timestamp was outside the accepted window.",
  ],
  REPLAY_REJECTED: [
    "authentication",
    "The signed request nonce was already used.",
  ],
  RATE_LIMITED: ["rate_limit", "The shared worker request quota was exceeded."],
  CONFIG: [
    "configuration",
    "Required worker configuration is invalid or missing.",
  ],
  TIMEOUT: ["timeout", "The request exceeded its time limit."],
  NETWORK: ["network", "The network request failed."],
  HTTP: ["http", "The remote service returned an unsuccessful HTTP status."],
  INVALID_RESPONSE: ["protocol", "The market response failed validation."],
  DATABASE: ["storage", "The database operation failed."],
  INVALID_HISTORY: [
    "coverage",
    "The requested history is outside the configured range.",
  ],
  GAP: ["coverage", "One or more expected candles are missing."],
  BLOCKED: [
    "checkpoint",
    "The SANDBOX checkpoint could not advance through all received candles.",
  ],
  FAILED: [
    "collection",
    "No configured symbol completed collection with saved data.",
  ],
  PARTIAL: [
    "collection",
    "Some configured symbols failed or returned no data.",
  ],
  UNEXPECTED: ["internal", "The operation failed unexpectedly."],
};

export function writeEvent(
  event,
  {
    phase,
    target,
    symbol,
    started,
    level = "error",
    code,
    status,
    retries = 0,
  } = {},
) {
  const safeCode = Object.hasOwn(errors, code) ? code : null;
  const [classification, summary] = errors[safeCode] ?? [null, null];
  const row = {
    timestamp: new Date().toISOString(),
    level,
    event,
    phase,
    target,
    httpStatus:
      Number.isInteger(status) && status >= 100 && status <= 599
        ? status
        : null,
    errorCode: safeCode,
    classification,
    symbol: ["BTC", "ETH", "SOL", "XRP"].includes(symbol) ? symbol : null,
    retries,
    durationMs:
      started === undefined ? null : Math.round(performance.now() - started),
    summary,
  };
  (level === "info" ? console.log : console.error)(JSON.stringify(row));
}

export function failureDetails(error, fallback) {
  if (error instanceof GmoPublicError)
    return {
      code: error.code,
      status: error.httpStatus,
      retries: error.retries,
    };
  if (
    error instanceof Error &&
    ["TimeoutError", "AbortError"].includes(error.name)
  )
    return { code: "TIMEOUT" };
  return { code: fallback };
}
