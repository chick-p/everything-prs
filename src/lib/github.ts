type Repository = {
  owner: string;
  name: string;
  archived: boolean;
  owner_avatar_url: string;
};

export type UserData = {
  login: string;
  name: string;
  email: string;
  avatarUrl: string;
};

export type CheckStatusState =
  "SUCCESS" | "ERROR" | "FAILURE" | "PENDING" | "EXPECTED";

export const state: Record<CheckStatusState, string> = {
  SUCCESS: "✅",
  ERROR: "🚨",
  FAILURE: "❌",
  PENDING: "⏳",
  EXPECTED: "🤔",
};

export type PullRequest = {
  id: string;
  number: number;
  title: string;
  url: string;
  state: string;
  createdAt: string;
  updatedAt: string;
  author: {
    login: string;
    avatarUrl: string;
  };
  checkStatus: CheckStatusState | null;
  isDraft: boolean;
};

export type ContributionsCollection = {
  contributionCalendar: {
    totalContributions: number;
    weeks: Array<{
      contributionDays: Array<{
        contributionCount: number;
        date: string;
      }>;
    }>;
  };
};

interface GraphQLResponse<T> {
  data: T;
  errors?: Array<{
    type?: string;
    message: string;
    locations?: Array<{
      line: number;
      column: number;
    }>;
    path?: string[];
    extensions?: Record<string, unknown>;
  }>;
}

export class GitHub {
  private token: string;
  private endpoint = "https://api.github.com/graphql";

  constructor({ token }: { token: string }) {
    this.token = token;
  }

