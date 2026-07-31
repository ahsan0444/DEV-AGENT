import { Router } from "express";
import axios from "axios";
import { getCredential } from "../lib/credentials.js";

const router = Router();

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Returns the authenticated Bitbucket user's account_id and username. */
async function getBitbucketUser(username: string, appPassword: string) {
  const resp = await axios.get("https://api.bitbucket.org/2.0/user", {
    auth: { username, password: appPassword },
    headers: { Accept: "application/json" },
  });
  return {
    accountId: resp.data.account_id as string,
    displayName: resp.data.display_name as string,
    uuid: resp.data.uuid as string,
  };
}

/**
 * Returns full_name slugs of repos in the configured workspace, most-recently-updated first.
 *
 * Bitbucket permanently removed every "discover repos/workspaces for me" endpoint
 * as of April 2026 (CHANGE-2770 — confirmed live: GET /2.0/repositories?role=member,
 * GET /2.0/workspaces, and GET /2.0/user/permissions/workspaces all now return
 * 410 Gone with that exact change reference). There is no cross-workspace discovery
 * API left at all — Bitbucket now requires the workspace slug to be known upfront,
 * so it's a required field on the Bitbucket credential (bitbucket.workspace) rather
 * than something this app can auto-detect.
 */
async function getMemberRepos(username: string, appPassword: string, workspace: string, limit = 10) {
  const auth = { username, password: appPassword };
  const headers = { Accept: "application/json" };

  const resp = await axios.get(
    `https://api.bitbucket.org/2.0/repositories/${workspace}?pagelen=${limit}&sort=-updated_on`,
    { auth, headers }
  );
  return ((resp.data.values || []) as Array<{ full_name: string }>).map(r => r.full_name).slice(0, limit);
}

// ─── GET /api/integrations/jira/search?query= ─────────────────────────────────
router.get("/jira/search", async (req, res) => {
  const { query } = req.query;
  if (!query || typeof query !== "string") {
    return res.status(400).json({ error: "query param required" });
  }

  const [baseUrl, email, token] = await Promise.all([
    getCredential("jira.baseUrl", "JIRA_BASE_URL"),
    getCredential("jira.userEmail", "JIRA_USER_EMAIL"),
    getCredential("jira.apiToken", "JIRA_API_TOKEN"),
  ]);

  if (!baseUrl || !email || !token) {
    return res.status(503).json({ error: "Jira not configured — add credentials in Settings → Services" });
  }

  try {
    const cleanBase = baseUrl.replace(/\/$/, "");
    const authHeader = Buffer.from(`${email}:${token}`).toString("base64");

    type Ticket = { key: string; summary: string; status: string; issueType: string };
    const ticketMap = new Map<string, Ticket>();

    // Primary: issue picker (fast, typo-tolerant)
    try {
      const pickerResp = await axios.get(
        `${cleanBase}/rest/api/3/issue/picker?query=${encodeURIComponent(query)}&currentJQL=project+is+not+empty&showSubTasks=true`,
        {
          headers: { Accept: "application/json", Authorization: `Basic ${authHeader}` },
        }
      );

      const sections = pickerResp.data?.sections || [];
      for (const section of sections) {
        for (const issue of (section.issues || [])) {
          // Deduplicate — issue picker returns the same ticket in multiple sections
          if (!ticketMap.has(issue.key)) {
            ticketMap.set(issue.key, {
              key: issue.key,
              summary: issue.summaryText || issue.summary || "",
              status: "",
              issueType: "",
            });
          }
        }
      }
    } catch {
      // Fallback: JQL search
      const jql = `(summary ~ "${query}" OR key = "${query}") ORDER BY updated DESC`;
      const searchResp = await axios.post(
        `${cleanBase}/rest/api/3/search/jql`,
        { jql, maxResults: 20, fields: ["summary", "status", "issuetype"] },
        {
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: `Basic ${authHeader}`,
          },
        }
      );

      for (const issue of (searchResp.data.issues || [])) {
        if (!ticketMap.has(issue.key)) {
          ticketMap.set(issue.key, {
            key: issue.key,
            summary: issue.fields.summary,
            status: issue.fields.status?.name || "",
            issueType: issue.fields.issuetype?.name || "",
          });
        }
      }
    }

    res.json(Array.from(ticketMap.values()).slice(0, 20));
  } catch (err: unknown) {
    req.log.error(err);
    const msg = err instanceof Error ? err.message : "Jira search failed";
    res.status(500).json({ error: msg });
  }
});

