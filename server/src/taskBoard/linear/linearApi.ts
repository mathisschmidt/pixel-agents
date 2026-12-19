/**
 * The few Linear GraphQL calls the board makes, over plain fetch (no SDK): read the team, its
 * workflow states and labels, read its tickets, create the Agent label group and the Blocked
 * state when they are missing, create, update and archive tickets.
 *
 * `LinearRequest` is the one seam: the board takes it, so tests hand it a fake.
 */

import { LINEAR_API_URL, LINEAR_REQUEST_TIMEOUT_MS } from '../../constants.js';

/** Send one GraphQL operation; its `data`, or a thrown LinearError. */
export type LinearRequest = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

export class LinearError extends Error {
  constructor(
    message: string,
    /** Linear's error code (RATELIMITED, AUTHENTICATION_ERROR...) or the HTTP status. */
    readonly code?: string,
  ) {
    super(message);
    this.name = 'LinearError';
  }
}

/** A LinearRequest authenticated with a personal API key (sent as is, no "Bearer"). */
export function linearRequest(apiKey: string, url = LINEAR_API_URL): LinearRequest {
  return async <T>(query: string, variables: Record<string, unknown> = {}): Promise<T> => {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: apiKey },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(LINEAR_REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw new LinearError(`Linear unreachable: ${String(err)}`, 'NETWORK');
    }
    let body: { data?: T; errors?: { message?: string; extensions?: { code?: string } }[] };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new LinearError(`Linear answered ${res.status} without JSON`, String(res.status));
    }
    const first = body.errors?.[0];
    if (first) {
      throw new LinearError(first.message ?? 'Linear error', first.extensions?.code);
    }
    if (!res.ok || body.data === undefined) {
      throw new LinearError(`Linear answered ${res.status}`, String(res.status));
    }
    return body.data;
  };
}

// ── Shapes ──────────────────────────────────────────────────

export type LinearStateType =
  'triage' | 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled' | 'duplicate';

export interface LinearState {
  id: string;
  name: string;
  type: LinearStateType | string;
  position: number;
}

export interface LinearLabel {
  id: string;
  name: string;
  isGroup: boolean;
  parent: { id: string } | null;
  team: { id: string } | null;
}

export interface LinearTeam {
  id: string;
  key: string;
  name: string;
}

export interface LinearIssue {
  id: string;
  identifier: string;
  title: string;
  description: string | null;
  url: string;
  createdAt: string;
  updatedAt: string;
  state: { id: string; name: string; type: string };
  labels: { nodes: { id: string; name: string; parent: { id: string } | null }[] };
}

// ── Operations ──────────────────────────────────────────────

const ISSUE_FIELDS = `
  id identifier title description url createdAt updatedAt
  state { id name type }
  labels(first: 20) { nodes { id name parent { id } } }
`;

export const TEAMS_QUERY = `
  query PixelAgentsTeams { teams(first: 100) { nodes { id key name } } }
`;

export const TEAM_SETUP_QUERY = `
  query PixelAgentsTeamSetup($teamId: String!) {
    team(id: $teamId) {
      states(first: 100) { nodes { id name type position } }
    }
    issueLabels(first: 250) { nodes { id name isGroup parent { id } team { id } } }
    organization { urlKey }
  }
`;

export const BOARD_QUERY = `
  query PixelAgentsBoard($teamId: ID!, $since: DateTimeOrDuration!, $first: Int!) {
    issues(
      first: $first
      orderBy: createdAt
      filter: {
        team: { id: { eq: $teamId } }
        or: [
          { state: { type: { in: ["unstarted", "started"] } } }
          { completedAt: { gt: $since } }
        ]
      }
    ) { nodes { ${ISSUE_FIELDS} } }
  }
`;

export const LABEL_CREATE_MUTATION = `
  mutation PixelAgentsLabelCreate($input: IssueLabelCreateInput!) {
    issueLabelCreate(input: $input) {
      success
      issueLabel { id name isGroup parent { id } team { id } }
    }
  }
`;

export const STATE_CREATE_MUTATION = `
  mutation PixelAgentsStateCreate($input: WorkflowStateCreateInput!) {
    workflowStateCreate(input: $input) {
      success
      workflowState { id name type position }
    }
  }
`;

export const ISSUE_CREATE_MUTATION = `
  mutation PixelAgentsIssueCreate($input: IssueCreateInput!) {
    issueCreate(input: $input) { success issue { ${ISSUE_FIELDS} } }
  }
`;

export const ISSUE_UPDATE_MUTATION = `
  mutation PixelAgentsIssueUpdate($id: String!, $input: IssueUpdateInput!) {
    issueUpdate(id: $id, input: $input) { success issue { ${ISSUE_FIELDS} } }
  }
`;

export const TICKET_QUERY = `
  query PixelAgentsTicket($id: String!, $comments: Int!) {
    issue(id: $id) {
      ${ISSUE_FIELDS}
      comments(first: $comments) { nodes { body createdAt user { name } } }
    }
  }
`;

export const COMMENT_CREATE_MUTATION = `
  mutation PixelAgentsComment($input: CommentCreateInput!) {
    commentCreate(input: $input) { success comment { id url } }
  }
`;

export const ISSUE_ARCHIVE_MUTATION = `
  mutation PixelAgentsIssueArchive($id: String!) {
    issueArchive(id: $id) { success }
  }
`;

export interface TeamsData {
  teams: { nodes: LinearTeam[] };
}
export interface TeamSetupData {
  team: { states: { nodes: LinearState[] } } | null;
  issueLabels: { nodes: LinearLabel[] };
  organization: { urlKey: string } | null;
}
export interface BoardData {
  issues: { nodes: LinearIssue[] };
}
export interface LabelCreateData {
  issueLabelCreate: { success: boolean; issueLabel: LinearLabel | null };
}
export interface StateCreateData {
  workflowStateCreate: { success: boolean; workflowState: LinearState | null };
}
export interface IssueCreateData {
  issueCreate: { success: boolean; issue: LinearIssue | null };
}
export interface IssueUpdateData {
  issueUpdate: { success: boolean; issue: LinearIssue | null };
}
export interface LinearComment {
  body: string;
  createdAt: string;
  /** Null for a comment made by an integration. */
  user: { name: string } | null;
}
export interface TicketData {
  issue: (LinearIssue & { comments: { nodes: LinearComment[] } }) | null;
}
export interface CommentCreateData {
  commentCreate: { success: boolean; comment: { id: string; url: string } | null };
}
export interface IssueArchiveData {
  issueArchive: { success: boolean };
}
