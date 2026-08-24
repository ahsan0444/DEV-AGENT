/**
 * @file use-integrations.ts
 * @description Provides custom React hooks for fetching and managing Jira integration data.
 */
import {
  useSearchJiraTickets,
  useGetMyJiraTickets,
} from "@workspace/api-client-react";
import type {
  JiraTicketDetail,
} from "@workspace/api-client-react/src/generated/api.schemas";

// Module-level stable empty array — prevents "|| []" from creating a new
// reference on every render, which would break useEffect dependency arrays.
const EMPTY_TICKETS: JiraTicketDetail[] = [];

/**
 * Hook to manage integrations data fetching.
 * Fetches Jira ticket data for the Quick Add panel.
 *
 * @param jiraQuery The search term for filtering Jira tickets.
 * @returns An object containing data and loading states for Jira integrations.
 */
export function useIntegrationsHooks(jiraQuery: string) {
  // Search for Jira tickets based on user input
  const jiraQueryData = useSearchJiraTickets(
    { query: jiraQuery },
    { query: { enabled: jiraQuery.length > 2, staleTime: 60000 } }
  );

  // Fetch default assigned Jira tickets when there's no active search
  const myJiraTicketsData = useGetMyJiraTickets({
    query: { enabled: jiraQuery.length <= 2, staleTime: 60000 }
  });

  return {
    jiraTickets: jiraQueryData.data ?? EMPTY_TICKETS,
    isJiraLoading: jiraQueryData.isLoading && jiraQueryData.fetchStatus !== 'idle',
    isJiraError: jiraQueryData.isError,
    refetchJira: jiraQueryData.refetch,

    myJiraTickets: myJiraTicketsData.data ?? EMPTY_TICKETS,
    isMyJiraLoading: myJiraTicketsData.isLoading,
    // A broken Jira token must read as an error, not as "no tickets assigned to you".
    isMyJiraError: myJiraTicketsData.isError,
    refetchMyJira: myJiraTicketsData.refetch,
  };
}
