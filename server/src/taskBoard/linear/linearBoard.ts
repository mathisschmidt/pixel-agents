/**
 * The task board, kept in a Linear team (standalone, when an API key is set).
 *
 * ONE loop for the whole office: every LINEAR_POLL_INTERVAL_MS it reads the team's tickets
 * and hands the board it sees to taskBoard.ts (replaceTasks), which broadcasts it to every
 * office and to the TaskDispatcher. The dispatcher decides as before — a free agent whose
 * character's roles hold every label of the ticket, else a sleeping one woken on it, else a
 * character with no session launched on it — and every change it makes comes back here
 * (push): the ticket gets the character's nickname as a label of the Agent group and goes to
 * In Progress; its turn end moves it to Done, or to Blocked when it asked the user something;
 * an agent that leaves puts it back in Todo without its label.
 *
 * Nothing comes in from Linear (no webhook, nothing to open to the internet): the office
 * asks, and a ticket waits at most one poll for its character.
 *
 * A change made here is kept over what Linear says (`pending`) until a poll that started
 * after it was written: a poll that crossed the write must not undo a claim. A write that
 * fails is tried again at the next polls, then given up (Linear's state wins).
 */

import type { CharacterProfile } from '../../../../core/src/characterProfiles.js';
import type { LinearBoard, Task } from '../../../../core/src/messages.js';
import { cleanNickname, shortName } from '../../../../core/src/tasks.js';
import type { AgentStateStore } from '../../agentStateStore.js';
import { getCharacterProfiles } from '../../characterProfilesStore.js';
import {
  LINEAR_AGENT_LABEL_GROUP,
  LINEAR_APP_URL,
  LINEAR_BLOCKED_STATE_COLOR,
  LINEAR_BLOCKED_STATE_NAME,
  LINEAR_DONE_WINDOW,
  LINEAR_MAX_ISSUES,
  LINEAR_MAX_WRITE_ATTEMPTS,
  LINEAR_ORPHAN_GRACE_MS,
  LINEAR_POLL_INTERVAL_MS,
  LINEAR_SETUP_RETRY_MS,
  TICKET_COMMENTS_SHOWN,
} from '../../constants.js';
import {
  type RemoteTaskBoard,
  replaceTasks,
  type TicketComment,
  type TicketView,
} from '../taskBoard.js';
import {
  BOARD_QUERY,
  type BoardData,
  COMMENT_CREATE_MUTATION,
  type CommentCreateData,
  ISSUE_ARCHIVE_MUTATION,
  ISSUE_CREATE_MUTATION,
  ISSUE_UPDATE_MUTATION,
  type IssueArchiveData,
  type IssueCreateData,
  type IssueUpdateData,
  LABEL_CREATE_MUTATION,
  type LabelCreateData,
  type LinearIssue,
  type LinearLabel,
  type LinearRequest,
  STATE_CREATE_MUTATION,
  type StateCreateData,
  TEAM_SETUP_QUERY,
  TEAMS_QUERY,
  type TeamsData,
  type TeamSetupData,
  TICKET_QUERY,
  type TicketData,
} from './linearApi.js';
import {
  type BoardStates,
  findLabel,
  issueToTask,
  pickAgentGroup,
  pickStates,
  pickTeam,
  updateFor,
} from './linearTasks.js';

type Broadcast = (message: Record<string, unknown>) => void;

export interface LinearTaskBoardOptions {
  request: LinearRequest;
  /** The team's key or name; undefined = the workspace's only team. */
  team?: string;
  store: AgentStateStore;
  broadcast: Broadcast;
  profiles?: () => readonly CharacterProfile[];
  now?: () => number;
  pollIntervalMs?: number;
  orphanGraceMs?: number;
}

interface Setup {
  teamId: string;
  teamKey: string;
  /** The team's issues in Linear, when the workspace's address is known. */
  teamUrl?: string;
  states: BoardStates;
  agentGroup: LinearLabel;
  /** Every label the team's tickets may carry (the workspace's and the team's). */
  labels: LinearLabel[];
}

interface Pending {
  /** The task as the office wants it. */
  task: Task;
  /** When its write reached Linear; null while it hasn't. */
  settledAt: number | null;
  attempts: number;
}

const sameWork = (a: Task, b: Task) =>
  a.state === b.state && a.agentId === b.agentId && a.title === b.title && a.details === b.details;

