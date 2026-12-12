import { signer, workerPath } from "../lib/worker-signature.mjs";
export function workerApi(
  url,
  credentials,
  request = fetch,
  pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  const endpoint = new URL(url);
  if (
    endpoint.protocol !== "https:" ||
    endpoint.pathname !== workerPath ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  )
    throw Error("Invalid worker API configuration");

  const signBody = signer(credentials.id, credentials.pem);
  return async (symbol, candles) => {
    const body = JSON.stringify({ symbol, interval: "1min", candles });
    for (let retries = 0; ; retries++) {
      let response;
      let code = "NETWORK";
      try {
        response = await request(endpoint, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(12000),
          headers: {
            ...signBody(body),
            ...(credentials.bypass
              ? { "x-vercel-protection-bypass": credentials.bypass }
              : {}),
            "content-type": "application/json",
          },
          body,
        });
        code = "HTTP";
      } catch (error) {
        if (
          error instanceof Error &&
          ["TimeoutError", "AbortError"].includes(error.name)
        )
          code = "TIMEOUT";
      }
      if (response?.status === 200) {
        try {
          const result = await response.json();
          if (
            Number.isInteger(result?.saved) &&
            result.saved >= 0 &&
            result.saved <= candles.length
          )
            return null;
        } catch {
          // A proxy error page cannot acknowledge a batch.
        }
        return { code: "INVALID_RESPONSE", status: 200, retries };
      }
      if (response && [401, 409, 429].includes(response.status)) {
        try {
          const result = await response.json();
          const allowed = {
            401: ["UNAUTHORIZED", "INVALID_SIGNATURE", "SIGNATURE_EXPIRED"],
            409: ["REPLAY_REJECTED"],
            429: ["RATE_LIMITED"],
          };
          if (allowed[response.status].includes(result?.code))
            code = result.code;
        } catch {
          // A Vercel protection response can be HTML.
        }
      }
      if (retries >= 2 || (response && response.status < 500))
        return { code, status: response?.status, retries };
      await pause(300 * 2 ** retries);
    }
  };
}
