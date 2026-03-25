/**
 * @file use-integrations.ts
 * @description Provides custom React hooks for fetching and managing integration data from Jira and Bitbucket.
 */
import { 
  useSearchJiraTickets, 
  useGetBitbucketCommits,
  useGetMyJiraTickets,
  useGetMyBitbucketPRs
} from "@workspace/api-client-react";

/**
 * Hook to manage integrations data fetching.
 * Fetches context-specific data from Jira and Bitbucket APIs.
 * 
 * @param date The selected date string (YYYY-MM-DD) to fetch commits for.
 * @param jiraQuery The search term for filtering Jira tickets.
 * @returns An object containing data and loading states for integrations.
 */
export function useIntegrationsHooks(date: string, jiraQuery: string) {
  // Search for Jira tickets based on user input
  const jiraQueryData = useSearchJiraTickets(
    { query: jiraQuery },
    { query: { enabled: jiraQuery.length > 2, staleTime: 60000 } }
  );

  // Fetch Bitbucket commits associated with the given date
  const bitbucketQueryData = useGetBitbucketCommits(
    { date },
    { query: { enabled: !!date, staleTime: 60000 } }
  );

  // Fetch default assigned Jira tickets when there's no active search
  const myJiraTicketsData = useGetMyJiraTickets({
    query: { enabled: jiraQuery.length <= 2, staleTime: 60000 }
  });

  // Fetch default Bitbucket Pull Requests for the user
  const myBitbucketPRsData = useGetMyBitbucketPRs({
    query: { staleTime: 60000 }
  });

  return {
    jiraTickets: jiraQueryData.data || [],
    isJiraLoading: jiraQueryData.isLoading && jiraQueryData.fetchStatus !== 'idle',
    myJiraTickets: myJiraTicketsData.data || [],
    isMyJiraLoading: myJiraTicketsData.isLoading,
    bitbucketCommits: bitbucketQueryData.data || [],
    isBitbucketLoading: bitbucketQueryData.isLoading,
    myBitbucketPRs: myBitbucketPRsData.data || [],
    isMyBitbucketPRsLoading: myBitbucketPRsData.isLoading,
  };
}