  private async sendQuery<T>(
    query: string,
    variables?: Record<string, unknown>,
  ): Promise<{ data: T; hasForbiddenErrors: boolean }> {
    const response = await fetch(this.endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.token}`,
        "User-Agent": "everything-prs",
      },
      body: JSON.stringify({ query, variables }),
    });

    if (!response.ok) {
      throw new Error(
        `GraphQL request failed (${response.status}): ${response.statusText}`,
      );
    }

    const json: GraphQLResponse<T> = await response.json();
    if (json.errors && json.errors.length > 0) {
      const fatalErrors = json.errors.filter((e) => e.type !== "FORBIDDEN");
      if (fatalErrors.length > 0 || !json.data) {
        throw new Error(`GraphQL errors: ${JSON.stringify(fatalErrors)}`);
      }
      return { data: json.data, hasForbiddenErrors: true };
    }
    return { data: json.data, hasForbiddenErrors: false };
  }

  async getMe(): Promise<UserData> {
    const query = `
      query {
        viewer {
          login
          name
          email
          avatarUrl
        }
      }
    `;

    const { data } = await this.sendQuery<{ viewer: UserData }>(query);
    return data.viewer;
  }

  async fetchRepos(
    cursor: string | null = null,
    perPage = 100,
    includeOrgs = false,
  ): Promise<{
    repositories: Repository[];
    hasNextPage: boolean;
    endCursor: string | null;
    hasError: boolean;
    hasPermissionError: boolean;
  }> {
    try {
      const query = `
        query getWatchedRepos($perPage: Int!, $cursor: String) {
          viewer {
            watching(first: $perPage, after: $cursor, orderBy: {field: NAME, direction: ASC}) {
              pageInfo {
                hasNextPage
                endCursor
              }
              nodes {
                owner {
                  login
                  avatarUrl
                  __typename
                }
                name
                isArchived
              }
            }
          }
        }
      `;

      const variables = {
        perPage,
        cursor,
      };

      const { data, hasForbiddenErrors } = await this.sendQuery<{
        viewer: {
          watching: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
            nodes: Array<{
              owner: {
                login: string;
                avatarUrl: string;
                __typename: string;
              } | null;
              name: string;
              isArchived: boolean;
            }>;
          };
        };
      }>(query, variables);

      const repositories = data.viewer.watching.nodes
        .filter(
          (
            repo,
          ): repo is typeof repo & { owner: NonNullable<typeof repo.owner> } =>
            repo.owner !== null,
        )
        .filter((repo) => includeOrgs || repo.owner.__typename === "User")
        .map((repo) => ({
          owner: repo.owner.login,
          name: repo.name,
          archived: repo.isArchived,
          owner_avatar_url: repo.owner.avatarUrl,
        }));

      return {
        repositories,
        hasNextPage: data.viewer.watching.pageInfo.hasNextPage,
        endCursor: data.viewer.watching.pageInfo.endCursor,
        hasError: false,
        hasPermissionError: hasForbiddenErrors,
      };
    } catch (error) {
      console.error("Error fetching watched repositories:", error);
      return {
        repositories: [],
        hasNextPage: false,
        endCursor: null,
        hasError: true,
        hasPermissionError: false,
      };
    }
  }

  async fetchAllRepos({
    includeOrgs = false,
  }: { includeOrgs?: boolean } = {}): Promise<{
    repositories: Repository[];
    hasError: boolean;
    hasPermissionError: boolean;
  }> {
    let allRepositories: Repository[] = [];
    let hasNextPage = true;
    let endCursor: string | null = null;
    let hasError = false;
    let hasPermissionError = false;

    while (hasNextPage) {
      const result = await this.fetchRepos(endCursor, 100, includeOrgs);
      allRepositories = [...allRepositories, ...result.repositories];
      hasNextPage = result.hasNextPage;
      endCursor = result.endCursor;
      if (result.hasError) hasError = true;
      if (result.hasPermissionError) hasPermissionError = true;

      if (!endCursor) {
        break;
      }
    }

    return { repositories: allRepositories, hasError, hasPermissionError };
  }

  async fetchPullRequests({
    owner,
    repoName,
    cursor = null,
    perPage = 100,
    state = "OPEN",
  }: {
    owner: string;
    repoName: string;
    cursor?: string | null;
    perPage?: number;
    state?: "OPEN" | "CLOSED" | "MERGED";
  }): Promise<{
    pullRequests: PullRequest[];
    hasNextPage: boolean;
    endCursor: string | null;
    hasPermissionError: boolean;
  }> {
    try {
      const query = `
        query fetchPullRequests($owner: String!, $name: String!, $perPage: Int!, $cursor: String, $state: [PullRequestState!]) {
          repository(owner: $owner, name: $name) {
            pullRequests(first: $perPage, after: $cursor, states: $state, orderBy: {field: CREATED_AT, direction: DESC}) {
              pageInfo {
                hasNextPage
                endCursor
              }
              nodes {
                id
                number
                title
                url
                state
                createdAt
                updatedAt
                isDraft
                author {
                  login
                  avatarUrl
                }
                commits(last: 1) {
                  nodes {
                    commit {
                      statusCheckRollup {
                        state
                      }
                    }
                  }
                }
              }
            }
          }
        }
      `;

      const variables = {
        owner,
        name: repoName,
        perPage,
        cursor,
        state: [state],
      };

      const { data, hasForbiddenErrors } = await this.sendQuery<{
        repository: {
          pullRequests: {
            pageInfo: { hasNextPage: boolean; endCursor: string | null };
            nodes: Array<{
              id: string;
              number: number;
              title: string;
              url: string;
              state: string;
              createdAt: string;
              updatedAt: string;
              isDraft: boolean;
              author: {
                login: string;
                avatarUrl: string;
              };
              commits: {
                nodes: Array<{
                  commit: {
                    statusCheckRollup: {
                      state: CheckStatusState;
                    } | null;
                  };
                }>;
              };
            }>;
          };
        };
      }>(query, variables);

      const pullRequests: PullRequest[] =
        data.repository.pullRequests.nodes.map((pr) => {
          const { commits, ...rest } = pr;
          let checkStatus: CheckStatusState | null = null;
          const latestCommit = commits.nodes?.[0]?.commit;
          if (latestCommit?.statusCheckRollup) {
            checkStatus = latestCommit.statusCheckRollup.state;
          }
          return {
            ...rest,
            checkStatus,
          };
        });

      return {
        pullRequests,
        hasNextPage: data.repository.pullRequests.pageInfo.hasNextPage,
        endCursor: data.repository.pullRequests.pageInfo.endCursor,
        hasPermissionError: hasForbiddenErrors,
      };
    } catch (error) {
      console.error(
        `Error fetching pull requests for ${owner}/${repoName}:`,
        error,
      );
      return {
        pullRequests: [],
        hasNextPage: false,
        endCursor: null,
        hasPermissionError: false,
      };
    }
  }

  async fetchAllPullRequests({
    owner,
    repoName,
    state = "OPEN",
  }: {
    owner: string;
    repoName: string;
    state?: "OPEN" | "CLOSED" | "MERGED";
  }): Promise<{ pullRequests: PullRequest[]; hasPermissionError: boolean }> {
    let allPullRequests: PullRequest[] = [];
    let hasNextPage = true;
    let endCursor: string | null = null;
    let hasPermissionError = false;

    while (hasNextPage) {
      const result = await this.fetchPullRequests({
        owner,
        repoName,
        cursor: endCursor,
        state,
      });

      allPullRequests = [...allPullRequests, ...result.pullRequests];
      hasNextPage = result.hasNextPage;
      endCursor = result.endCursor;
      if (result.hasPermissionError) hasPermissionError = true;

      if (!endCursor) {
        break;
      }
    }

    return { pullRequests: allPullRequests, hasPermissionError };
  }

  async fetchContributes(params: {
    username: string;
    today: string;
  }): Promise<ContributionsCollection> {
    const { username, today } = params;
    try {
      const query = `
      query($username:String!, $from:DateTime!, $to:DateTime!) {
          user(login: $username) {
              contributionsCollection(from: $from, to: $to) {
                contributionCalendar {
                  totalContributions
                  weeks {
                    contributionDays {
                      contributionCount
                      date
                    }
                  }
                }
              }
            }
          }
      `;

      const variables = {
        username,
        from: `${today}T00:00:00`,
        to: `${today}T23:59:59`,
      };

      const { data } = await this.sendQuery<{
        user: {
          contributionsCollection: {
            contributionCalendar: {
              totalContributions: number;
              weeks: Array<{
                contributionDays: Array<{
                  contributionCount: number;
                  date: string;
                }>;
              }>;
            };
          };
        };
      }>(query, variables);

      return data.user.contributionsCollection;
    } catch (error) {
      console.error(
        `Error fetching contributions for user ${username}:`,
        error,
      );
      return {
        contributionCalendar: {
          totalContributions: 0,
          weeks: [],
        },
      };
    }
  }
}
