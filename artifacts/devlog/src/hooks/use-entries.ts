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
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getListEntriesQueryKey({ date }) });
        toast({ title: "Entry updated", description: "Changes saved." });
      },
      onError: (err: any) => {
        toast({ title: "Error", description: err.message || "Failed to update entry", variant: "destructive" });
      }
    }
  });

  // Delete Entry Mutation
  const deleteMutation = useDeleteEntry({
    mutation: {
      onSuccess: () => {
        queryClient.invalidateQueries({ queryKey: getListEntriesQueryKey({ date }) });
        toast({ title: "Entry deleted" });
      },
      onError: (err: any) => {
        toast({ title: "Error", description: err.message || "Failed to delete entry", variant: "destructive" });
      }
    }
  });

  // Submit Day Mutation (Finalize entries for the day)
  const submitDayMutation = useSubmitDay({
    mutation: {
      onSuccess: (data) => {
        queryClient.invalidateQueries({ queryKey: getListEntriesQueryKey({ date }) });
        let message = `Successfully processed ${data.totalEntries} entries.`;
        if (data.emailSent) message += " Email sent.";
        if (data.basecampPushed > 0) message += ` ${data.basecampPushed} pushed to Basecamp.`;
        
        toast({ title: "Day Submitted!", description: message });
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
    createEntry: (data: CreateTimeEntryInput) => createMutation.mutate({ data }),
    isCreating: createMutation.isPending,
    updateEntry: (id: number, data: UpdateTimeEntryInput) => updateMutation.mutate({ id, data }),
    isUpdating: updateMutation.isPending,
    deleteEntry: (id: number) => deleteMutation.mutate({ id }),
    isDeleting: deleteMutation.isPending,
    submitDay: (data: SubmitDayInput) => submitDayMutation.mutate({ data }),
    isSubmitting: submitDayMutation.isPending,
    submitResult: submitDayMutation.data
  };
}
