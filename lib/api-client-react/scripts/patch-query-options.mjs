#!/usr/bin/env node
/**
 * Post-codegen patch for orval's react-query output.
 *
 * orval types each hook's `query` option as `UseQueryOptions<...>`, which under
 * @tanstack/react-query v5 requires `queryKey` — even though the generated
 * runtime code already supplies a default queryKey when the caller omits one
 * (`queryOptions?.queryKey ?? getXQueryKey()`). That mismatch made every call
 * site that passes `{ query: { enabled, staleTime, ... } }` without an explicit
 * queryKey fail to typecheck.
 *
 * This wraps only the *parameter* type (`query?: UseQueryOptions<...>`) in
 * `Partial<...>`, matching what the runtime already allows. Run automatically
 * via orval's `hooks.afterAllFilesWrite` — see ../../api-spec/orval.config.ts.
 *
 * Runs BEFORE orval's prettier pass, on raw (often single-line, unspaced)
 * generated output — so this scans bracket depth manually instead of relying
 * on a formatted, multi-line regex.
 */
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const target = path.resolve(dir, "..", "src", "generated", "api.ts");

const src = readFileSync(target, "utf8");
const NEEDLE = "query?:";

let result = "";
let cursor = 0;
let count = 0;

while (true) {
  const needleAt = src.indexOf(NEEDLE, cursor);
  if (needleAt === -1) {
    result += src.slice(cursor);
    break;
  }

  const afterNeedle = needleAt + NEEDLE.length;
  // Skip whitespace, then expect "UseQueryOptions<"
  const rest = src.slice(afterNeedle);
  const m = /^\s*UseQueryOptions</.exec(rest);
  if (!m) {
    result += src.slice(cursor, afterNeedle);
    cursor = afterNeedle;
    continue;
  }

  const genericOpen = afterNeedle + m[0].length; // index just after the opening "<"
  let depth = 1;
  let i = genericOpen;
  while (i < src.length && depth > 0) {
    if (src[i] === "<") depth++;
    else if (src[i] === ">") depth--;
    i++;
  }
  // i is now just past the matching closing ">"
  const before = src.slice(afterNeedle, afterNeedle + m[0].length - "UseQueryOptions<".length); // whitespace between "query?:" and "UseQueryOptions<"
  result += src.slice(cursor, needleAt);
  result += `query?:${before}Partial<UseQueryOptions<${src.slice(genericOpen, i)}>`;
  cursor = i;
  count++;
}

if (count === 0) {
  console.log("patch-query-options: found 0 occurrences of `query?: UseQueryOptions<` — nothing to patch (check the script still matches orval's output shape).");
} else {
  writeFileSync(target, result);
  console.log(`patch-query-options: wrapped ${count} query option type(s) in Partial<...>`);
}
