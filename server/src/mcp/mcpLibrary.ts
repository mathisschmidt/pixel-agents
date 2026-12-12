/**
 * The office's MCP servers, as the MCP panel lists and changes them (standalone).
 *
 * GLOBAL servers are the CLI's own user-scope servers (`UserMcpRegistry`, Claude Code: kept
 * in ~/.claude.json and written only through `claude mcp add-json / remove --scope user`):
 * every session of the CLI has them, in the office or outside it. OFFICE servers are kept in
 * mcp-servers.json (officeMcps.ts) and given to roles and characters: a launch passes them
 * (mcpBundleFor). A new server is global; saving it with the office scope narrows it (it
 * leaves the CLI's user scope), saving it global again puts it back.
 *
 * EXTERNAL servers are what the CLI already has beyond its user scope (Claude Code: the
 * account's claude.ai connectors, plugins' servers, a project's): read only, listed with the
 * light the CLI itself reports (the office can't sign in for them, so it doesn't probe them),
 * placeable on a furniture, refreshed with `claude mcp list` (slow, so never on a request).
 *
 * Health lives here, in memory: a check (mcpProbe.ts) runs on demand, after every save, when
 * a furniture is linked to a server, and for the servers placed in the office a while after
 * start and then every MCP_RECHECK_INTERVAL_MS. Every change and every check is broadcast as
 * the whole `mcpServersLoaded` (privileged offices only: configs may hold secrets).
 */

import { isRecord } from '../../../core/src/isRecord.js';
import {
  mcpNameProblem,
  type McpScope,
  type McpServerConfig,
  type OfficeMcp,
  parseMcpConfig,
} from '../../../core/src/mcp.js';
import type { McpHealth, McpServer, McpServersLoaded } from '../../../core/src/messages.js';
import type { ExternalMcp, UserMcpRegistry } from '../../../core/src/provider.js';
import { cleanRoles } from '../../../core/src/tasks.js';
import { MCP_FIRST_CHECK_DELAY_MS, MCP_RECHECK_INTERVAL_MS } from '../constants.js';
import { type McpProbeResult, probeMcp } from './mcpProbe.js';
import { readOfficeMcps, writeOfficeMcps } from './officeMcps.js';

export interface McpLibraryDeps {
  /** The CLI's own user-scope servers; absent: no global servers on this host. */
  registry?: UserMcpRegistry;
  broadcast: (message: McpServersLoaded) => void;
  probe?: (config: McpServerConfig) => Promise<McpProbeResult>;
  recheckMs?: number;
  firstCheckMs?: number;
}

/** A save as an office sends it (unvalidated). */
export interface McpSaveRequest {
  name?: unknown;
  previousName?: unknown;
  config?: unknown;
  scope?: unknown;
  roles?: unknown;
  characters?: unknown;
}

const UNCHECKED: McpHealth = { state: 'unknown' };

export class McpLibrary {
  private readonly health = new Map<string, McpHealth>();
  private readonly checking = new Set<string>();
  /** Saves and removals one at a time: each reads, changes and writes both places. */
  private queue: Promise<unknown> = Promise.resolve();
  private firstTimer: ReturnType<typeof setTimeout> | null = null;
  private recheckTimer: ReturnType<typeof setInterval> | null = null;
  private disposed = false;
  /** The CLI's other servers, as its last listing found them. */
  private externals: ExternalMcp[] = [];
  private externalCheckedAt = 0;
  private refreshing: Promise<void> | null = null;

  constructor(private readonly deps: McpLibraryDeps) {}

  /** Check the placed servers a while after start, then every so often. */
  start(): void {
    // The CLI's other servers are listed at once (nothing placed yet to wait for).
    void this.refreshExternal();
    this.firstTimer = setTimeout(
      () => void this.checkPlaced(),
      this.deps.firstCheckMs ?? MCP_FIRST_CHECK_DELAY_MS,
    );
    this.recheckTimer = setInterval(
      () => void this.checkPlaced(),
      this.deps.recheckMs ?? MCP_RECHECK_INTERVAL_MS,
    );
  }

  dispose(): void {
    this.disposed = true;
    if (this.firstTimer) clearTimeout(this.firstTimer);
    if (this.recheckTimer) clearInterval(this.recheckTimer);
  }

  /** The CLI's user-scope servers, by name (configs as the CLI keeps them). */
  private globals(): Map<string, McpServerConfig> {
    const out = new Map<string, McpServerConfig>();
    for (const [name, raw] of Object.entries(this.deps.registry?.list() ?? {})) {
      const config = parseMcpConfig(raw) ?? (isRecord(raw) ? (raw as McpServerConfig) : null);
      if (config) out.set(name, config);
    }
    return out;
  }

