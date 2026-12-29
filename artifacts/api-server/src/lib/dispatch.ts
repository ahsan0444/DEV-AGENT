// Rules that keep a dispatch from billing or emailing the same work twice.

/** True if `text` names exactly this ticket: OMG-92 must not match OMG-9263. */
export function namesTicket(text: string, ticket: string): boolean {
  const escaped = ticket.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![A-Z0-9])${escaped}(?!\\d)`, "i").test(text);
}

export const unescapeXml = (s: string) =>
  s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&");

/** A remote time entry that is already this local one, ignoring ids claimed by other rows. */
export function findRemoteCopy<T extends { id: string; date: string; hours: number; description: string }>(
  remote: T[],
  local: { durationHours: number; description: string },
  date: string,
  claimed: Set<string>,
): T | undefined {
  const text = (s: string) => unescapeXml(s).replace(/\s+/g, " ").trim().toLowerCase();
  return remote.find(r =>
    !claimed.has(r.id) && r.date === date &&
    // Basecamp keeps two decimals.
    Math.abs(r.hours - local.durationHours) < 0.011 &&
    text(r.description) === text(local.description),
  );
}

/** Basecamp answered with a client error, so nothing was created. Anything else may have been. */
export function definitelyRejected(err: unknown): boolean {
  const status = (err as { response?: { status?: number } })?.response?.status;
  return status !== undefined && status >= 400 && status < 500;
}

/** The mail server refused, or was never reached. A timeout after connecting proves nothing. */
export function definitelyNotSent(err: unknown): boolean {
  const e = err as { responseCode?: number; code?: string };
  return (e.responseCode ?? 0) >= 400 || ["EAUTH", "EDNS", "EENVELOPE", "ECONNREFUSED"].includes(e.code ?? "");
}
