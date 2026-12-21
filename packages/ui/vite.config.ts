import { svelte } from "@sveltejs/vite-plugin-svelte";
import { type Plugin, defineConfig } from "vite";
import { resolveVersion } from "../../scripts/resolve-version.mjs";

const appVersion = resolveVersion().version;

const PRODUCTION_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' inkshine-asset: data: https: http:",
  "font-src 'self' data:",
  "connect-src 'self' inkshine-asset:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
].join("; ");

function productionCspPlugin(): Plugin {
  return {
    name: "inkshine-production-csp",
    apply: "build",
    transformIndexHtml(html) {
      const metaTag = `<meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />`;
      return html.replace(/(<meta\s+name="viewport"[^>]*\/>)/i, `$1\n    ${metaTag}`);
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [svelte(), productionCspPlugin()],
  define: {
    __INKSHINE_VERSION__: JSON.stringify(appVersion),
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
