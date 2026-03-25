import { useQueryClient } from "@tanstack/react-query";
import { 
  useGetSettings, 
  useUpdateSettings, 
  getGetSettingsQueryKey 
} from "@workspace/api-client-react";
import type { UpdateSettingsInput } from "@workspace/api-client-react/src/generated/api.schemas";
import { useToast } from "@/hooks/use-toast";

export function useAppSettings() {
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const settingsQuery = useGetSettings();

  const updateMutation = useUpdateSettings({
    mutation: {
      onSuccess: () => {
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
