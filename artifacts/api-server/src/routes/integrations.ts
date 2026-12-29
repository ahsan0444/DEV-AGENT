import { Router } from "express";
import { storyPointsField } from "../lib/jira";
import { SPRINT_FIELDS, itemsMatching, sprintItem, sprintName } from "../lib/sprint";
import { unescapeXml } from "../lib/dispatch";
import axios from "axios";
import { getCredential } from "../lib/credentials.js";

const router = Router();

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

  // General work needs nothing from Jira, so it is offered even when Jira fails.
  const items = itemsMatching(query).map(i => ({ key: i.ticket, summary: i.name, status: "", issueType: "" }));
  if (!baseUrl || !email || !token) {
    if (items.length) return res.json(items);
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

    // Jira's ticket under a sprint item's key is unrelated, so the item's name is shown.
    const rest = Array.from(ticketMap.values()).filter(t => !sprintItem(t.key));
    res.json([...items, ...rest].slice(0, 20));
  } catch (err: unknown) {
    req.log.error(err);
    if (items.length) return res.json(items);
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

    // Points are a nicety here: the list still shows without them.
    const pointsField = await storyPointsField(cleanBase, { headers: { Authorization: `Basic ${authHeader}` }, timeout: 15_000 }).catch(() => undefined);
    const resp = await axios.post(
      url,
      {
        jql,
        maxResults: 60,
        fields: ["summary", "status", "issuetype", "priority", "updated", ...(pointsField ? [pointsField] : []), ...SPRINT_FIELDS.split(","), "parent"],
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
      summary: sprintItem(issue.key)?.name ?? issue.fields.summary,
      status: issue.fields.status.name,
      statusCategory: issue.fields.status.statusCategory?.name || "To Do",
      issueType: issue.fields.issuetype?.name || "",
      priority: issue.fields.priority?.name || "",
      updated: issue.fields.updated,
      storyPoints: (pointsField && issue.fields[pointsField]) ?? null,
      sprint: sprintName(issue.fields) || null,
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

// ─── GET /api/integrations/jira/issue/:key/transitions ───────────────────────
// Returns available status transitions for a Jira issue.
router.get("/jira/issue/:key/transitions", async (req, res) => {
  const { key } = req.params;
  // Never read or move the unrelated Jira ticket behind a sprint item.
  if (sprintItem(key)) return res.json({ transitions: [] });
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
  if (sprintItem(key)) return res.status(400).json({ error: `${key} is a sprint item, not a Jira ticket to move` });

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
        const name = unescapeXml(block[1].match(/<name>([\s\S]*?)<\/name>/)?.[1] ?? "");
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
