import { createServer } from "node:http";
const id = "11111111-1111-1111-1111-111111111111";
const user = {
  id,
  email: "admin@example.test",
  app_metadata: { provider: "email" },
  user_metadata: {},
  aud: "authenticated",
  created_at: new Date().toISOString(),
};
function fixtureToken(expiresIn) {
  const payload = Buffer.from(
    JSON.stringify({
      sub: id,
      exp: Math.floor(Date.now() / 1000) + expiresIn,
      role: "authenticated",
    }),
  ).toString("base64url");
  return "eyJhbGciOiJIUzI1NiJ9." + payload + ".test";
}
const token = fixtureToken(3600);
createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.url?.startsWith("/auth/v1/token") && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    const other = input.email === "other@example.test";
    if (
      input.password === "fixture-only" ||
      input.refresh_token === "test-refresh"
    )
      return res.end(
        JSON.stringify({
          access_token:
            input.email === "expired@example.test"
              ? fixtureToken(1)
              : other
                ? token + "other"
                : token,
          token_type: "bearer",
          expires_in: input.email === "expired@example.test" ? 1 : 3600,
          refresh_token: "test-refresh",
          user,
        }),
      );
  }
  if (
    req.headers.authorization === "Bearer " + token + "other" &&
    req.url === "/auth/v1/user"
  )
    return res.end(
      JSON.stringify({ ...user, id: "22222222-2222-2222-2222-222222222222" }),
    );
  if (req.headers.authorization === "Bearer " + token) {
    if (req.url?.startsWith("/auth/v1/logout")) {
      res.statusCode = 204;
      return res.end();
    }
    if (req.url === "/rest/v1/rpc/portfolio_state")
      return res.end(
        JSON.stringify({
          events: [],
          allocations: [],
          snapshots: [],
          runs: [],
          audit: [],
        }),
      );
    if (req.url === "/auth/v1/user") return res.end(JSON.stringify(user));
    if (req.url === "/rest/v1/rpc/is_alchemy_admin") return res.end("true");
  }
  if (
    req.url === "/rest/v1/rpc/runtime_control" &&
    req.headers.apikey === "runtime-fixture"
  ) {
    const now = Date.now();
    const assets = ["BTC", "ETH"].map((symbol) => ({
      symbol,
      last: now,
      coverage: 1,
      blocked: false,
    }));
    return res.end(
      JSON.stringify(
        ["running", "degraded", "stopped", "missing"].map((state, i) => ({
          id: "runtime-" + i,
          firstSeen: new Date(now - 600000),
          received: new Date(now - (i === 3 ? 300000 : 0)),
          observed: 240,
          sample: {
            state: i === 3 ? "running" : state,
            started: now - 600000,
            lastSuccess: now,
            interval: 60,
            assets,
            integrity: true,
            fills: 4,
            version: "0.2.0",
          },
        })),
      ),
    );
  }
  if (req.url === "/ready") return res.end("true");
  res.statusCode = 401;
  res.end('{"message":"Unauthorized"}');
}).listen(Number(process.env.PW_AUTH_PORT ?? 14388), "127.0.0.1");
