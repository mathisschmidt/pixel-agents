/**
 * The MCP panel: every MCP server the agents can use, each with its light, and where one is
 * created, changed, checked and given out. Opened by pressing an MCP_SERVER furniture (then
 * it also says which server that furniture shows) or from a character's Characteristics tab.
 *
 * A server is GLOBAL (the CLI's own user-scope servers: every session of it has them, inside
 * the office or not) or the office's, given to ROLES and CHARACTERS (passed at launch, on top
 * of the global ones). A new server is global. Nothing here changes the list itself: every
 * action is a message, and the panel redraws from the server's answer.
 */

import { type FormEvent, useEffect, useMemo, useState } from 'react';

import type { McpScope, McpServerConfig } from '../../../core/src/mcp.js';
import { mcpSummary, mcpTransportOf } from '../../../core/src/mcp.js';
import type { McpHealthState, McpServer } from '../../../core/src/messages.js';
import { cleanRoles, normalizeRole } from '../../../core/src/tasks.js';
import { useCast } from '../characters/castStore.js';
import { characterLabel } from '../characters/profiles.js';
import { ArmedButton } from '../characters/ui/ArmedButton.js';
import { CharacterMugShot } from '../components/CharacterMugShot.js';
import { Button } from '../components/ui/Button.js';
import { Modal } from '../components/ui/Modal.js';
import { CHARACTERS_VIEW_Z_INDEX, MCP_LIGHT_COLORS, MCP_PANEL_LIGHT_PX } from '../constants.js';
import { isBrowserRuntime } from '../runtime.js';
import { transport } from '../transport/index.js';
import { closeMcpPanel, healthText, useMcp, useMcpPanel } from './mcpStore.js';

const FIELD = 'text-sm py-2 px-4 bg-bg border-2 border-border rounded-none text-text';
const NEW = '+new';

type Kind = 'stdio' | 'http' | 'sse' | 'ws';

/** A status light, the furniture's in small: lit by how the server answered. */
export function McpLight({ state }: { state: McpHealthState | null }) {
  const color = state ? MCP_LIGHT_COLORS[state] : null;
  return (
    <span
      aria-hidden="true"
      className={`inline-block shrink-0 border-2 border-bg-dark ${state === 'checking' ? 'pixel-pulse' : ''}`}
      style={{
        width: MCP_PANEL_LIGHT_PX + 4,
        height: MCP_PANEL_LIGHT_PX + 4,
        backgroundColor: color?.light ?? 'transparent',
        outline: color?.glow ? `2px solid ${color.glow}` : undefined,
      }}
    />
  );
}

interface McpModalProps {
  /** A read-only office gets no list (configs may hold secrets) and changes nothing. */
  readOnly: boolean;
}