export class LinearTaskBoard implements RemoteTaskBoard {
  private readonly request: LinearRequest;
  private readonly store: AgentStateStore;
  private readonly broadcast: Broadcast;
  private readonly profiles: () => readonly CharacterProfile[];
  private readonly now: () => number;
  private readonly pollIntervalMs: number;
  private readonly orphanGraceMs: number;
  private readonly startedAt: number;

  private setup: Setup | null = null;
  private setupBlockedUntil = 0;
  /** The team's tickets the last poll (or write) saw, by identifier. */
  private readonly issues = new Map<string, LinearIssue>();
  /** Tickets this office claimed, and the agent working each. */
  private readonly claims = new Map<string, number>();
  private readonly pending = new Map<string, Pending>();
  /** Each ticket's writes, one after another. */
  private readonly writes = new Map<string, Promise<void>>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private polling: Promise<void> | null = null;
  private pollAgain = false;
  private announced = false;
  private disposed = false;

  constructor(private readonly options: LinearTaskBoardOptions) {
    this.request = options.request;
    this.store = options.store;
    this.broadcast = options.broadcast;
    this.profiles = options.profiles ?? getCharacterProfiles;
    this.now = options.now ?? Date.now;
    this.pollIntervalMs = options.pollIntervalMs ?? LINEAR_POLL_INTERVAL_MS;
    this.orphanGraceMs = options.orphanGraceMs ?? LINEAR_ORPHAN_GRACE_MS;
    this.startedAt = this.now();
  }

  /** RemoteTaskBoard: the team the offices show, once it is set up. */
  describe(): LinearBoard | null {
    if (!this.setup) return null;
    return {
      team: this.setup.teamKey,
      ...(this.setup.teamUrl ? { url: this.setup.teamUrl } : {}),
    };
  }

  /** Start polling (the first poll at once). */
  start(): void {
    void this.refresh();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Poll now (coalesced with one already running), then every interval again. */
  refresh(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.polling) {
      this.pollAgain = true;
      return this.polling;
    }
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.polling = this.poll()
      .catch((err: unknown) => console.warn(`[Pixel Agents] Linear: ${message(err)}`))
      .finally(() => {
        this.polling = null;
        if (this.disposed) return;
        if (this.pollAgain) {
          this.pollAgain = false;
          void this.refresh();
          return;
        }
        this.timer = setTimeout(() => void this.refresh(), this.pollIntervalMs);
      });
    return this.polling;
  }

  // ── Setup ─────────────────────────────────────────────────

  /** The team, its states and the Agent group: read once, the missing ones created. */
  private async ensureSetup(): Promise<Setup | null> {
    if (this.setup) return this.setup;
    if (this.now() < this.setupBlockedUntil) return null;
    try {
      const { teams } = await this.request<TeamsData>(TEAMS_QUERY);
      const team = pickTeam(teams.nodes, this.options.team);
      if (typeof team === 'string') throw new Error(team);
      const data = await this.request<TeamSetupData>(TEAM_SETUP_QUERY, { teamId: team.id });
      if (!data.team) throw new Error(`team ${team.key} is not readable with this key`);
      const picked = pickStates(data.team.states.nodes, LINEAR_BLOCKED_STATE_NAME);
      if (!picked.waiting) picked.waiting = await this.createBlockedState(team.id);
      const missing = (Object.keys(picked) as (keyof typeof picked)[]).filter((k) => !picked[k]);
      if (missing.length > 0) {
        throw new Error(`team ${team.key} has no workflow state for: ${missing.join(', ')}`);
      }
      const labels = data.issueLabels.nodes;
      const agentGroup =
        pickAgentGroup(labels, team.id, LINEAR_AGENT_LABEL_GROUP) ??
        (await this.createLabel({
          name: LINEAR_AGENT_LABEL_GROUP,
          isGroup: true,
          teamId: team.id,
        }));
      if (!labels.some((l) => l.id === agentGroup.id)) labels.push(agentGroup);
      const urlKey = data.organization?.urlKey;
      this.setup = {
        teamId: team.id,
        teamKey: team.key,
        ...(urlKey
          ? {
              teamUrl: `${LINEAR_APP_URL}/${encodeURIComponent(urlKey)}/team/${encodeURIComponent(team.key)}/all`,
            }
          : {}),
        states: picked as BoardStates,
        agentGroup,
        labels,
      };
      console.log(
        `[Pixel Agents] Linear: the task board is team ${team.key} (${team.name}), read every ${Math.round(this.pollIntervalMs / 1000)} s`,
      );
      return this.setup;
    } catch (err) {
      this.setupBlockedUntil = this.now() + LINEAR_SETUP_RETRY_MS;
      console.error(
        `[Pixel Agents] Linear: could not set up the task board: ${message(err)} (trying again in ${LINEAR_SETUP_RETRY_MS / 1000} s)`,
      );
      return null;
    }
  }