// ─── GET /api/integrations/jira/my-tickets ────────────────────────────────────
// Returns Jira tickets assigned to the current user that are NOT in the Done
// status category — so only "To Do" and "In Progress" (which includes "In Review").
// Tickets are returned as a flat array; the frontend groups them by actual status name.
router.get("/jira/my-tickets", async (req, res) => {
  const [baseUrl, email, token] = await Promise.all([
    getCredential("jira.baseUrl", "JIRA_BASE_URL"),
    getCredential("jira.userEmail", "JIRA_USER_EMAIL"),
    getCredential("jira.apiToken", "JIRA_API_TOKEN"),
  ]);

  if (!baseUrl || !email || !token) {
    return res.status(503).json({ error: "Jira not configured — add credentials in Settings → Services" });
  }

  try {
    const cleanBase = baseUrl.replace(/\/$/, "");
    const authHeader = Buffer.from(`${email}:${token}`).toString("base64");

    // Exclude Done category — show only active/pending work
    const jql = 'assignee = currentUser() AND statusCategory != "Done" ORDER BY updated DESC';
    const url = `${cleanBase}/rest/api/3/search/jql`;

    const resp = await axios.post(
      url,
      {
        jql,
        maxResults: 60,
        fields: ["summary", "status", "issuetype", "priority", "updated", "story_points", "customfield_10016", "customfield_10020", "parent"],
      },
      {
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Basic ${authHeader}`,
        },
      }
    );

    const tickets = (resp.data.issues || []).map((issue: any) => ({
      key: issue.key,
      summary: issue.fields.summary,
      status: issue.fields.status.name,
      statusCategory: issue.fields.status.statusCategory?.name || "To Do",
      issueType: issue.fields.issuetype?.name || "",
      priority: issue.fields.priority?.name || "",
      updated: issue.fields.updated,
      storyPoints: issue.fields.story_points ?? issue.fields.customfield_10016 ?? null,
      sprint: issue.fields.customfield_10020?.[0]?.name ?? null,
      parentKey: issue.fields.parent?.key ?? null,
      parentSummary: issue.fields.parent?.fields?.summary ?? null,
    }));

    res.json(tickets);
  } catch (err: unknown) {
    req.log.error(err);
    const msg = err instanceof Error ? err.message : "Failed to fetch Jira tickets";
    res.status(500).json({ error: msg });
  }
});

// ─── GET /api/integrations/bitbucket/my-prs ───────────────────────────────────
// Returns pull requests authored by the authenticated user.
// - OPEN PRs: all of them across member repos
// - MERGED/DECLINED PRs: updated in the last 30 days
//
// Strategy: the global /2.0/pullrequests/{user} endpoint was deprecated by
// Bitbucket. Instead we fetch the user's member repos, then query each repo for
// PRs authored by this account_id — all requests run in parallel.
router.get("/bitbucket/my-prs", async (req, res) => {
  const [username, appPassword, workspace] = await Promise.all([
    getCredential("bitbucket.username", "BITBUCKET_USERNAME"),
    getCredential("bitbucket.appPassword", "BITBUCKET_APP_PASSWORD"),
    getCredential("bitbucket.workspace", "BITBUCKET_WORKSPACE"),
  ]);

  if (!username || !appPassword) {
    return res.status(503).json({ error: "Bitbucket not configured — add credentials in Settings → Services" });
  }
  if (!workspace) {
    return res.status(503).json({ error: "Bitbucket workspace not set — add it in Settings → Services (Bitbucket removed repo auto-discovery)" });
  }

  try {
    const auth = { username, password: appPassword };
    const thirtyDaysAgoIso = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();

    // Step 1: Resolve account_id and member repos in parallel
    const [user, repos] = await Promise.all([
      getBitbucketUser(username, appPassword),
      getMemberRepos(username, appPassword, workspace, 15),
    ]);
    const accountId = user.accountId;
    const repoList = repos.slice(0, 15);

    const allPRs: unknown[] = [];
    const fetchErrors: string[] = [];

    // Step 2: For each repo, fire 3 parallel requests (OPEN / MERGED / DECLINED).
    // All N×3 requests run concurrently via Promise.allSettled.
    const tasks = repoList.flatMap((fullName) => {
      const authorQ = `author.account_id="${accountId}"`;
      const recentQ  = `${authorQ} AND updated_on > "${thirtyDaysAgoIso}"`;

      const makeUrl = (state: string, q: string) =>
        `https://api.bitbucket.org/2.0/repositories/${fullName}/pullrequests` +
        `?state=${state}&q=${encodeURIComponent(q)}&pagelen=20&sort=-updated_on`;

      return [
        axios.get(makeUrl("OPEN",     authorQ), { auth, headers: { Accept: "application/json" } })
             .then(r => r.data.values || []).catch(() => []),
        axios.get(makeUrl("MERGED",   recentQ), { auth, headers: { Accept: "application/json" } })
             .then(r => r.data.values || []).catch(() => []),
        axios.get(makeUrl("DECLINED", recentQ), { auth, headers: { Accept: "application/json" } })
             .then(r => r.data.values || []).catch(() => []),
      ];
    });

    const results = await Promise.allSettled(tasks);

    for (const result of results) {
      if (result.status === "rejected") {
        fetchErrors.push(result.reason?.message || "Repo fetch failed");
        continue;
      }
      for (const pr of result.value) {
        allPRs.push({
          id: pr.id,
          title: pr.title,
          state: pr.state,
          repo: pr.destination?.repository?.full_name?.split("/")[1]
            || pr.destination?.repository?.name
            || "unknown",
          sourceBranch: pr.source?.branch?.name || "",
          destBranch: pr.destination?.branch?.name || "",
          createdOn: pr.created_on,
          updatedOn: pr.updated_on,
          link: pr.links?.html?.href || "",
        });
      }
    }

    // Deduplicate by PR id (same PR can appear across repos if repos share history)
    const seen = new Set<number>();
    const uniquePRs = allPRs.filter((pr: any) => {
      if (seen.has(pr.id)) return false;
      seen.add(pr.id);
      return true;
    });

    res.json({ prs: uniquePRs, fetchErrors });
  } catch (err: unknown) {
    req.log.error(err);
    res.status(500).json({ error: "Failed to fetch Bitbucket PRs" });
  }
});

