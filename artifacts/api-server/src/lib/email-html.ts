// Turns the plain-text log email (which the sender may have edited) into HTML.
// Log lines become a table; everything else stays as written.

import { sprintItem } from "./sprint.ts";

const LOG_LINE = /^(\d{1,2}:\d{2}) (\d{1,2}:\d{2}) ([A-Z][A-Z0-9_]*(?:-\d+)?) [–-] (.*)$/i;

const escape = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const minutes = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m; };

export function formatMinutes(total: number): string {
  const h = Math.floor(total / 60), m = total % 60;
  return h && m ? `${h}h ${m}m` : h ? `${h}h` : `${m}m`;
}

const FONT = "font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:14px;line-height:1.5;color:#1f2937";
const CELL = "padding:8px 12px;border-bottom:1px solid #e5e7eb;vertical-align:top";
const HEAD = "padding:8px 12px;border-bottom:2px solid #d1d5db;text-align:left;font-size:12px;color:#6b7280;font-weight:600";

function table(rows: RegExpExecArray[], jiraBase: string): string {
  let total = 0;
  const body = rows.map(([, start, end, ticket, text]) => {
    const spent = Math.max(0, minutes(end) - minutes(start));
    total += spent;
    // A sprint item's key names an unrelated ticket in Jira.
    const name = jiraBase && /-\d+$/.test(ticket) && !sprintItem(ticket) && !/^OA-/i.test(ticket)
      ? `<a href="${escape(`${jiraBase}/browse/${ticket}`)}" style="color:#1d4ed8;text-decoration:none">${escape(ticket)}</a>`
      : escape(ticket);
    return `<tr><td style="${CELL};white-space:nowrap;color:#6b7280">${start} – ${end}</td>` +
      `<td style="${CELL};white-space:nowrap;font-weight:600">${name}</td>` +
      `<td style="${CELL}">${escape(text)}</td>` +
      `<td style="${CELL};white-space:nowrap;text-align:right">${formatMinutes(spent)}</td></tr>`;
  }).join("");
  return `<table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;margin:4px 0 16px;${FONT}">` +
    `<tr><th style="${HEAD}">Time</th><th style="${HEAD}">Ticket</th><th style="${HEAD}">Work done</th><th style="${HEAD};text-align:right">Spent</th></tr>` +
    body +
    `<tr><td colspan="3" style="padding:8px 12px;font-weight:600">Total</td>` +
    `<td style="padding:8px 12px;font-weight:600;text-align:right;white-space:nowrap">${formatMinutes(total)}</td></tr></table>`;
}

export function emailHtml(text: string, jiraBase = ""): string {
  const base = /^https?:\/\//.test(jiraBase) ? jiraBase.replace(/\/$/, "") : "";
  const out: string[] = [];
  let prose: string[] = [];
  let rows: RegExpExecArray[] = [];
  const flushProse = () => {
    const paragraphs = prose.join("\n").split(/\n\s*\n/).map(p => p.trim()).filter(Boolean);
    out.push(...paragraphs.map(p => `<p style="margin:0 0 12px">${escape(p).replace(/\n/g, "<br>")}</p>`));
    prose = [];
  };
  const flushRows = () => {
    if (rows.length) out.push(table(rows, base));
    rows = [];
  };
  for (const line of text.split(/\r?\n/)) {
    const match = LOG_LINE.exec(line.trim());
    if (match) { flushProse(); rows.push(match); }
    else { flushRows(); prose.push(line); }
  }
  flushRows();
  flushProse();
  return `<div style="max-width:760px;${FONT}">${out.join("")}</div>`;
}