  private async createBlockedState(teamId: string): Promise<string> {
    const data = await this.request<StateCreateData>(STATE_CREATE_MUTATION, {
      input: {
        teamId,
        name: LINEAR_BLOCKED_STATE_NAME,
        type: 'started',
        color: LINEAR_BLOCKED_STATE_COLOR,
        description: 'A Pixel Agents character is waiting for an answer.',
      },
    });
    const state = data.workflowStateCreate.workflowState;
    if (!state) throw new Error(`could not create the ${LINEAR_BLOCKED_STATE_NAME} state`);
    console.log(`[Pixel Agents] Linear: created the ${LINEAR_BLOCKED_STATE_NAME} state`);
    return state.id;
  }

  private async createLabel(input: Record<string, unknown>): Promise<LinearLabel> {
    const data = await this.request<LabelCreateData>(LABEL_CREATE_MUTATION, { input });
    const label = data.issueLabelCreate.issueLabel;
    if (!label) throw new Error(`could not create the label ${String(input.name)}`);
    this.setup?.labels.push(label);
    return label;
  }

  /** The Agent group's label for `nickname`, created the first time. */
  private async agentLabel(setup: Setup, nickname: string): Promise<string> {
    const want = nickname.toLowerCase();
    const found = setup.labels.find(
      (l) => l.parent?.id === setup.agentGroup.id && l.name.trim().toLowerCase() === want,
    );
    if (found) return found.id;
    const label = await this.createLabel({
      name: nickname,
      parentId: setup.agentGroup.id,
      ...(setup.agentGroup.team ? { teamId: setup.agentGroup.team.id } : {}),
    });
    return label.id;
  }

  // ── Who works what ────────────────────────────────────────

  /** The short name of the character an agent wears: the label that says it works a ticket. */
  private nicknameOf(agentId: number): string {
    const palette = this.store.get(agentId)?.palette;
    const profile = palette === undefined ? undefined : this.profiles()[palette];
    return shortName(profile, `Agent ${agentId}`);
  }

  /** The agent working ticket `ref`: the one this office handed it to, else a top-level
   *  agent wearing the character named `nickname`. */
  private agentFor(ref: string, nickname: string | undefined): number | undefined {
    const claimed = this.claims.get(ref);
    if (claimed !== undefined && this.store.has(claimed)) return claimed;
    const want = cleanNickname(nickname).toLowerCase();
    if (!want) return undefined;
    for (const id of this.store.keys()) {
      const agent = this.store.get(id);
      if (!agent || agent.leadAgentId !== undefined || agent.palette === undefined) continue;
      if (this.nicknameOf(id).toLowerCase() !== want) continue;
      this.claims.set(ref, id);
      return id;
    }
    return undefined;
  }

  // ── Reading ───────────────────────────────────────────────

  private async poll(): Promise<void> {
    const setup = await this.ensureSetup();
    if (!setup || this.disposed) return;
    const startedAt = this.now();
    const data = await this.request<BoardData>(BOARD_QUERY, {
      teamId: setup.teamId,
      since: LINEAR_DONE_WINDOW,
      first: LINEAR_MAX_ISSUES,
    });
    if (this.disposed) return;
    this.issues.clear();
    for (const issue of data.issues.nodes) this.issues.set(issue.identifier, issue);
    // A change written before this poll began is in what it read.
    for (const [ref, p] of this.pending) {
      if (p.settledAt !== null && p.settledAt < startedAt) this.pending.delete(ref);
    }
    const tasks = this.boardFrom(setup);
    this.releaseOrphans(tasks);
    // The first read is always sent: it tells the offices the board is Linear's.
    replaceTasks(this.broadcast, tasks, !this.announced);
    this.announced = true;
    // Writes that failed: once more, against what Linear says now.
    for (const [ref, p] of this.pending) {
      if (p.settledAt === null && !this.writes.has(ref)) this.write(ref);
    }
  }