// ─── GET /api/integrations/bitbucket/commits?date= ────────────────────────────
// Returns commits authored by the authenticated user on the given date.
// Filters by author.user.account_id so commits from other team members are excluded.
// Repo commit fetches run in parallel to keep total latency low.
router.get("/bitbucket/commits", async (req, res) => {
  const { repo, date } = req.query;
  const [username, appPassword, workspace] = await Promise.all([
    getCredential("bitbucket.username", "BITBUCKET_USERNAME"),
    getCredential("bitbucket.appPassword", "BITBUCKET_APP_PASSWORD"),
    getCredential("bitbucket.workspace", "BITBUCKET_WORKSPACE"),
  ]);

  if (!username || !appPassword) {
    return res.status(503).json({ error: "Bitbucket not configured — add credentials in Settings → Services" });
  }
  if (!workspace && !(repo && typeof repo === "string")) {
    return res.status(503).json({ error: "Bitbucket workspace not set — add it in Settings → Services (Bitbucket removed repo auto-discovery)" });
  }

  try {
    const auth = { username, password: appPassword };

    // Resolve user and repos in parallel
    const [user, repoList] = await Promise.all([
      getBitbucketUser(username, appPassword),
      repo && typeof repo === "string"
        ? Promise.resolve([repo])
        : getMemberRepos(username, appPassword, workspace as string, 8),
    ]);
    const accountId = user.accountId;

    // Fetch commits from all repos in parallel
    const results = await Promise.allSettled(
      repoList.slice(0, 8).map(async (fullName) => {
        const cr = await axios.get(
          `https://api.bitbucket.org/2.0/repositories/${fullName}/commits?pagelen=30`,
          { auth, headers: { Accept: "application/json" } }
        );

        const matched: unknown[] = [];
        for (const c of (cr.data.values || [])) {
          const commitDate = c.date ? c.date.split("T")[0] : "";
          if (date && commitDate !== date) continue;

          // Only include this user's commits
          const authorAccountId = c.author?.user?.account_id || "";
          const authorUsername = c.author?.user?.username || "";
          const isMyCommit =
            authorAccountId === accountId ||
            authorUsername.toLowerCase() === username.toLowerCase();

          if (!isMyCommit) continue;

          matched.push({
            hash: c.hash?.slice(0, 8),
            message: c.message?.split("\n")[0]?.slice(0, 120),
            date: c.date,
            repo: fullName.split("/")[1] || fullName,
            author: c.author?.raw || username,
          });
        }
        return matched;
      })
    );

    const allCommits = results
      .filter((r): r is PromiseFulfilledResult<unknown[]> => r.status === "fulfilled")
      .flatMap((r) => r.value);

    res.json(allCommits.slice(0, 30));
  } catch (err: unknown) {
    req.log.error(err);
    res.status(500).json({ error: "Bitbucket fetch failed" });
  }
});

