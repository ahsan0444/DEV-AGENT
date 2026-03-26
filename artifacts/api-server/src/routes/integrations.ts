import { Router } from "express";
import axios from "axios";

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

/** Returns full_name slugs of repos the user has member access to (up to `limit`). */
async function getMemberRepos(username: string, appPassword: string, limit = 10) {
  const resp = await axios.get(
    `https://api.bitbucket.org/2.0/repositories?role=member&pagelen=${limit}`,
    {
      auth: { username, password: appPassword },
      headers: { Accept: "application/json" },
    }
  );
  return (resp.data.values || []).map((r: { full_name: string }) => r.full_name) as string[];
}

// ─── GET /api/integrations/jira/search?query= ─────────────────────────────────
router.get("/jira/search", async (req, res) => {
  const { query } = req.query;
  if (!query || typeof query !== "string") {
    return res.status(400).json({ error: "query param required" });
  }

  const baseUrl = process.env.JIRA_BASE_URL;
  const email = process.env.JIRA_USER_EMAIL;
  const token = process.env.JIRA_API_TOKEN;

  if (!baseUrl || !email || !token) {
    return res.status(503).json({ error: "Jira not configured" });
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
  const baseUrl = process.env.JIRA_BASE_URL;
  const email = process.env.JIRA_USER_EMAIL;
  const token = process.env.JIRA_API_TOKEN;

  if (!baseUrl || !email || !token) {
    return res.status(503).json({ error: "Jira not configured" });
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
        fields: ["summary", "status", "issuetype", "priority", "updated"],
      },
      {
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          Authorization: `Basic ${authHeader}`,
        },
      }
    );

    const tickets = (resp.data.issues || []).map((issue: {
      key: string;
      fields: {
        summary: string;
        status: { name: string; statusCategory: { name: string } };
        issuetype: { name: string };
        priority?: { name: string };
        updated: string;
      };
    }) => ({
      key: issue.key,
      summary: issue.fields.summary,
      // Actual status (e.g. "In Review", "In Progress", "To Do", "In QA")
      status: issue.fields.status.name,
      // statusCategory groups statuses into 3 buckets: "To Do", "In Progress", "Done"
      statusCategory: issue.fields.status.statusCategory?.name || "To Do",
      issueType: issue.fields.issuetype?.name || "",
      priority: issue.fields.priority?.name || "",
      updated: issue.fields.updated,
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
// - OPEN PRs: all of them
// - MERGED PRs: updated in the last 30 days
// - DECLINED PRs: updated in the last 30 days
//
// Strategy: resolve the user's account_id via GET /2.0/user, then use the global
// GET /2.0/pullrequests/{account_id} endpoint (3 requests total — much faster than
// querying each repo individually).
router.get("/bitbucket/my-prs", async (req, res) => {
  const username = process.env.BITBUCKET_USERNAME;
  const appPassword = process.env.BITBUCKET_APP_PASSWORD;

  if (!username || !appPassword) {
    return res.status(503).json({ error: "Bitbucket not configured" });
  }

  try {
    const auth = { username, password: appPassword };
    const thirtyDaysAgo = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)
      .toISOString()
      .split("T")[0];

    // Step 1: Resolve account_id so the global PR endpoint works reliably
    const user = await getBitbucketUser(username, appPassword);
    const accountId = user.accountId;

    const allPRs: unknown[] = [];

    // Step 2: Fetch each state from the global /pullrequests/{account_id} endpoint
    // (this is 3 requests total, not per-repo)
    for (const state of ["OPEN", "MERGED", "DECLINED"]) {
      try {
        const url = `https://api.bitbucket.org/2.0/pullrequests/${encodeURIComponent(accountId)}?state=${state}&pagelen=30&sort=-updated_on`;
        const resp = await axios.get(url, {
          auth,
          headers: { Accept: "application/json" },
        });

        for (const pr of (resp.data.values || [])) {
          // For closed PRs, skip anything older than 30 days
          if (state !== "OPEN") {
            const updatedDate = pr.updated_on?.split("T")[0] || "";
            if (updatedDate < thirtyDaysAgo) continue;
          }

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
      } catch {
        continue;
      }
    }

    res.json(allPRs);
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
  const username = process.env.BITBUCKET_USERNAME;
  const appPassword = process.env.BITBUCKET_APP_PASSWORD;

  if (!username || !appPassword) {
    return res.status(503).json({ error: "Bitbucket not configured" });
  }

  try {
    const auth = { username, password: appPassword };

    // Resolve user and repos in parallel
    const [user, repoList] = await Promise.all([
      getBitbucketUser(username, appPassword),
      repo && typeof repo === "string"
        ? Promise.resolve([repo])
        : getMemberRepos(username, appPassword, 8),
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

// ─── GET /api/integrations/basecamp/todo-lists ────────────────────────────────
router.get("/basecamp/todo-lists", async (_req, res) => {
  const defaultLists = [
    { id: "32108375", name: "S193 Sprint Bugs" },
    { id: "32108374", name: "S193 Sprint Tasks" },
    { id: "32100581", name: "S192 Sprint Bugs" },
    { id: "32098764", name: "S192 Sprint Tasks" },
    { id: "32092724", name: "S191 Sprint Bugs" },
    { id: "32092723", name: "S191 Sprint Tasks" },
    { id: "32084551", name: "S190 Sprint Tasks" },
    { id: "32084085", name: "S190 Sprint Bugs" },
    { id: "32077390", name: "S189 Sprint Tasks" },
    { id: "32077389", name: "S189 Sprint Bugs" },
    { id: "31853918", name: "Team Training" },
  ];
  res.json(defaultLists);
});

export default router;