  /** The board: the tickets the office works, with what it changed and Linear hasn't shown
   *  yet laid over them, oldest first. */
  private boardFrom(setup: Setup): Task[] {
    const ctx = {
      agentGroupId: setup.agentGroup.id,
      states: setup.states,
      claimed: (ref: string) => this.claims.has(ref),
      agentFor: (ref: string, nickname: string | undefined) => this.agentFor(ref, nickname),
    };
    const tasks: Task[] = [];
    for (const issue of this.issues.values()) {
      const pending = this.pending.get(issue.identifier);
      const task = pending ? { ...pending.task } : issueToTask(issue, ctx);
      if (!task) {
        this.claims.delete(issue.identifier);
        continue;
      }
      if (task.state === 'todo' && !pending) this.claims.delete(issue.identifier);
      tasks.push(task);
    }
    for (const ref of this.claims.keys()) if (!this.issues.has(ref)) this.claims.delete(ref);
    return tasks.sort((a, b) => a.createdAt - b.createdAt);
  }

  /** Tickets held by a character no agent in the office wears go back to Todo, without their
   *  label, once the office has been up long enough to have its agents back. */
  private releaseOrphans(tasks: Task[]): void {
    if (this.now() - this.startedAt < this.orphanGraceMs) return;
    for (const task of tasks) {
      if (task.state !== 'doing' && task.state !== 'waiting') continue;
      if (task.agentId !== undefined || this.pending.has(task.id)) continue;
      task.state = 'todo';
      task.updatedAt = this.now();
      console.log(`[Pixel Agents] Linear: ${task.id} goes back to Todo (its character left)`);
      this.want(task);
    }
  }

  // ── Writing ───────────────────────────────────────────────

  /** RemoteTaskBoard: the dispatcher's and the offices' changes, sent on to Linear. */
  push(before: readonly Task[], after: readonly Task[]): void {
    const old = new Map(before.map((t) => [t.id, t]));
    for (const task of after) {
      const prev = old.get(task.id);
      if (!prev || sameWork(prev, task) || !this.issues.has(task.id)) continue;
      this.want(task);
    }
  }

  /** Make `task` what the ticket should be, and write it. */
  private want(task: Task): void {
    if (task.agentId !== undefined) this.claims.set(task.id, task.agentId);
    else if (task.state === 'todo') this.claims.delete(task.id);
    this.pending.set(task.id, { task: { ...task }, settledAt: null, attempts: 0 });
    this.write(task.id);
  }

  /** Write ticket `ref`'s pending change (after any write already under way for it). */
  private write(ref: string): void {
    const run = async () => {
      const p = this.pending.get(ref);
      const setup = this.setup;
      const issue = this.issues.get(ref);
      if (!p || !setup || !issue || p.settledAt !== null) return;
      p.attempts++;
      try {
        const agentLabelId =
          p.task.agentId === undefined
            ? undefined
            : await this.agentLabel(setup, this.nicknameOf(p.task.agentId));
        const input = updateFor(issue, p.task, setup.states, setup.agentGroup.id, agentLabelId);
        if (input) {
          const data = await this.request<IssueUpdateData>(ISSUE_UPDATE_MUTATION, {
            id: issue.id,
            input,
          });
          if (!data.issueUpdate.success) throw new Error('Linear refused the update');
          if (data.issueUpdate.issue) this.issues.set(ref, data.issueUpdate.issue);
        }
        p.settledAt = this.now();
      } catch (err) {
        console.warn(`[Pixel Agents] Linear: could not update ${ref}: ${message(err)}`);
        if (p.attempts >= LINEAR_MAX_WRITE_ATTEMPTS && this.pending.get(ref) === p) {
          console.error(`[Pixel Agents] Linear: giving up on ${ref}; Linear's state wins`);
          this.pending.delete(ref);
        }
      }
    };
    const next = (this.writes.get(ref) ?? Promise.resolve()).then(run, run);
    this.writes.set(ref, next);
    void next.finally(() => {
      if (this.writes.get(ref) === next) this.writes.delete(ref);
    });
  }

  /** Every write under way, done (tests, shutdown). */
  async flush(): Promise<void> {
    while (this.writes.size > 0) await Promise.all([...this.writes.values()]);
  }

