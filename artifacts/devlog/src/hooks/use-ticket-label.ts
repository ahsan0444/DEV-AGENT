import { useGetSettings } from "@workspace/api-client-react";

/** The label Settings gives a ticket ("KEY = Label" per line), if any. */
export function useTicketLabel() {
  const { data } = useGetSettings();
  const labels = new Map(
    (data?.ticketLabels ?? "").split("\n").map(line => {
      const [key, ...label] = line.split("=");
      return [key.trim().toUpperCase(), label.join("=").trim()] as const;
    }),
  );
  return (ticketId = "") => labels.get(ticketId.toUpperCase()) || undefined;
}

/** General work's key, e.g. Sprint management: Jira's ticket of that number is unrelated. Matches the server's sprintItem. */
export function useIsSprintItem() {
  const { data } = useGetSettings();
  const items = ((data as { sprintTicket?: string } | undefined)?.sprintTicket || "OMGXI-6874").toUpperCase().split(/[\s,]+/).filter(Boolean);
  return (ticketId = "") => {
    const [project, number] = ticketId.toUpperCase().split("-");
    return items.some(item => {
      const [full, wanted] = item.split("-");
      return number === wanted && !!project && full.startsWith(project);
    });
  };
}
