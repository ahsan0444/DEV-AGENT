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
  // shows one with an Undo action instead, since delete is otherwise irreversible.
  const deleteMutation = useDeleteEntry({
    mutation: {
      onSuccess: (result) => {
        queryClient.invalidateQueries({ queryKey: getListEntriesQueryKey({ date }) });
        queryClient.invalidateQueries({ queryKey: ["/api/analytics"] });
        const warning = (result as { warning?: string } | undefined)?.warning;
        if (warning) toast({ title: "Deleted here only", description: warning, variant: "destructive" });
      },
      onError: (err: any) => {
        toast({ title: "Error", description: err.message || "Failed to delete entry", variant: "destructive" });
      }
    }
  });

  // Submit Day Mutation (Finalize entries for the day)
  const submitDayMutation = useSubmitDay({
    mutation: {
      onSuccess: (data: any) => {
        queryClient.invalidateQueries({ queryKey: getListEntriesQueryKey({ date }) });

        // Show a separate destructive toast for email failures so they're never missed
        if (data.emailError) {
          toast({
            title: "Email not sent",
            description: data.emailError,
            variant: "destructive",
          });
        }

        // Show Basecamp-specific errors (skipped items are informational, not errors)
        if (data.basecampErrors && data.basecampErrors.length > 0) {
          toast({
            title: "Basecamp issues",
            description: data.basecampErrors.slice(0, 3).join(" · "),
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
