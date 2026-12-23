// @lovable.dev/vite-tanstack-config already includes the following — do NOT add them manually
// or the app will break with duplicate plugins:
//   - tanstackStart, viteReact, tailwindcss, tsConfigPaths, nitro (build-only using cloudflare as a default target),
//     componentTagger (dev-only), VITE_* env injection, @ path alias, React/TanStack dedupe,
//     error logger plugins, and sandbox detection (port/host/strictPort).
// You can pass additional config via defineConfig({ vite: { ... }, etc... }) if needed.
import path from "node:path";
import { defineConfig } from "@lovable.dev/vite-tanstack-config";
import { loadEnv } from "vite";

// Server-side code (email sending, admin server functions) needs unprefixed
// env vars in process.env. These are NOT exposed to the client bundle.
const serverEnv = loadEnv(process.env["NODE_ENV"] || "development", process.cwd(), "");
Object.assign(process.env, serverEnv);

// Vercel builds for Node, where `blockly/core` resolves to core-node.js, which
// does `require('jsdom')` at import time. jsdom can't be bundled (its cssstyle
// dependency breaks the bundler), and Nitro's externals ignore CJS require()s,
// so keep Blockly itself (an ESM import) out of the server bundle and ship it
// plus jsdom as traced node_modules — the way the dev server loads them.
// Vercel-only: Lovable's Cloudflare build uses Blockly's browser build and never
// touches jsdom. (`traceDeps` is a Nitro v3 option the Lovable wrapper forwards
// but doesn't declare in its types.)
type NitroOverrides = Exclude<
  NonNullable<Parameters<typeof defineConfig>[0]>["nitro"],
  boolean | undefined
>;
const vercelNitro = process.env["VERCEL"]
  ? { nitro: { traceDeps: ["blockly", "jsdom"] } as unknown as NitroOverrides }
  : {};

export default defineConfig({
  ...vercelNitro,
  tanstackStart: {
    // Redirect TanStack Start's bundled server entry to src/server.ts (our SSR error wrapper).
    // nitro/vite builds from this
    server: { entry: "server" },
  },
  vite: {
    resolve: {
      alias: {
        "entities/lib/decode.js": path.resolve(
          import.meta.dirname,
          "node_modules/entities/lib/decode.js",
        ),
        "entities/lib/encode.js": path.resolve(
          import.meta.dirname,
          "node_modules/entities/lib/encode.js",
        ),
        entities: path.resolve(import.meta.dirname, "node_modules/entities"),
      },
    },
  },
});
