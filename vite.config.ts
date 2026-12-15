import { defineConfig } from "vite";
import { resolve } from "path";
import { execFileSync } from "node:child_process";
import { resolveBuildInfo } from "./src/build-info";

/** The last commit's day (YYYY-MM-DD), for builds that are not releases. */
function lastCommitDay(): string | null {
  try {
    return execFileSync("git", ["log", "-1", "--format=%cs"], { cwd: __dirname, stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return null;
  }
}

// Settings › About: the release date (see src/build-info.ts).
const BUILD_INFO = resolveBuildInfo(process.env, new Date(), lastCommitDay);

export default defineConfig({
  define: {
    __PDF_RIDER_BUILD__: JSON.stringify(BUILD_INFO),
  },
  test: {
    // scripts/store: the Microsoft Store submission (Node, plain JS, run by CI)
    include: ["src/__tests__/**/*.test.ts", "scripts/**/__tests__/*.test.js"],
    environment: "node",
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "esnext",
    rollupOptions: {
      input: resolve(__dirname, "index.html"),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  clearScreen: false,
});