// ─── GET /api/integrations/jira/issue/:key/transitions ───────────────────────
// Returns available status transitions for a Jira issue.
router.get("/jira/issue/:key/transitions", async (req, res) => {
  const { key } = req.params;
  const [baseUrl, email, token] = await Promise.all([
    getCredential("jira.baseUrl", "JIRA_BASE_URL"),
    getCredential("jira.userEmail", "JIRA_USER_EMAIL"),
    getCredential("jira.apiToken", "JIRA_API_TOKEN"),
  ]);
  if (!baseUrl || !email || !token) {
    return res.status(503).json({ error: "Jira not configured" });
  }
  try {
    const cleanBase = baseUrl.replace(/\/$/, "");
    const authHeader = Buffer.from(`${email}:${token}`).toString("base64");
    const r = await axios.get(
      `${cleanBase}/rest/api/3/issue/${key}/transitions`,
      { headers: { Authorization: `Basic ${authHeader}`, Accept: "application/json" } }
    );
    const transitions = (r.data.transitions || []).map((t: any) => ({
      id: t.id,
      name: t.name,
      toStatus: t.to?.name || "",
      toCategory: t.to?.statusCategory?.name || "",
    }));
    res.json({ transitions });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to fetch transitions" });
  }
});

// ─── POST /api/integrations/jira/issue/:key/transition ────────────────────────
// Transitions a Jira issue to a new status.
router.post("/jira/issue/:key/transition", async (req, res) => {
  const { key } = req.params;
  const { transitionId } = req.body;
  if (!transitionId) return res.status(400).json({ error: "transitionId required" });

  const [baseUrl, email, token] = await Promise.all([
    getCredential("jira.baseUrl", "JIRA_BASE_URL"),
    getCredential("jira.userEmail", "JIRA_USER_EMAIL"),
    getCredential("jira.apiToken", "JIRA_API_TOKEN"),
  ]);
  if (!baseUrl || !email || !token) {
    return res.status(503).json({ error: "Jira not configured" });
  }
  try {
    const cleanBase = baseUrl.replace(/\/$/, "");
    const authHeader = Buffer.from(`${email}:${token}`).toString("base64");
    await axios.post(
      `${cleanBase}/rest/api/3/issue/${key}/transitions`,
      { transition: { id: transitionId } },
      { headers: { Authorization: `Basic ${authHeader}`, Accept: "application/json", "Content-Type": "application/json" } }
    );
    res.json({ success: true });
  } catch (err: any) {
    res.status(500).json({ error: err?.response?.data?.errorMessages?.[0] || err?.message || "Transition failed" });
  }
});

// ─── GET /api/integrations/basecamp/todo-lists ────────────────────────────────
// Previously a hardcoded array that went stale every sprint. Basecamp Classic has
// no single "all todo lists" endpoint, so this fetches active projects, then each
// project's todo lists, in parallel. Cached briefly — a solo user's Settings page
// doesn't need this hit Basecamp on every render, and it's an N+1 fan-out.
let basecampListsCache: { lists: Array<{ id: string; name: string }>; expiresAt: number } | null = null;
const BASECAMP_LISTS_CACHE_TTL_MS = 5 * 60 * 1000;

router.get("/basecamp/todo-lists", async (_req, res) => {
  if (basecampListsCache && basecampListsCache.expiresAt > Date.now()) {
    return res.json(basecampListsCache.lists);
  }

  const token = await getCredential("basecamp.apiToken", "BASECAMP_API_TOKEN");
  const userId = await getCredential("basecamp.userId", "BASECAMP_USER_ID");
  if (!token || !userId) {
    return res.status(503).json({ error: "Basecamp not configured — add credentials in Settings → Services" });
  }

  try {
    const auth = { username: token, password: "X" };
    const projectsResp = await axios.get("https://jintech.basecamphq.com/projects.xml", { auth, responseType: "text" });
    const projectBlocks = [...String(projectsResp.data).matchAll(/<project>([\s\S]*?)<\/project>/g)];
    const projectIds = projectBlocks
      .map(b => b[1].match(/<id[^>]*>(\d+)<\/id>/)?.[1])
      .filter((id): id is string => !!id);

    const perProject = await Promise.allSettled(
      projectIds.map(pid =>
        axios.get(`https://jintech.basecamphq.com/projects/${pid}/todo_lists.xml`, { auth, responseType: "text" })
      )
    );

    const lists: Array<{ id: string; name: string }> = [];
    for (const result of perProject) {
      if (result.status !== "fulfilled") continue;
      const listBlocks = [...String(result.value.data).matchAll(/<todo-list>([\s\S]*?)<\/todo-list>/g)];
      for (const block of listBlocks) {
        const id = block[1].match(/<id[^>]*>(\d+)<\/id>/)?.[1];
        const name = block[1].match(/<name>([\s\S]*?)<\/name>/)?.[1];
        if (id && name) lists.push({ id, name });
      }
    }

    // Newest sprint lists first (Basecamp Classic list IDs are sequential/monotonic).
    lists.sort((a, b) => parseInt(b.id) - parseInt(a.id));
    basecampListsCache = { lists, expiresAt: Date.now() + BASECAMP_LISTS_CACHE_TTL_MS };
    res.json(lists);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || "Failed to fetch Basecamp todo lists" });
  }
});

export default router;
