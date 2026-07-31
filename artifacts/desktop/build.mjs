import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build as esbuild, context } from "esbuild";
import esbuildPluginPino from "esbuild-plugin-pino";
import { rm } from "node:fs/promises";

// Plugins (e.g. 'esbuild-plugin-pino') may use `require` to resolve dependencies
globalThis.require = createRequire(import.meta.url);

const artifactDir = path.dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes("--watch");

const options = {
  entryPoints: [path.resolve(artifactDir, "src/main.ts")],
  platform: "node",
  bundle: true,
  format: "esm",
  outdir: path.resolve(artifactDir, "dist"),
  outExtension: { ".js": ".mjs" },
  logLevel: "info",
  // Only genuinely native/unbundleable modules stay external — everything
  // else in the API server's dependency chain (nodemailer, express, axios,
  // groq-sdk, ...) is pure JS and gets inlined into dist/main.mjs, since
  // desktop has no other node_modules to resolve them from at runtime once
  // packaged. "electron" is provided by the Electron runtime itself.
  external: [
    "*.node",
    "electron",
    "better-sqlite3",
    "sqlite3",
    "pg-native",
    "fsevents",
  ],
  sourcemap: "linked",
  plugins: [esbuildPluginPino({ transports: ["pino-pretty"] })],
  banner: {
    js: `import { createRequire as __bannerCrReq } from 'node:module';
import __bannerPath from 'node:path';
import __bannerUrl from 'node:url';

globalThis.require = __bannerCrReq(import.meta.url);
globalThis.__filename = __bannerUrl.fileURLToPath(import.meta.url);
globalThis.__dirname = __bannerPath.dirname(globalThis.__filename);
    `,
  },
};

async function buildAll() {
  await rm(options.outdir, { recursive: true, force: true });

  if (watch) {
    const ctx = await context(options);
    await ctx.watch();
    console.log("watching for changes...");
    return;
  }

  await esbuild(options);
}

buildAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