  /** Every server, global and office, by name. */
  servers(): McpServer[] {
    const healthOf = (name: string) => this.health.get(name) ?? UNCHECKED;
    const global: McpServer[] = [...this.globals()].map(([name, config]) => ({
      name,
      scope: 'global',
      config,
      roles: [],
      characters: [],
      health: healthOf(name),
    }));
    const office: McpServer[] = readOfficeMcps().servers.map((s) => ({
      ...s,
      scope: 'office',
      health: healthOf(s.name),
    }));
    const external: McpServer[] = this.externals.map((s) => ({
      name: s.name,
      scope: 'external',
      source: s.source,
      config: s.config as McpServerConfig,
      roles: [],
      characters: [],
      health:
        this.health.get(s.name)?.state === 'checking'
          ? this.health.get(s.name)!
          : {
              state: s.health,
              ...(s.message ? { message: s.message } : {}),
              ...(this.externalCheckedAt ? { checkedAt: this.externalCheckedAt } : {}),
            },
    }));
    return [...global, ...office, ...external].sort((a, b) => a.name.localeCompare(b.name));
  }

  message(): McpServersLoaded {
    return {
      type: 'mcpServersLoaded',
      servers: this.servers(),
      placed: readOfficeMcps().placed,
      canEditGlobal: this.deps.registry !== undefined,
      ...(this.deps.registry ? { globalLabel: this.deps.registry.label } : {}),
    };
  }

  private isExternal(name: string): boolean {
    return this.externals.some((s) => s.name === name);
  }

  /** List the CLI's other servers again (one listing at a time); a failed listing keeps the
   *  last one. */
  refreshExternal(): Promise<void> {
    const list = this.deps.registry?.listExternal;
    if (!list) return Promise.resolve();
    this.refreshing ??= (async () => {
      try {
        this.externals = await list.call(this.deps.registry);
        this.externalCheckedAt = Date.now();
      } catch (err) {
        console.warn("[Pixel Agents] Could not list the CLI's other MCP servers:", err);
      } finally {
        this.refreshing = null;
        for (const [name, h] of this.health) {
          if (h.state === 'checking' && this.isExternal(name)) this.health.delete(name);
        }
        this.announce();
      }
    })();
    return this.refreshing;
  }

  private announce(): void {
    if (!this.disposed) this.deps.broadcast(this.message());
  }

  /** Run `job` after the saves before it. */
  private serially<T>(job: () => Promise<T>): Promise<T> {
    const next = this.queue.then(job, job);
    this.queue = next.catch(() => {});
    return next;
  }

  /** Save a server (see the file comment). Null when it saved, else why not. */
  save(request: McpSaveRequest): Promise<string | null> {
    return this.serially(async () => {
      const name = typeof request.name === 'string' ? request.name.trim() : '';
      const problem = mcpNameProblem(name);
      if (problem) return problem;
      const config = parseMcpConfig(request.config);
      if (!config) return 'A local server needs a command; a remote one an http(s) or ws(s) URL.';
      const scope: McpScope = request.scope === 'office' ? 'office' : 'global';
      if (typeof request.previousName === 'string' && this.isExternal(request.previousName)) {
        return `“${request.previousName}” belongs to ${this.deps.registry?.label ?? 'the CLI'} itself: change it there.`;
      }
      // No previous name: a new server. Else the one called so (renamed when it differs).
      const isNew = typeof request.previousName !== 'string' || !request.previousName;
      const previous = isNew ? name : (request.previousName as string);
      const globals = this.globals();
      const file = readOfficeMcps();
      const wasGlobal = !isNew && globals.has(previous);
      const wasOffice = !isNew && file.servers.some((s) => s.name === previous);
      const taken = (n: string) =>
        globals.has(n) || this.isExternal(n) || file.servers.some((s) => s.name === n);
      if ((isNew || name !== previous) && taken(name)) {
        return `A server is already called “${name}”.`;
      }
      const registry = this.deps.registry;
      try {
        if (scope === 'global') {
          if (!registry) return 'This host has no global servers.';
          // The CLI refuses a name it has: the old entry goes first, and comes back on failure.
          if (wasGlobal) await registry.remove(previous);
          try {
            await registry.add(name, config as Record<string, unknown>);
          } catch (err) {
            if (wasGlobal) {
              await registry
                .add(previous, globals.get(previous) as Record<string, unknown>)
                .catch(() => {});
            }
            throw err;
          }
          if (wasOffice) file.servers = file.servers.filter((s) => s.name !== previous);
        } else {
          const entry: OfficeMcp = {
            name,
            config,
            roles: cleanRoles(request.roles),
            characters: Array.isArray(request.characters)
              ? [...new Set(request.characters.filter((c): c is string => typeof c === 'string'))]
              : [],
          };
          const at = file.servers.findIndex((s) => s.name === previous);
          if (at >= 0) file.servers[at] = entry;
          else file.servers.push(entry);
        }
        renameLinks(file.placed, previous, name);
        writeOfficeMcps(file);
        // Narrowed: it leaves the CLI's own servers once the office holds it (or the office
        // lets go of it again, never holding it twice).
        if (scope === 'office' && wasGlobal && registry) {
          try {
            await registry.remove(previous);
          } catch (err) {
            writeOfficeMcps({ ...file, servers: file.servers.filter((s) => s.name !== name) });
            throw err;
          }
        }
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      } finally {
        this.announce();
      }
      if (previous !== name) this.health.delete(previous);
      void this.check(name);
      return null;
    });
  }

