import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";
import { defineConfig, type UserConfig } from "vite";
import tsconfigPaths from "vite-tsconfig-paths";

// Shopify CLI may provide HOST during local development. Preserve the existing
// Shopify URL behavior while running the app in the Workers Vite environment.
if (
  process.env.HOST &&
  (!process.env.SHOPIFY_APP_URL ||
    process.env.SHOPIFY_APP_URL === process.env.HOST)
) {
  process.env.SHOPIFY_APP_URL = process.env.HOST;
  delete process.env.HOST;
}

const host = new URL(process.env.SHOPIFY_APP_URL || "http://localhost").hostname;

let hmrConfig;
if (host === "localhost") {
  hmrConfig = {
    protocol: "ws",
    host: "localhost",
    port: 64999,
    clientPort: 64999,
  };
} else {
  hmrConfig = {
    protocol: "wss",
    host,
    port: Number.parseInt(process.env.FRONTEND_PORT || "", 10) || 8002,
    clientPort: 443,
  };
}

const isVercel = process.env.VERCEL === "1";

export default defineConfig({
  server: {
    allowedHosts: [host],
    cors: { preflightContinue: true },
    port: Number(process.env.PORT || 3000),
    hmr: hmrConfig,
    fs: { allow: ["app", "node_modules"] },
  },
  plugins: [
    // Vercel uses its React Router preset/runtime; Cloudflare's Worker plugin
    // must only run for Cloudflare deployments and local Shopify development.
    ...(!isVercel ? [cloudflare({ viteEnvironment: { name: "ssr" } })] : []),
    reactRouter(),
    tsconfigPaths(),
  ],
  // Prisma generates its runtime entry under node_modules/.prisma.
  // Bundle the client into the SSR build so Vite can resolve the generated client.
  ssr: {
    noExternal: ["@prisma/client"],
  },
  build: { assetsInlineLimit: 0 },
  optimizeDeps: { include: ["@shopify/app-bridge-react"] },
}) satisfies UserConfig;
