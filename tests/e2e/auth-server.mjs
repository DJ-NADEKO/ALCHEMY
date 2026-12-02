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
const payload = Buffer.from(
  JSON.stringify({
    sub: id,
    exp: Math.floor(Date.now() / 1000) + 3600,
    role: "authenticated",
  }),
).toString("base64url");
const token = "eyJhbGciOiJIUzI1NiJ9." + payload + ".test";
createServer(async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  if (req.url?.startsWith("/auth/v1/token") && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    if (JSON.parse(body).password === "fixture-only")
      return res.end(
        JSON.stringify({
          access_token: token,
          token_type: "bearer",
          expires_in: 3600,
          refresh_token: "test-refresh",
          user,
        }),
      );
  }
  if (req.headers.authorization === "Bearer " + token) {
    if (req.url === "/auth/v1/user") return res.end(JSON.stringify(user));
    if (req.url === "/rest/v1/rpc/is_alchemy_admin") return res.end("true");
  }
  if (req.url === "/ready") return res.end("true");
  res.statusCode = 401;
  res.end('{"message":"Unauthorized"}');
}).listen(14388, "127.0.0.1");

