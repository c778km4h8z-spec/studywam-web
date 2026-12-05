import { SymphonyError } from "./errors.ts";
import type { EffectiveConfig, Issue, IssueStateSnapshot, TrackerClient } from "./types.ts";

const PAGE_SIZE = 50;
const NETWORK_TIMEOUT_MS = 30_000;

const ISSUE_FIELDS = `
  id
  identifier
  title
  description
  priority
  branchName
  url
  createdAt
  updatedAt
  state { name }
  labels { nodes { name } }
  relations {
    nodes {
      type
      relatedIssue { id identifier state { name } }
    }
  }
`;

const CANDIDATE_QUERY = `
  query SymphonyCandidateIssues($projectSlug: String!, $activeStates: [String!]!, $after: String) {
    issues(
      filter: {
        project: { slugId: { eq: $projectSlug } }
        state: { name: { in: $activeStates } }
      }
      first: ${PAGE_SIZE}
      after: $after
    ) {
      nodes { ${ISSUE_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const TERMINAL_QUERY = `
  query SymphonyIssuesByStates($projectSlug: String!, $states: [String!]!, $after: String) {
    issues(
      filter: {
        project: { slugId: { eq: $projectSlug } }
        state: { name: { in: $states } }
      }
      first: ${PAGE_SIZE}
      after: $after
    ) {
      nodes { ${ISSUE_FIELDS} }
      pageInfo { hasNextPage endCursor }
    }
  }
`;

const STATE_QUERY = `
  query SymphonyIssueStates($issueIds: [ID!]) {
    issues(ids: $issueIds) {
      nodes { id identifier state { name } updatedAt }
    }
  }
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function nullableString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function isoTimestamp(value: unknown): string | null {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) return null;
  return value;
}

function integerOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^\d+$/.test(value.trim())) return Number.parseInt(value, 10);
  return null;
}

function normalizeIssue(node: unknown): Issue {
  const record = asRecord(node);
  const stateRecord = asRecord(record.state);
  const labelRecord = asRecord(record.labels);
  const labels = Array.isArray(labelRecord.nodes)
    ? labelRecord.nodes.map((label) => nullableString(asRecord(label).name)).filter((label): label is string => Boolean(label)).map((label) => label.toLowerCase())
    : [];
  const relationRecord = asRecord(record.relations);
  const relationNodes = Array.isArray(relationRecord.nodes) ? relationRecord.nodes : [];
  const blockedBy = relationNodes.flatMap((relation) => {
    const relationValue = asRecord(relation);
    const type = nullableString(relationValue.type)?.toLowerCase() ?? "";
    if (!type.includes("blocks")) return [];
    const related = asRecord(relationValue.relatedIssue ?? relationValue.issue ?? relationValue.blockedBy);
    return [{
      id: nullableString(related.id),
      identifier: nullableString(related.identifier),
      state: nullableString(asRecord(related.state).name),
    }];
  });

  return {
    id: nullableString(record.id) ?? "",
    identifier: nullableString(record.identifier) ?? "",
    title: nullableString(record.title) ?? "",
    description: nullableString(record.description),
    priority: integerOrNull(record.priority),
    state: nullableString(stateRecord.name) ?? "",
    branch_name: nullableString(record.branchName ?? record.branch_name),
    url: nullableString(record.url),
    labels,
    blocked_by: blockedBy,
    created_at: isoTimestamp(record.createdAt ?? record.created_at),
    updated_at: isoTimestamp(record.updatedAt ?? record.updated_at),
  };
}

function normalizeState(node: unknown): IssueStateSnapshot {
  const record = asRecord(node);
  return {
    id: nullableString(record.id) ?? "",
    identifier: nullableString(record.identifier),
    state: nullableString(asRecord(record.state).name),
    updated_at: isoTimestamp(record.updatedAt ?? record.updated_at),
  };
}

function graphQLErrors(payload: unknown): unknown[] {
  const errors = asRecord(payload).errors;
  return Array.isArray(errors) ? errors : [];
}

