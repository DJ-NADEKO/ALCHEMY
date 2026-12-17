import { defineConfig } from "@playwright/test";
const auth = process.env.PW_AUTH_PORT ?? "14388";
const app = process.env.PW_APP_PORT ?? "14389";
export default defineConfig({
  testDir: "tests/e2e",
  use: {
    baseURL: `http://127.0.0.1:${app}`,
    channel: process.env.PW_CHANNEL || undefined,
  },
  webServer: [
    {
      command: "node tests/e2e/auth-server.mjs",
      url: `http://127.0.0.1:${auth}/ready`,
    },
    {
      command:
        `node node_modules/next/dist/bin/next start -H 127.0.0.1 -p ${app}`,
      url: `http://127.0.0.1:${app}/login`,
      env: {
        NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${auth}`,
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture",
        SUPABASE_SERVICE_ROLE_KEY: "runtime-fixture",
        RUNTIME_MONITOR_KEY: "x".repeat(40),
        ADMIN_USER_ID: "11111111-1111-1111-1111-111111111111",
      },
    },
  ],
});

