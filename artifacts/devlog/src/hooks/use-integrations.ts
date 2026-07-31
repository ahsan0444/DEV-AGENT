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
import type {
  JiraTicketDetail,
  BitbucketCommit,
  BitbucketPR,
} from "@workspace/api-client-react/src/generated/api.schemas";

// Module-level stable empty arrays — prevents "|| []" from creating a new
// reference on every render, which would break useEffect dependency arrays.
const EMPTY_TICKETS: JiraTicketDetail[] = [];
const EMPTY_COMMITS: BitbucketCommit[] = [];
const EMPTY_PRS: BitbucketPR[] = [];
const EMPTY_ERRORS: string[] = [];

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
    jiraTickets: jiraQueryData.data ?? EMPTY_TICKETS,
    isJiraLoading: jiraQueryData.isLoading && jiraQueryData.fetchStatus !== 'idle',
    isJiraError: jiraQueryData.isError,
    refetchJira: jiraQueryData.refetch,

    myJiraTickets: myJiraTicketsData.data ?? EMPTY_TICKETS,
    isMyJiraLoading: myJiraTicketsData.isLoading,
    // A broken Jira token must read as an error, not as "no tickets assigned to you".
    isMyJiraError: myJiraTicketsData.isError,
    refetchMyJira: myJiraTicketsData.refetch,

    bitbucketCommits: bitbucketQueryData.data ?? EMPTY_COMMITS,
    isBitbucketLoading: bitbucketQueryData.isLoading,
    isBitbucketError: bitbucketQueryData.isError,
    refetchBitbucketCommits: bitbucketQueryData.refetch,

    myBitbucketPRs: myBitbucketPRsData.data?.prs ?? EMPTY_PRS,
    bitbucketPRFetchErrors: myBitbucketPRsData.data?.fetchErrors ?? EMPTY_ERRORS,
    isMyBitbucketPRsLoading: myBitbucketPRsData.isLoading,
    isMyBitbucketPRsError: myBitbucketPRsData.isError,
    refetchMyBitbucketPRs: myBitbucketPRsData.refetch,
  };
}
