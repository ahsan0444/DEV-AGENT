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
  return (ticketId: string) => labels.get(ticketId.toUpperCase()) || undefined;
}
