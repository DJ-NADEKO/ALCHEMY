import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "tests/e2e",
  use: {
    baseURL: "http://127.0.0.1:14389",
    channel: process.env.PW_CHANNEL || undefined,
  },
  webServer: [
    {
      command: "node tests/e2e/auth-server.mjs",
      url: "http://127.0.0.1:14388/ready",
    },
    {
      command:
        "node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 14389",
      url: "http://127.0.0.1:14389/login",
      env: {
        NEXT_PUBLIC_SUPABASE_URL: "http://127.0.0.1:14388",
        NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture",
        ADMIN_USER_ID: "11111111-1111-1111-1111-111111111111",
      },
    },
  ],
});