export function McpModal({ readOnly }: McpModalProps) {
  const panel = useMcpPanel();
  const mcp = useMcp();
  const [selected, setSelected] = useState<string>(NEW);
  // Opening: the server asked for, else the one the furniture shows, else the first.
  useEffect(() => {
    if (!panel.open) return;
    const linked = panel.furnitureUid ? mcp.placed[panel.furnitureUid] : undefined;
    setSelected(panel.name ?? linked ?? mcp.servers[0]?.name ?? NEW);
    // Only when it opens: the list changing under it must not move the selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [panel.open, panel.name, panel.furnitureUid]);
  const server = mcp.servers.find((s) => s.name === selected) ?? null;

  return (
    <Modal
      isOpen={panel.open}
      onClose={closeMcpPanel}
      title="MCP servers"
      className="w-[min(1040px,100%)]"
      zIndex={CHARACTERS_VIEW_Z_INDEX + 10}
    >
      <div data-testid="mcp" className="flex flex-col gap-8 px-10 pb-6">
        <p className="text-sm text-text-muted m-0">
          The tools your agents reach through MCP. A global server is {mcp.globalLabel}&apos;s own:
          every session has it, in the office or not. Give a server to roles or characters instead,
          and only their agents get it, when they start or wake. The servers {mcp.globalLabel}{' '}
          already has (your account&apos;s connectors, plugins) are listed too, read only.
        </p>
        {readOnly || !mcp.loaded ? (
          <p className="text-sm text-text-muted m-0">
            {readOnly
              ? 'A view-only office does not see the servers.'
              : isBrowserRuntime
                ? 'Loading…'
                : 'MCP servers are set up in the browser office (npx pixel-agents).'}
          </p>
        ) : (
          <>
            {panel.furnitureUid && (
              <FurnitureLink furnitureUid={panel.furnitureUid} onPick={setSelected} />
            )}
            <div className="flex gap-10 flex-wrap items-start">
              <ServerList selected={selected} onSelect={setSelected} />
              {server?.scope === 'external' ? (
                <ExternalServerView key={selected} server={server} />
              ) : (
                <ServerForm key={selected} server={server} onSaved={setSelected} />
              )}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

/** Which server the pressed furniture shows: its light follows that one. */
function FurnitureLink({
  furnitureUid,
  onPick,
}: {
  furnitureUid: string;
  onPick: (name: string) => void;
}) {
  const mcp = useMcp();
  const shown = mcp.placed[furnitureUid] ?? '';
  return (
    <label className="flex items-center gap-8 text-sm p-6 border-2 border-border bg-bg-dark">
      <span>This server in the office shows</span>
      <select
        className={FIELD}
        aria-label="Server this furniture shows"
        value={shown}
        onChange={(e) => {
          const name = e.target.value;
          transport.send({
            type: 'placeMcpServer',
            furnitureUid,
            ...(name ? { name } : {}),
          });
          if (name) onPick(name);
        }}
      >
        <option value="">Nothing (its light stays off)</option>
        {mcp.servers.map((s) => (
          <option key={s.name} value={s.name}>
            {s.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** A server the CLI already has beyond its user scope (an account connector, a plugin's, a
 *  project's): shown with its light, checked and placed, but changed only in the CLI. */
function ExternalServerView({ server }: { server: McpServer }) {
  const mcp = useMcp();
  return (
    <div
      data-testid="mcp-external"
      className="flex-1 min-w-[320px] flex flex-col gap-8 p-8 border-2 border-border bg-bg-dark"
    >
      <div className="flex items-center gap-8 text-sm">
        <McpLight state={server.health.state} />
        <span className="flex-1 min-w-0">{healthText(server)}</span>
        <Button
          type="button"
          size="sm"
          disabled={server.health.state === 'checking'}
          onClick={() => transport.send({ type: 'checkMcpServer', name: server.name })}
        >
          Check now
        </Button>
      </div>
      <p className="text-base m-0 break-all">{server.name}</p>
      <p className="text-xs text-text-muted m-0 break-all">{mcpSummary(server.config)}</p>
      <p className="text-sm text-text-muted m-0">
        {mcp.globalLabel} already has this server{server.source ? ` (${server.source})` : ''}, so
        every session it can reach has it. The office shows it and its light, and changes nothing
        about it: edit or remove it in {mcp.globalLabel} (<code>/mcp</code>
        {server.source === 'claude.ai' ? ', or in your claude.ai connectors' : ''}).
      </p>
    </div>
  );
}

function ServerList({
  selected,
  onSelect,
}: {
  selected: string;
  onSelect: (name: string) => void;
}) {
  const mcp = useMcp();
  const cast = useCast();
  const whoGets = (s: McpServer) => {
    if (s.scope === 'global') return 'Global';
    if (s.scope === 'external') return `${s.source ?? mcp.globalLabel} · read only`;
    const who = [
      ...s.roles,
      ...s.characters.map((id) => {
        const i = cast.profiles.findIndex((p) => p.id === id);
        return i >= 0 ? characterLabel(cast.profiles[i], i) : id;
      }),
    ];
    return who.length > 0 ? who.join(', ') : 'Nobody yet';
  };
  return (
    <ul
      aria-label="Servers"
      className="list-none m-0 p-0 flex flex-col gap-2 w-[280px] max-w-full max-h-[60vh] overflow-y-auto pixel-scrollbar"
    >
      <li>
        <Button
          size="sm"
          variant={selected === NEW ? 'active' : 'default'}
          className="w-full justify-start"
          onClick={() => onSelect(NEW)}
        >
          + New server
        </Button>
      </li>
      {mcp.servers.map((s) => (
        <li key={s.name}>
          <button
            type="button"
            aria-current={s.name === selected}
            title={healthText(s)}
            onClick={() => onSelect(s.name)}
            className={`w-full flex items-center gap-8 p-6 text-left border-2 rounded-none cursor-pointer ${
              s.name === selected
                ? 'border-accent-bright bg-active-bg'
                : 'border-transparent bg-bg-dark hover:border-border'
            }`}
          >
            <McpLight state={s.health.state} />
            <span className="flex flex-col min-w-0">
              <span className="text-base overflow-hidden text-ellipsis whitespace-nowrap">
                {s.name}
              </span>
              <span className="text-xs text-text-muted overflow-hidden text-ellipsis whitespace-nowrap">
                {whoGets(s)}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** `KEY=value` (or `Name: value`) lines as a map; blank lines and lines without one skipped. */
function parseLines(text: string, separator: '=' | ':'): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const at = line.indexOf(separator);
    if (at <= 0) continue;
    const key = line.slice(0, at).trim();
    if (key) out[key] = line.slice(at + 1).trim();
  }
  return out;
}

const mapLines = (map: Record<string, string> | undefined, separator: string) =>
  Object.entries(map ?? {})
    .map(([k, v]) => `${k}${separator}${v}`)
    .join('\n');

function ServerForm({
  server,
  onSaved,
}: {
  server: McpServer | null;
  onSaved: (name: string) => void;
}) {
  const mcp = useMcp();
  const cast = useCast();
  const config = server?.config;
  const [name, setName] = useState(server?.name ?? '');
  const [kind, setKind] = useState<Kind>(config ? mcpTransportOf(config) : 'stdio');
  const [command, setCommand] = useState(config?.command ?? '');
  const [args, setArgs] = useState((config?.args ?? []).join('\n'));
  const [env, setEnv] = useState(mapLines(config?.env, '='));
  const [url, setUrl] = useState(config?.url ?? '');
  const [headers, setHeaders] = useState(mapLines(config?.headers, ': '));
  // A new server is global; narrowing it comes after.
  const [scope, setScope] = useState<McpScope>(server?.scope ?? 'global');
  const [roles, setRoles] = useState<string[]>(server?.roles ?? []);
  const [characters, setCharacters] = useState<string[]>(server?.characters ?? []);
  const [sent, setSent] = useState<string | null>(null);

  // A save answered: the list now holds it (select it), or the refusal says why.
  const rejection = mcp.rejection;
  const [seenRejection] = useState(rejection?.seq ?? 0);
  const refused = sent !== null && rejection && rejection.seq > seenRejection ? rejection : null;
  useEffect(() => {
    if (sent === null || refused) return;
    const saved = mcp.servers.find((s) => s.name === sent);
    if (saved && saved.name !== server?.name) onSaved(saved.name);
  }, [mcp.servers, sent, refused, server?.name, onSaved]);

  const castRoles = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const p of cast.profiles) {
      for (const r of cleanRoles(p.roles)) byKey.set(normalizeRole(r), r);
    }
    for (const r of roles) byKey.set(normalizeRole(r), r);
    return [...byKey.values()];
  }, [cast.profiles, roles]);

  const built = (): McpServerConfig => {
    // Fields the panel doesn't show pass through untouched.
    const kept = { ...(config ?? {}) } as McpServerConfig;
    for (const key of ['type', 'command', 'args', 'env', 'url', 'headers'] as const)
      delete kept[key];
    if (kind === 'stdio') {
      const argList = args
        .split('\n')
        .map((a) => a.trim())
        .filter(Boolean);
      const envMap = parseLines(env, '=');
      return {
        ...kept,
        command: command.trim(),
        ...(argList.length > 0 ? { args: argList } : {}),
        ...(Object.keys(envMap).length > 0 ? { env: envMap } : {}),
      };
    }
    const headerMap = parseLines(headers, ':');
    return {
      ...kept,
      type: kind,
      url: url.trim(),
      ...(Object.keys(headerMap).length > 0 ? { headers: headerMap } : {}),
    };
  };

  const save = (e?: FormEvent) => {
    e?.preventDefault();
    const trimmed = name.trim();
    setSent(trimmed);
    transport.send({
      type: 'saveMcpServer',
      name: trimmed,
      ...(server ? { previousName: server.name } : {}),
      config: built(),
      scope,
      ...(scope === 'office' ? { roles, characters } : {}),
    });
  };

  const toggle = (list: string[], value: string, set: (next: string[]) => void) =>
    set(list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

  const becomesGlobal = scope === 'global' && server?.scope !== 'global';
  const canSave =
    name.trim() !== '' && (kind === 'stdio' ? command.trim() !== '' : url.trim() !== '');

  return (
    <form
      onSubmit={save}
      data-testid="mcp-form"
      className="flex-1 min-w-[320px] flex flex-col gap-8 p-8 border-2 border-border bg-bg-dark"
    >
      {server && (
        <div className="flex items-center gap-8 text-sm">
          <McpLight state={server.health.state} />
          <span className="flex-1 min-w-0">{healthText(server)}</span>
          <Button
            type="button"
            size="sm"
            disabled={server.health.state === 'checking'}
            onClick={() => transport.send({ type: 'checkMcpServer', name: server.name })}
          >
            Check now
          </Button>
        </div>
      )}
      <label className="flex flex-col gap-2 text-sm">
        Name
        <input
          className={FIELD}
          value={name}
          maxLength={64}
          placeholder="github, figma, my-db…"
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <div className="flex gap-2 flex-wrap" role="group" aria-label="Kind">
        {(
          [
            ['stdio', 'Local (a command)'],
            ['http', 'Remote (HTTP)'],
            ['sse', 'Remote (SSE)'],
            ...(kind === 'ws' ? ([['ws', 'Remote (WebSocket)']] as const) : []),
          ] as const
        ).map(([k, label]) => (
          <Button
            key={k}
            type="button"
            size="sm"
            variant={kind === k ? 'active' : 'ghost'}
            aria-pressed={kind === k}
            onClick={() => setKind(k)}
          >
            {label}
          </Button>
        ))}
      </div>
      {kind === 'stdio' ? (
        <>
          <label className="flex flex-col gap-2 text-sm">
            Command
            <input
              className={FIELD}
              value={command}
              placeholder="npx"
              onChange={(e) => setCommand(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-2 text-sm">
            Arguments, one a line
            <textarea
              className={`${FIELD} min-h-[60px]`}
              value={args}
              placeholder={'-y\n@modelcontextprotocol/server-github'}
              onChange={(e) => setArgs(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-2 text-sm">
            Environment, KEY=value a line
            <textarea
              className={`${FIELD} min-h-[44px]`}
              value={env}
              placeholder="GITHUB_TOKEN=${GITHUB_TOKEN}"
              onChange={(e) => setEnv(e.target.value)}
            />
          </label>
        </>
      ) : (
        <>
          <label className="flex flex-col gap-2 text-sm">
            URL
            <input
              className={FIELD}
              value={url}
              placeholder="https://mcp.example.com/mcp"
              onChange={(e) => setUrl(e.target.value)}
            />
          </label>
          <label className="flex flex-col gap-2 text-sm">
            Headers, Name: value a line
            <textarea
              className={`${FIELD} min-h-[44px]`}
              value={headers}
              placeholder="Authorization: Bearer ${API_TOKEN}"
              onChange={(e) => setHeaders(e.target.value)}
            />
          </label>
        </>
      )}

      <fieldset className="flex flex-col gap-6 m-0 p-6 border-2 border-border">
        <legend className="text-sm px-2">Who gets it</legend>
        <label className="flex items-start gap-6 text-sm cursor-pointer">
          <input
            type="radio"
            checked={scope === 'global'}
            disabled={!mcp.canEditGlobal}
            onChange={() => setScope('global')}
          />
          <span>
            Everyone: global, in {mcp.globalLabel} itself. Every session has it, even one you open
            outside the office.
          </span>
        </label>
        <label className="flex items-start gap-6 text-sm cursor-pointer">
          <input type="radio" checked={scope === 'office'} onChange={() => setScope('office')} />
          <span>Only these roles and characters (passed when their agents start or wake)</span>
        </label>
        {scope === 'office' && (
          <>
            <div className="flex flex-wrap gap-4" aria-label="Roles">
              {castRoles.length === 0 && (
                <span className="text-xs text-text-muted">
                  No role yet: give characters roles in their Characteristics tab.
                </span>
              )}
              {castRoles.map((r) => (
                <Button
                  key={r}
                  type="button"
                  size="sm"
                  variant={roles.includes(r) ? 'active' : 'ghost'}
                  aria-pressed={roles.includes(r)}
                  onClick={() => toggle(roles, r, setRoles)}
                >
                  {r}
                </Button>
              ))}
            </div>
            <div className="flex flex-wrap gap-4" aria-label="Characters">
              {cast.profiles.map((p, i) =>
                p.id ? (
                  <button
                    key={p.id}
                    type="button"
                    aria-pressed={characters.includes(p.id)}
                    title={characterLabel(p, i)}
                    onClick={() => toggle(characters, p.id!, setCharacters)}
                    className={`flex flex-col items-center gap-2 p-2 border-2 rounded-none cursor-pointer bg-bg ${
                      characters.includes(p.id) ? 'border-accent-bright' : 'border-transparent'
                    }`}
                  >
                    <CharacterMugShot palette={i} repeat={0} />
                    <span className="text-2xs text-text-muted max-w-[7ch] overflow-hidden text-ellipsis whitespace-nowrap">
                      {characterLabel(p, i)}
                    </span>
                  </button>
                ) : null,
              )}
            </div>
          </>
        )}
        {becomesGlobal && (
          <p className="text-xs text-text-muted m-0">
            Saving writes it to {mcp.globalLabel}&apos;s own settings (user scope, with its own
            command): your other Claude sessions get it too.
          </p>
        )}
      </fieldset>

      {refused && <p className="text-sm text-danger m-0">{refused.reason}</p>}
      {config && <p className="text-xs text-text-muted m-0 break-all">{mcpSummary(config)}</p>}
      <div className="flex gap-4 justify-end flex-wrap">
        {server && (
          <ArmedButton
            as={Button}
            label="Delete"
            confirmLabel="Click to confirm"
            onConfirm={() => transport.send({ type: 'removeMcpServer', name: server.name })}
          />
        )}
        <Button type="submit" variant={canSave ? 'accent' : 'disabled'} disabled={!canSave}>
          {server ? 'Save' : 'Add server'}
        </Button>
      </div>
    </form>
  );
}
