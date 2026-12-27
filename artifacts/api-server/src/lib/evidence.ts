/** Reads one day's signals from local git repositories and Claude Code transcripts. */
import { execFile } from "node:child_process";
import { createReadStream, type Dirent } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { promisify } from "node:util";
import { ticketIn, type Signal } from "./draft.ts";

const run = promisify(execFile);
const MAX_DEPTH = 3;

/** Repos and worktrees under `root`, without descending past a repo's own root. */
export async function findGitRepos(root: string, depth = 0): Promise<string[]> {
  if (depth > MAX_DEPTH) return [];
  const entries = await fs.readdir(root, { withFileTypes: true }).catch((): Dirent[] => []);
  // `.git` is a directory in a clone and a file in a worktree.
  if (entries.some(e => e.name === ".git")) return [root];
  const found = await Promise.all(
    entries
      .filter(e => e.isDirectory() && e.name !== "node_modules" && !e.name.startsWith("."))
      .map(e => findGitRepos(path.join(root, e.name), depth + 1)),
  );
  return found.flat();
}

const git = async (cwd: string, args: string[]): Promise<string[]> =>
  run("git", args, { cwd, maxBuffer: 20 * 1024 * 1024 })
    .then(r => r.stdout.split("\n").filter(Boolean))
    .catch(() => []);

/** `dayStart`/`dayEnd` are epoch ms; returned signals carry minutes past `dayStart`. */
export async function gitSignals(repos: string[], authorEmail: string, dayStart: number, dayEnd: number): Promise<Signal[]> {
  const seen = new Set<string>();
  const signals: Signal[] = [];
  const add = (key: string, seconds: number, signal: Omit<Signal, "at">) => {
    const ms = seconds * 1000;
    if (seen.has(key) || !(ms >= dayStart && ms < dayEnd)) return;
    seen.add(key);
    signals.push({ at: Math.floor((ms - dayStart) / 60000), ...signal });
  };

  await Promise.all(repos.map(async repo => {
    const [commits, reflog] = await Promise.all([
      git(repo, ["log", "--all", "--source", `--author=${authorEmail}`, `--since=@${Math.floor(dayStart / 1000)}`, "--format=%H%x09%at%x09%S%x09%s"]),
      git(repo, ["reflog", "--date=unix", "--format=%gd%x09%gs"]),
    ]);
    for (const line of commits) {
      const [hash, at, ref, ...rest] = line.split("\t");
      const subject = rest.join("\t");
      add(hash, Number(at), { source: "commit", summary: subject, ticket: ticketIn(subject) ?? ticketIn(ref) });
    }
    for (const line of reflog) {
      const [selector, action = ""] = line.split("\t");
      const at = Number(/\{(\d+)\}/.exec(selector)?.[1]);
      // Commits are already counted above; a checkout belongs to where it went.
      if (action.startsWith("commit")) continue;
      const target = action.startsWith("checkout:") ? action.split(" to ").pop()! : action;
      add(`${repo}\t${at}`, at, { source: "reflog", ticket: ticketIn(target) });
    }
  }));
  return signals;
}

/** The prompts the user typed (not tool output) in sessions under one of `roots`. */
export async function claudeSignals(
  roots: string[], dayStart: number, dayEnd: number,
  projectsDir = path.join(os.homedir(), ".claude", "projects"),
): Promise<Signal[]> {
  const inRoots = (cwd: string) => roots.some(r => cwd === r || cwd.startsWith(r + path.sep));
  const signals: Signal[] = [];
  const dirs = await fs.readdir(projectsDir).catch(() => []);
  for (const dir of dirs) {
    const files = await fs.readdir(path.join(projectsDir, dir)).catch(() => []);
    for (const name of files.filter(f => f.endsWith(".jsonl"))) {
      const file = path.join(projectsDir, dir, name);
      const stat = await fs.stat(file).catch(() => null);
      if (!stat || stat.mtimeMs < dayStart) continue;

      let title = "", custom = "";
      const mine: Signal[] = [];
      for await (const line of readline.createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
        let record: any;
        try { record = JSON.parse(line); } catch { continue; }
        if (record.type === "ai-title") title = record.aiTitle ?? title;
        if (record.type === "summary") title = record.summary ?? title;
        if (record.type === "custom-title") custom = record.customTitle ?? custom;
        if (record.type !== "user" || record.isSidechain || record.isMeta || !inRoots(record.cwd ?? "")) continue;
        const content = record.message?.content;
        const text: string = typeof content === "string"
          ? content
          : (content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join(" ");
        // A leading "<" marks text the harness injected, not something typed.
        if (!text || text.startsWith("<")) continue;
        const ms = Date.parse(record.timestamp);
        if (!(ms >= dayStart && ms < dayEnd)) continue;
        mine.push({
          at: Math.floor((ms - dayStart) / 60000),
          source: "claude",
          ticket: ticketIn(record.gitBranch ?? "") ?? ticketIn(text.slice(0, 400)),
        });
      }
      // The title only describes the session; a prompt's own text is never stored.
      signals.push(...mine.map(s => ({ ...s, summary: custom || title })));
    }
  }
  return signals;
}
