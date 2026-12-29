/**
 * @file use-entries.ts
 * @description Provides custom React hooks for CRUD operations on time entries using react-query.
 */
import { useQueryClient } from "@tanstack/react-query";
import { 
  useListEntries, 
  useCreateEntry, 
  useUpdateEntry, 
  useDeleteEntry, 
  useSubmitDay,
  getListEntriesQueryKey,
} from "@workspace/api-client-react";
import type { 
  TimeEntry,
  CreateTimeEntryInput, 
  UpdateTimeEntryInput, 
  SubmitDayInput 
} from "@workspace/api-client-react/src/generated/api.schemas";
import { useToast } from "@/hooks/use-toast";
import { seen } from "@/lib/sprint-api";

// Module-level stable empty array — prevents "|| []" from creating a new
// array reference on every render, which would break useEffect dependency
// arrays in consumers and cause infinite re-render loops.
const EMPTY_ENTRIES: TimeEntry[] = [];

/**
 * Hook to manage time entries (CRUD and Submit Day operations).
 * Automates query cache invalidations.
 * 
 * @param date The date string (YYYY-MM-DD) to fetch entries for.
 * @returns Object exposing entries data and mutation functions.
 */
export function useEntriesHooks(date: string) {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  // Fetch entries for the specified date
  const entriesQuery = useListEntries({ date });

  // Create Entry Mutation
  const createMutation = useCreateEntry({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getListEntriesQueryKey({ date }) });
        queryClient.invalidateQueries({ queryKey: ["/api/analytics"] });
        toast({ title: "Entry added", description: "Time entry logged successfully." });
      },
      onError: (err: any) => {
        toast({ title: "Error", description: err.message || "Failed to create entry", variant: "destructive" });
      }
    }
  });

  // Update Entry Mutation
  const updateMutation = useUpdateEntry({
    mutation: {
      onSuccess: (saved) => {
        queryClient.invalidateQueries({ queryKey: getListEntriesQueryKey({ date }) });
        queryClient.invalidateQueries({ queryKey: ["/api/analytics"] });
        if (saved.spunmeterSynced || saved.spunmeterWarning) seen.clear();
        const warning = saved.spunmeterWarning ?? (saved as { basecampWarning?: string }).basecampWarning;
        toast(warning
          ? { title: "Saved here only", description: warning, variant: "destructive" }
          : { title: "Entry updated", description: "Changes saved." });
      },
      onError: (err: any) => {
        toast({ title: "Error", description: err.message || "Failed to update entry", variant: "destructive" });
      }
    }
  });

  // Delete Entry Mutation — no built-in success toast; the caller (daily-log.tsx)
  // shows one with an Undo action or the server's warning, as only one toast fits.
  const deleteMutation = useDeleteEntry({
    mutation: {
      onError: (err: any) => {
        toast({ title: "Error", description: err.message || "Failed to delete entry", variant: "destructive" });
      },
      // A refused delete may still have removed one side's copy.
      onSettled: (_result, _err, { id }) => {
        if (entriesQuery.data?.find(e => e.id === id)?.spunmeterSynced) seen.clear();
        queryClient.invalidateQueries({ queryKey: getListEntriesQueryKey({ date }) });
        queryClient.invalidateQueries({ queryKey: ["/api/analytics"] });
      }
    }
  });

  // Submit Day Mutation (Finalize entries for the day)
  const submitDayMutation = useSubmitDay({
    mutation: {
      onSuccess: (data: any) => {
        queryClient.invalidateQueries({ queryKey: getListEntriesQueryKey({ date }) });

        // One toast for both, since a second would replace the first.
        const issues: string[] = data.basecampErrors ?? [];
        if (data.emailError || issues.length) {
          toast({
            title: [data.emailError && "Email not sent", issues.length && "Basecamp issues"].filter(Boolean).join(", "),
            description: [data.emailError, ...issues.slice(0, 3)].filter(Boolean).join(" · "),
            variant: "destructive",
          });
        }
      },
      onError: (err: any) => {
        toast({ title: "Submission Failed", description: err.message || "Could not complete end-of-day actions.", variant: "destructive" });
      }
    }
  });

  return {
    entries: entriesQuery.data ?? EMPTY_ENTRIES,
    isLoading: entriesQuery.isLoading,
    isError: entriesQuery.isError,
    error: entriesQuery.error,
    refetchEntries: entriesQuery.refetch,
    // mutateAsync (not mutate) so callers — the entry modal in particular —
    // can await the save, keep the form open, and show the failure inline
    // instead of losing the user's input.
    createEntry: (data: CreateTimeEntryInput) => createMutation.mutateAsync({ data }),
    isCreating: createMutation.isPending,
    updateEntry: (id: number, data: UpdateTimeEntryInput) => updateMutation.mutateAsync({ id, data }),
    isUpdating: updateMutation.isPending,
    deleteEntry: (id: number) => deleteMutation.mutateAsync({ id }),
    isDeleting: deleteMutation.isPending,
    submitDay: (data: SubmitDayInput & { emailBody?: string; emailSubject?: string }) =>
      submitDayMutation.mutate({ data: data as SubmitDayInput }),
    isSubmitting: submitDayMutation.isPending,
    submitResult: submitDayMutation.data
  };
}