  /** Delete a server (a global one leaves the CLI's user scope). Null, else why not. */
  remove(name: string): Promise<string | null> {
    return this.serially(async () => {
      if (this.isExternal(name)) {
        return `“${name}” belongs to ${this.deps.registry?.label ?? 'the CLI'} itself: remove it there.`;
      }
      const file = readOfficeMcps();
      try {
        if (this.globals().has(name)) {
          if (!this.deps.registry) return 'This host has no global servers.';
          await this.deps.registry.remove(name);
        }
        file.servers = file.servers.filter((s) => s.name !== name);
        renameLinks(file.placed, name, null);
        writeOfficeMcps(file);
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      } finally {
        this.health.delete(name);
        this.announce();
      }
      return null;
    });
  }

  /** Link a placed MCP_SERVER furniture to the server it shows (none: unlink); it is checked. */
  place(furnitureUid: string, name: string | undefined): string | null {
    if (!furnitureUid) return 'No furniture.';
    const file = readOfficeMcps();
    if (name) {
      if (!this.servers().some((s) => s.name === name)) return `No server is called “${name}”.`;
      file.placed[furnitureUid] = name;
    } else {
      delete file.placed[furnitureUid];
    }
    try {
      writeOfficeMcps(file);
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
    this.announce();
    if (name) void this.check(name);
    return null;
  }

  /** Check one server: `checking` at once, its result when it comes. */
  async check(name: string): Promise<void> {
    if (this.checking.has(name)) return;
    if (this.isExternal(name)) {
      // The CLI answers for these: ask it again (one listing checks them all).
      this.health.set(name, { state: 'checking' });
      this.announce();
      await this.refreshExternal();
      return;
    }
    const server = this.servers().find((s) => s.name === name);
    if (!server) return;
    this.checking.add(name);
    this.health.set(name, { ...this.health.get(name), state: 'checking' });
    this.announce();
    try {
      const result = await (this.deps.probe ?? probeMcp)(server.config);
      if (this.servers().some((s) => s.name === name)) {
        this.health.set(name, { ...result, checkedAt: Date.now() });
      }
    } finally {
      this.checking.delete(name);
      this.announce();
    }
  }

  /** Check every server a furniture shows, one after another. */
  async checkPlaced(): Promise<void> {
    const names = [...new Set(Object.values(readOfficeMcps().placed))];
    // One listing answers for every external server placed.
    if (names.some((n) => this.isExternal(n))) await this.refreshExternal();
    for (const name of names) {
      if (this.disposed) return;
      if (!this.isExternal(name)) await this.check(name);
    }
  }
}

/** Furniture showing `from` show `to` instead (null: unlinked). */
function renameLinks(placed: Record<string, string>, from: string, to: string | null): void {
  for (const [uid, name] of Object.entries(placed)) {
    if (name !== from) continue;
    if (to) placed[uid] = to;
    else delete placed[uid];
  }
}

/** The office's MCP messages. True when `msg` was one; a refusal goes to `reply`. */
export function handleMcpClientMessage(
  msg: Record<string, unknown>,
  library: McpLibrary,
  reply: (message: Record<string, unknown>) => void,
): boolean {
  const name = typeof msg.name === 'string' ? msg.name : '';
  const refuse = (reason: string | null) => {
    if (reason) reply({ type: 'mcpServerRejected', name, reason });
  };
  switch (msg.type) {
    case 'saveMcpServer':
      void library.save(msg).then(refuse);
      return true;
    case 'removeMcpServer':
      void library.remove(name).then(refuse);
      return true;
    case 'checkMcpServer':
      void library.check(name);
      return true;
    case 'placeMcpServer':
      refuse(
        library.place(
          typeof msg.furnitureUid === 'string' ? msg.furnitureUid : '',
          name || undefined,
        ),
      );
      return true;
    default:
      return false;
  }
}
