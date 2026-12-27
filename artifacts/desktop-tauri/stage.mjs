// Copies everything the packaged app needs into src-tauri/resources, so the
// installed .app never reads from this checkout. Run after `pnpm run build`.
import { createRequire } from "node:module";
import { cp, mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, "src-tauri", "resources");
const copy = (from, to, options) => cp(from, path.join(out, to), { recursive: true, dereference: true, ...options });
const packageDir = (name, from) => path.dirname(createRequire(from).resolve(`${name}/package.json`));

await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });

await copy(path.join(here, "dist"), "server", { filter: f => !f.endsWith(".map") });
await copy(path.join(here, "../devlog/dist/public"), "public");
await copy(path.join(here, "../../lib/db/migrations-sqlite"), "migrations");

// The one native module, plus what it loads at runtime.
const sqlite = packageDir("better-sqlite3", path.join(here, "package.json"));
const bindings = packageDir("bindings", path.join(sqlite, "package.json"));
const uri = packageDir("file-uri-to-path", path.join(bindings, "package.json"));
for (const part of ["package.json", "lib", "build/Release/better_sqlite3.node"]) {
  await copy(path.join(sqlite, part), `server/node_modules/better-sqlite3/${part}`);
}
await copy(bindings, "server/node_modules/bindings");
await copy(uri, "server/node_modules/file-uri-to-path");

// The Node that built the native module is the only one guaranteed to load it.
await copy(process.execPath, process.platform === "win32" ? "node.exe" : "node");
console.log(`Staged ${out} with Node ${process.version}`);
