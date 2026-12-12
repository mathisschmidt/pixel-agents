/**
 * The MCP servers as the office knows them (`mcpServersLoaded`, privileged offices only),
 * kept outside React like the skill library: the list, which furniture shows which server,
 * the last refusal, and the panel's open state. The office never changes its copy: it asks
 * (saveMcpServer, ...) and redraws from the answer.
 */

import { useSyncExternalStore } from 'react';

import type {
  McpHealthState,
  McpServer,
  McpServersLoaded,
  ServerMessage,
} from '../../../core/src/messages.js';

export interface McpState {
  servers: readonly McpServer[];
  /** A placed MCP_SERVER furniture's uid → the server it shows. */
  placed: Readonly<Record<string, string>>;
  canEditGlobal: boolean;
  /** Where the global servers live ("Claude Code"). */
  globalLabel: string;
  /** Whether the server sent the list (a read-only office never gets it). */
  loaded: boolean;
  /** The last refusal; `seq` rises with each. */
  rejection: { name: string; reason: string; seq: number } | null;
}

export interface McpPanelState {
  open: boolean;
  /** The furniture it was opened from (its link is set in the panel). */
  furnitureUid?: string;
  /** The server to show first. */
  name?: string;
}

let state: McpState = {
  servers: [],
  placed: {},
  canEditGlobal: false,
  globalLabel: 'Claude Code',
  loaded: false,
  rejection: null,
};
let panel: McpPanelState = { open: false };
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

/** Take an MCP message (useExtensionMessages). Returns whether it was one. */
export function handleMcpMessage(msg: ServerMessage): boolean {
  if (msg.type === 'mcpServersLoaded') {
    const loaded = msg as McpServersLoaded;
    state = {
      ...state,
      servers: loaded.servers,
      placed: loaded.placed,
      canEditGlobal: loaded.canEditGlobal,
      globalLabel: loaded.globalLabel ?? state.globalLabel,
      loaded: true,
    };
    notify();
    return true;
  }
  if (msg.type === 'mcpServerRejected') {
    state = {
      ...state,
      rejection: { name: msg.name, reason: msg.reason, seq: (state.rejection?.seq ?? 0) + 1 },
    };
    notify();
    return true;
  }
  return false;
}

export function openMcpPanel(options: { furnitureUid?: string; name?: string } = {}): void {
  panel = { open: true, ...options };
  notify();
}

export function closeMcpPanel(): void {
  panel = { open: false };
  notify();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useMcp(): McpState {
  return useSyncExternalStore(subscribe, () => state);
}

export function useMcpPanel(): McpPanelState {
  return useSyncExternalStore(subscribe, () => panel);
}

/** Watch the list outside React (the office's lights). Returns the unsubscribe. */
export function subscribeMcp(listener: (state: McpState) => void): () => void {
  const wrapped = () => listener(state);
  listeners.add(wrapped);
  return () => listeners.delete(wrapped);
}

/** Each linked furniture's light: how the server it shows is doing. */
export function mcpLights(current: McpState): Map<string, McpHealthState> {
  const byName = new Map(current.servers.map((s) => [s.name, s.health.state]));
  const lights = new Map<string, McpHealthState>();
  for (const [uid, name] of Object.entries(current.placed)) {
    const health = byName.get(name);
    if (health) lights.set(uid, health);
  }
  return lights;
}

/** A health as words: what the panel writes beside the light. */
export function healthText(server: McpServer): string {
  const { health } = server;
  switch (health.state) {
    case 'ok':
      return health.tools === undefined
        ? 'Answers'
        : `Answers · ${health.tools} ${health.tools === 1 ? 'tool' : 'tools'}`;
    case 'checking':
      return 'Checking…';
    case 'auth':
      return health.message ?? 'Wants a sign-in';
    case 'error':
      return health.message ? `Not answering: ${health.message}` : 'Not answering';
    default:
      return health.message ?? 'Not checked yet';
  }
}
