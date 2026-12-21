/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import pkg from "./package.json";

// https://vitejs.dev/config/
export default defineConfig({
  server: {
    allowedHosts: ["rg-server"],
  },
  plugins: [react()],
  define: {
    "process.env.APP_VERSION": JSON.stringify(pkg.version),
  },
  worker: {
    format: "es",
  },
  test: {
    // Playwright specs live in e2e/ and run in a real browser
    include: ["src/**/*.test.{ts,tsx}"],
    setupFiles: ["src/testing/vitest.setup.ts"],
    unstubGlobals: true,
  },
});
