import { useQuery } from "@tanstack/react-query";

export type Attendance = { configured: boolean; error?: string; state?: string; mode?: string; worked?: string };

/** Whether SpunMeter is set up, and today's check-in state there. */
export const useSpunmeter = () => useQuery<Attendance>({
  queryKey: ["/api/spunmeter/attendance"],
  queryFn: async () => {
    const res = await fetch("/api/spunmeter/attendance");
    if (!res.ok) throw new Error(`Request failed (${res.status})`);
    return res.json();
  },
  refetchInterval: 5 * 60_000,
});
