import { useEffect } from "react";
import { sprintApi, type QaMade } from "@/lib/sprint-api";
import { useToast } from "@/hooks/use-toast";

/** While the app is open, makes missing QA tickets. The server does nothing unless it is switched on. */
export function useAutoQa() {
  const { toast } = useToast();
  useEffect(() => {
    let told = "";
    const check = async () => {
      try {
        const { created, errors } = await sprintApi<{ created: QaMade[]; errors: string[] }>("qa", {});
        // Said once, not every quarter hour.
        if (errors[0] && errors[0] !== told) {
          told = errors[0];
          toast({ title: "A QA ticket was not created", description: told, variant: "destructive" });
        }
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
