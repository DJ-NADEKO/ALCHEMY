import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
const server = createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const { port } = server.address();
server.close();
await once(server, "close");
const child = spawn(
  process.execPath,
  [
    "node_modules/next/dist/bin/next",
    "start",
    "-H",
    "127.0.0.1",
    "-p",
    String(port),
  ],
  {
    windowsHide: true,
    stdio: "ignore",
    env: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      NODE_ENV: "production",
      LAB_EXECUTOR_ENABLED: "0",
      NEXT_TELEMETRY_DISABLED: "1",
    },
  },
);
try {
  const origin = "http://127.0.0.1:" + port;
  for (let i = 0; i < 100; i++) {
    await wait(200);
    assert.equal(child.exitCode, null);
    if (await fetch(origin + "/api/lab-stop").catch(() => null)) break;
  }
  for (const [path, method, code] of [
    ["lab-stop", "GET", 401],
    ["lab-stop", "POST", 401],
    ["lab-stop", "PATCH", 405],
    ["lab-executor", "POST", 503],
  ]) {
    const res = await fetch(origin + "/api/" + path, {
      method,
      headers: { origin, "x-alchemy-stop": "1" },
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    console.log(path, method, res.status);
    assert.equal(res.status, code);
  }
} finally {
  child.kill();
}
