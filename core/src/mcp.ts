/**
 * MCP servers the agents use: what a valid one is, and who gets which.
 *
 * Two kinds, by who keeps them:
 * - GLOBAL: the CLI's own user-scope servers (Claude Code: `claude mcp add --scope user`,
 *   kept in ~/.claude.json). Every session of the CLI has them, inside the office or not;
 *   the office passes nothing.
 * - OFFICE: kept by the office (mcp-servers.json) and given to roles and characters; an agent
 *   gets, when it starts or wakes, those of its character and of any of its character's
 *   roles, passed at launch on top of the global ones.
 *
 * A new server is global; it is narrowed to roles or characters afterwards.
 *
 * Pure (no DOM, no Node): the server validates and applies these, the webview shows them.
 */

import { isRecord } from './isRecord.js';
import type { McpScope, McpServerConfig } from './messages.js';
import { cleanRoles, normalizeRole } from './tasks.js';

export type { McpScope, McpServerConfig };

/** A server's name: what the CLI accepts (letters, digits, '-' and '_'). */
export const MCP_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
/** Names the CLI keeps for its own servers. */
export const RESERVED_MCP_NAMES: readonly string[] = [
  'workspace',
  'claude-in-chrome',
  'computer-use',
];
/** Upper bound on the office's servers. */
export const MAX_OFFICE_MCPS = 100;
/** How a server is reached. */
export const MCP_TRANSPORTS = ['stdio', 'http', 'sse', 'ws'] as const;
export type McpTransport = (typeof MCP_TRANSPORTS)[number];

/** An office server: its config, and who gets it. */
export interface OfficeMcp {
  name: string;
  config: McpServerConfig;
  /** Roles whose characters get it (as the user wrote them). */
  roles: string[];
  /** Characters (permanent ids) that get it. */
  characters: string[];
}

/** Why a name can't be a server's, or null when it can. */
export function mcpNameProblem(name: string): string | null {
  if (!MCP_NAME_RE.test(name)) return 'Use letters, digits, - and _ only (up to 64).';
  if (RESERVED_MCP_NAMES.includes(name)) return `“${name}” is kept by the CLI for its own server.`;
  return null;
}

/** How `config` is reached: its `type`, else stdio (the CLI reads an entry without one so). */
export function mcpTransportOf(config: McpServerConfig): McpTransport {
  const type = config.type === 'streamable-http' ? 'http' : config.type;
  return (MCP_TRANSPORTS as readonly string[]).includes(type ?? '')
    ? (type as McpTransport)
    : 'stdio';
}

const stringMap = (value: unknown): Record<string, string> | undefined => {
  if (!isRecord(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value)) if (typeof v === 'string' && k) out[k] = v;
  return out;
};

/**
 * A server's config from a loose value, or null when it is not one: a local server needs a
 * command, a remote one an http(s)/ws(s) URL. Fields the office doesn't name are kept (the
 * CLI's own, passed through untouched); the ones it names are cleaned.
 */
export function parseMcpConfig(value: unknown): McpServerConfig | null {
  if (!isRecord(value)) return null;
  const config: McpServerConfig = { ...(value as McpServerConfig) };
  const transport = mcpTransportOf(config);
  if (transport === 'stdio') {
    const command = typeof value.command === 'string' ? value.command.trim() : '';
    if (!command) return null;
    config.command = command;
    const args = Array.isArray(value.args)
      ? value.args.filter((a): a is string => typeof a === 'string')
      : [];
    if (args.length > 0) config.args = args;
    else delete config.args;
    const env = stringMap(value.env);
    if (env && Object.keys(env).length > 0) config.env = env;
    else delete config.env;
    delete config.url;
    delete config.headers;
    if (value.type !== undefined) config.type = 'stdio';
    return config;
  }
  const url = typeof value.url === 'string' ? value.url.trim() : '';
  const scheme = transport === 'ws' ? /^wss?:\/\//i : /^https?:\/\//i;
  if (!scheme.test(url)) return null;
  config.type = transport;
  config.url = url;
  const headers = stringMap(value.headers);
  if (headers && Object.keys(headers).length > 0) config.headers = headers;
  else delete config.headers;
  delete config.command;
  delete config.args;
  delete config.env;
  return config;
}

/** The office's servers from a loose value (mcp-servers.json): bad entries and repeated names
 *  are dropped. */
export function parseOfficeMcps(value: unknown): OfficeMcp[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const out: OfficeMcp[] = [];
  for (const entry of value.slice(0, MAX_OFFICE_MCPS)) {
    if (!isRecord(entry) || typeof entry.name !== 'string') continue;
    if (mcpNameProblem(entry.name) || seen.has(entry.name)) continue;
    const config = parseMcpConfig(entry.config);
    if (!config) continue;
    seen.add(entry.name);
    out.push({
      name: entry.name,
      config,
      roles: cleanRoles(entry.roles),
      characters: Array.isArray(entry.characters)
        ? [...new Set(entry.characters.filter((c): c is string => typeof c === 'string'))]
        : [],
    });
  }
  return out;
}

/** The office servers an agent wearing `character` gets: those given to the character, or to
 *  any of its roles. */
export function officeMcpsFor(
  servers: readonly OfficeMcp[],
  character: { id?: string; roles?: readonly string[] } | undefined,
): OfficeMcp[] {
  if (!character) return [];
  const roles = new Set(cleanRoles(character.roles).map(normalizeRole));
  return servers.filter(
    (s) =>
      (character.id !== undefined && s.characters.includes(character.id)) ||
      s.roles.some((r) => roles.has(normalizeRole(r))),
  );
}

/** The CLI's config file for `servers` (Claude Code: the `--mcp-config` JSON). */
export function mcpConfigFile(servers: readonly OfficeMcp[]): {
  mcpServers: Record<string, McpServerConfig>;
} {
  return { mcpServers: Object.fromEntries(servers.map((s) => [s.name, s.config])) };
}

/** A one-line summary of how a server is reached (a command line, or its URL). */
export function mcpSummary(config: McpServerConfig): string {
  if (mcpTransportOf(config) !== 'stdio') return config.url ?? '';
  return [config.command ?? '', ...(config.args ?? [])].join(' ').trim();
}