function nodesFromConnection(data: unknown): unknown[] {
  const nodes = asRecord(asRecord(data).issues).nodes;
  return Array.isArray(nodes) ? nodes : [];
}

function pageInfoFromConnection(data: unknown): { hasNextPage: boolean; endCursor: string | null } {
  const pageInfo = asRecord(asRecord(asRecord(data).issues).pageInfo);
  return {
    hasNextPage: pageInfo.hasNextPage === true,
    endCursor: nullableString(pageInfo.endCursor),
  };
}

export class LinearTrackerClient implements TrackerClient {
  private readonly getConfig: () => EffectiveConfig;
  private readonly fetchImpl: typeof fetch;

  constructor(
    getConfig: () => EffectiveConfig,
    fetchImpl: typeof fetch = fetch,
  ) {
    this.getConfig = getConfig;
    this.fetchImpl = fetchImpl;
  }

  fetchCandidateIssues(): Promise<Issue[]> {
    const config = this.getConfig();
    return this.fetchPagedIssues(CANDIDATE_QUERY, {
      projectSlug: config.tracker.projectSlug,
      activeStates: config.tracker.activeStates,
    });
  }

  fetchIssuesByStates(stateNames: string[]): Promise<Issue[]> {
    const config = this.getConfig();
    return this.fetchPagedIssues(TERMINAL_QUERY, {
      projectSlug: config.tracker.projectSlug,
      states: stateNames,
    });
  }

  async fetchIssueStatesByIds(issueIds: string[]): Promise<IssueStateSnapshot[]> {
    if (issueIds.length === 0) return [];
    const data = await this.request(STATE_QUERY, { issueIds });
    const nodes = asRecord(asRecord(data).issues).nodes;
    if (!Array.isArray(nodes)) throw new SymphonyError("linear_unknown_payload", "Linear issue state response did not contain issues.nodes");
    return nodes.map(normalizeState);
  }

  private async fetchPagedIssues(query: string, variables: Record<string, unknown>): Promise<Issue[]> {
    const issues: Issue[] = [];
    let after: string | null = null;
    do {
      const data = await this.request(query, { ...variables, after });
      const connection = asRecord(asRecord(data).issues);
      if (!Array.isArray(connection.nodes)) throw new SymphonyError("linear_unknown_payload", "Linear issue response did not contain issues.nodes");
      issues.push(...nodesFromConnection(data).map(normalizeIssue));
      const pageInfo = pageInfoFromConnection(data);
      if (!pageInfo.hasNextPage) break;
      if (!pageInfo.endCursor) throw new SymphonyError("linear_missing_end_cursor", "Linear returned hasNextPage without endCursor");
      after = pageInfo.endCursor;
    } while (after);
    return issues;
  }

  private async request(query: string, variables: Record<string, unknown>): Promise<Record<string, unknown>> {
    const config = this.getConfig();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), NETWORK_TIMEOUT_MS);
    try {
      const response = await this.fetchImpl(config.tracker.endpoint, {
        method: "POST",
        headers: {
          Authorization: config.tracker.apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ query, variables }),
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new SymphonyError("linear_api_status", `Linear returned HTTP ${response.status}`);
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error) {
        throw new SymphonyError("linear_unknown_payload", "Linear response was not valid JSON", { cause: error });
      }
      const errors = graphQLErrors(payload);
      if (errors.length > 0) throw new SymphonyError("linear_graphql_errors", `Linear GraphQL returned ${errors.length} error(s)`, { cause: errors });
      const data = asRecord(asRecord(payload).data);
      if (Object.keys(data).length === 0) throw new SymphonyError("linear_unknown_payload", "Linear response did not contain a data object");
      return data;
    } catch (error) {
      if (error instanceof SymphonyError) throw error;
      throw new SymphonyError("linear_api_request", "Linear request failed", { cause: error });
    } finally {
      clearTimeout(timeout);
    }
  }
}

export const linearQueries = {
  candidate: CANDIDATE_QUERY,
  terminal: TERMINAL_QUERY,
  states: STATE_QUERY,
};