  /** RemoteTaskBoard: a new ticket in Todo, its role as a label (created when the team has
   *  none of that name). */
  async create(input: { title: string; details: string; role?: string }): Promise<Task | null> {
    const setup = await this.ensureSetup();
    if (!setup) return null;
    try {
      const labelIds: string[] = [];
      if (input.role) {
        const found = findLabel(setup.labels, input.role, setup.teamId, setup.agentGroup.id);
        labelIds.push(
          found?.id ?? (await this.createLabel({ name: input.role, teamId: setup.teamId })).id,
        );
      }
      const data = await this.request<IssueCreateData>(ISSUE_CREATE_MUTATION, {
        input: {
          teamId: setup.teamId,
          title: input.title,
          description: input.details,
          stateId: setup.states.todo,
          ...(labelIds.length > 0 ? { labelIds } : {}),
        },
      });
      const issue = data.issueCreate.issue;
      if (!data.issueCreate.success || !issue) throw new Error('Linear refused the ticket');
      console.log(`[Pixel Agents] Linear: created ${issue.identifier} "${issue.title}"`);
      void this.refresh();
      return issueToTask(issue, {
        agentGroupId: setup.agentGroup.id,
        states: setup.states,
        claimed: () => false,
        agentFor: () => undefined,
      });
    } catch (err) {
      console.error(`[Pixel Agents] Linear: could not create "${input.title}": ${message(err)}`);
      return null;
    }
  }

  /** RemoteTaskBoard: the ticket as Linear has it now (title, description, labels...) with
   *  its newest comments, oldest first; the column and agent stay the office's. */
  async ticket(ref: string): Promise<TicketView | null> {
    const setup = await this.ensureSetup();
    const known = this.issues.get(ref);
    if (!setup || !known) return null;
    try {
      const data = await this.request<TicketData>(TICKET_QUERY, {
        id: known.id,
        comments: TICKET_COMMENTS_SHOWN,
      });
      const issue = data.issue;
      if (!issue) return null;
      const fresh = issueToTask(issue, {
        agentGroupId: setup.agentGroup.id,
        states: setup.states,
        claimed: (r) => this.claims.has(r),
        agentFor: (r, nickname) => this.agentFor(r, nickname),
      });
      if (!fresh) return null;
      // What the office set and Linear may not show yet (a claim, a column) wins.
      const pending = this.pending.get(ref)?.task;
      const task: Task = pending
        ? {
            ...fresh,
            state: pending.state,
            ...(pending.agentId !== undefined ? { agentId: pending.agentId } : {}),
          }
        : fresh;
      const comments: TicketComment[] = issue.comments.nodes
        .map((c) => ({
          author: c.user?.name ?? 'Linear',
          body: c.body,
          createdAt: Date.parse(c.createdAt) || 0,
        }))
        .sort((a, b) => a.createdAt - b.createdAt);
      return { task, comments };
    } catch (err) {
      console.warn(`[Pixel Agents] Linear: could not read ${ref}: ${message(err)}`);
      return null;
    }
  }

  /** RemoteTaskBoard: a comment on the ticket, headed by the nickname of the character that
   *  wrote it (every comment is the API key's user's: the heading says which character).
   *  The comment's link ('' when Linear gave none), or null when it was not added. */
  async comment(ref: string, body: string, agentId: number): Promise<string | null> {
    const issue = this.issues.get(ref);
    if (!issue) return null;
    const nickname = this.nicknameOf(agentId);
    try {
      const data = await this.request<CommentCreateData>(COMMENT_CREATE_MUTATION, {
        input: { issueId: issue.id, body: `**${nickname}** (Pixel Agents)\n\n${body}` },
      });
      if (!data.commentCreate.success) throw new Error('Linear refused the comment');
      console.log(`[Pixel Agents] Linear: ${nickname} commented on ${ref}`);
      return data.commentCreate.comment?.url ?? '';
    } catch (err) {
      console.error(`[Pixel Agents] Linear: could not comment on ${ref}: ${message(err)}`);
      return null;
    }
  }

  /** RemoteTaskBoard: archive the ticket (Linear keeps it, out of the way). */
  async remove(ref: string): Promise<boolean> {
    const issue = this.issues.get(ref);
    if (!issue) return false;
    try {
      const data = await this.request<IssueArchiveData>(ISSUE_ARCHIVE_MUTATION, { id: issue.id });
      if (!data.issueArchive.success) throw new Error('Linear refused');
      this.issues.delete(ref);
      this.claims.delete(ref);
      this.pending.delete(ref);
      return true;
    } catch (err) {
      console.error(`[Pixel Agents] Linear: could not archive ${ref}: ${message(err)}`);
      void this.refresh();
      return false;
    }
  }
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
