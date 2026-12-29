import { useGetServicesStatus } from "@workspace/api-client-react/src/generated/api";

/** Where tickets open, from the saved Jira connection. */
export function useJiraUrl(): string | undefined {
  const { data } = useGetServicesStatus({ query: { staleTime: 10 * 60_000 } as never });
  return data?.services.find(s => s.id === "jira")?.fields?.baseUrl?.replace(/\/$/, "");
}
