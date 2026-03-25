/**
 * @file use-app-settings.ts
 * @description Provides custom React hook for fetching and updating app settings via react-query.
 */
import { useQueryClient } from "@tanstack/react-query";
import { 
  useGetSettings, 
  useUpdateSettings, 
  getGetSettingsQueryKey 
} from "@workspace/api-client-react";
import type { UpdateSettingsInput } from "@workspace/api-client-react/src/generated/api.schemas";
import { useToast } from "@/hooks/use-toast";

/**
 * Hook to manage Application Settings
 * Allows reading and updating user-configurable application preferences.
 * 
 * @returns Settings data and the update mutation function.
 */
export function useAppSettings() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  // Fetch current user settings
  const settingsQuery = useGetSettings();

  // Update Settings Mutation
  const updateMutation = useUpdateSettings({
    mutation: {
      onSuccess: () => {
        // Invalidate settings query to trigger refetch of the latest settings
        queryClient.invalidateQueries({ queryKey: getGetSettingsQueryKey() });
        toast({ title: "Settings updated", description: "Your preferences have been saved." });
      },
      onError: (err: any) => {
        toast({ title: "Error", description: err.message || "Failed to update settings", variant: "destructive" });
      }
    }
  });

  return {
    settings: settingsQuery.data,
    isLoading: settingsQuery.isLoading,
    updateSettings: (data: UpdateSettingsInput) => updateMutation.mutate({ data }),
    isUpdating: updateMutation.isPending
  };
}
