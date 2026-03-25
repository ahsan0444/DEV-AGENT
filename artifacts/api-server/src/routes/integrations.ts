import { Router } from "express";
import axios from "axios";

const router = Router();

// GET /api/integrations/jira/search?query=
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
    // Use Jira Cloud REST API v3 with POST /search for reliability
    const cleanBase = baseUrl.replace(/\/$/, "");
    const searchUrl = `${cleanBase}/rest/api/3/issue/picker?query=${encodeURIComponent(query)}&currentJQL=project+is+not+empty&showSubTasks=true`;

    const authHeader = Buffer.from(`${email}:${token}`).toString("base64");

    let tickets: { key: string; summary: string; status: string; issueType: string }[] = [];

    try {
      const pickerResp = await axios.get(searchUrl, {
        headers: {
          Accept: "application/json",
          Authorization: `Basic ${authHeader}`,
        },
      });

      const sections = pickerResp.data?.sections || [];
      for (const section of sections) {
        for (const issue of (section.issues || [])) {
          tickets.push({
            key: issue.key,
            summary: issue.summaryText || issue.summary || "",
            status: "",
            issueType: "",
          });
        }
      }
    } catch {
      // Fallback: JQL search
      const jql = `(summary ~ "${query}" OR key = "${query}") ORDER BY updated DESC`;
      const searchResp = await axios.post(
        `${cleanBase}/rest/api/3/search`,
        { jql, maxResults: 20, fields: ["summary", "status", "issuetype"] },
        {
          headers: {
            Accept: "application/json",
            "Content-Type": "application/json",
            Authorization: `Basic ${authHeader}`,
          },
        }
      );

      tickets = (searchResp.data.issues || []).map((issue: {
        key: string;
        fields: { summary: string; status: { name: string }; issuetype: { name: string } };
      }) => ({
        key: issue.key,
        summary: issue.fields.summary,
        status: issue.fields.status?.name || "",
        issueType: issue.fields.issuetype?.name || "",
      }));
    }

    res.json(tickets.slice(0, 20));
  } catch (err: unknown) {
    req.log.error(err);
    const msg = err instanceof Error ? err.message : "Jira search failed";
    res.status(500).json({ error: msg });
  }
});

// GET /api/integrations/bitbucket/commits?repo=&date=
router.get("/bitbucket/commits", async (req, res) => {
  const { repo, date } = req.query;
  const username = process.env.BITBUCKET_USERNAME;
  const appPassword = process.env.BITBUCKET_APP_PASSWORD;

  if (!username || !appPassword) {
    return res.status(503).json({ error: "Bitbucket not configured" });
  }

  try {
    let url: string;
    if (repo && typeof repo === "string") {
      url = `https://api.bitbucket.org/2.0/repositories/${username}/${repo}/commits?pagelen=30`;
    } else {
      url = `https://api.bitbucket.org/2.0/repositories/${username}?role=member&pagelen=10`;
      const reposResp = await axios.get(url, {
        auth: { username, password: appPassword },
        headers: { Accept: "application/json" },
      });

      const repos = (reposResp.data.values || []).map((r: { slug: string }) => r.slug);
      const allCommits: unknown[] = [];

      for (const repoSlug of repos.slice(0, 5)) {
        try {
          const commitsUrl = `https://api.bitbucket.org/2.0/repositories/${username}/${repoSlug}/commits?pagelen=10`;
          const cr = await axios.get(commitsUrl, {
            auth: { username, password: appPassword },
            headers: { Accept: "application/json" },
          });

          for (const c of (cr.data.values || [])) {
            const commitDate = c.date ? c.date.split("T")[0] : "";
            if (!date || commitDate === date) {
              allCommits.push({
                hash: c.hash?.slice(0, 8),
                message: c.message?.split("\n")[0]?.slice(0, 120),
                date: c.date,
                repo: repoSlug,
                author: c.author?.raw || username,
              });
            }
          }
        } catch {
          continue;
        }
      }

      return res.json(allCommits.slice(0, 30));
    }

    const r = await axios.get(url, {
      auth: { username, password: appPassword },
      headers: { Accept: "application/json" },
    });

    const commits = (r.data.values || [])
      .filter((c: { date?: string }) => !date || (c.date && c.date.startsWith(date as string)))
      .map((c: { hash?: string; message?: string; date?: string; author?: { raw?: string } }) => ({
        hash: c.hash?.slice(0, 8),
        message: c.message?.split("\n")[0]?.slice(0, 120),
        date: c.date,
        repo: repo as string,
        author: c.author?.raw || username,
      }));

    res.json(commits);
  } catch (err: unknown) {
    req.log.error(err);
    res.status(500).json({ error: "Bitbucket fetch failed" });
  }
});

// GET /api/integrations/basecamp/todo-lists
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
