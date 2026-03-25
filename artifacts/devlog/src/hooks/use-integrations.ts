import { 
  useSearchJiraTickets, 
  useGetBitbucketCommits 
} from "@workspace/api-client-react";

export function useIntegrationsHooks(date: string, jiraQuery: string) {
  const jiraQueryData = useSearchJiraTickets(
    { query: jiraQuery },
    { query: { enabled: jiraQuery.length > 2, staleTime: 60000 } }
  );

  const bitbucketQueryData = useGetBitbucketCommits(
    { date },
    { query: { enabled: !!date, staleTime: 60000 } }
  );

  return {
    jiraTickets: jiraQueryData.data || [],
    isJiraLoading: jiraQueryData.isLoading && jiraQueryData.fetchStatus !== 'idle',
    bitbucketCommits: bitbucketQueryData.data || [],
    isBitbucketLoading: bitbucketQueryData.isLoading,
  };
}
