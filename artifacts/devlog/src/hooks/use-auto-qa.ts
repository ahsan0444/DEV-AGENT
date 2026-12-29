import { useEffect } from "react";
import { sprintApi, type QaMade } from "@/lib/sprint-api";
import { useToast } from "@/hooks/use-toast";

/** While the app is open, makes missing QA tickets. The server does nothing unless it is switched on. */
export function useAutoQa() {
  const { toast } = useToast();
  useEffect(() => {
    const check = async () => {
      try {
        const { created } = await sprintApi<{ created: QaMade[] }>("qa", {});
        if (created.length) toast({ title: "QA tickets created", description: created.map(c => c.key).join(", ") });
      } catch (err) {
        console.warn("QA ticket check failed", err); // Tried again next time.
      }
    };
    check();
    const timer = setInterval(check, 15 * 60_000);
    return () => clearInterval(timer);
  }, [toast]);
}
