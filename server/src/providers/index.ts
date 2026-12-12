/**
 * Provider registry: re-exports all bundled providers.
 *
 * Adding a new CLI provider:
 *   1. Create `server/src/providers/hook/<cli>/<cli>.ts` implementing HookProvider.
 *      (File-based and stream-based provider types will land when the first such
 *       provider ships.)
 *   2. Add an export line below.
 *
 * The adapter (VS Code extension, standalone CLI, etc.) imports from here rather
 * than reaching into each provider directory directly.
 */

import type { HookProvider } from '../../../core/src/provider.js';
import { claudeProvider } from './hook/claude/claude.js';
import { copilotProvider } from './hook/copilot/copilot.js';

export { claudeProvider, copilotProvider };
export { copyHookScript } from './hook/claude/claudeHookInstaller.js';

/** Every bundled hook provider, in registration order. The consent gate loops
 *  over this at the webviewReady handshake (one ask per provider that needs
 *  one) and `hooksConsentResponse` resolves its provider id against it. */
const registry: HookProvider[] = [claudeProvider];
export const hookProviders: readonly HookProvider[] = registry;

/** Every CLI the office can run its agents on (one at a time: `--provider`). */
export const bundledProviderIds: readonly string[] = [claudeProvider, copilotProvider].map(
  (p) => p.id,
);

/**
 * Run the office on the bundled provider `id` instead of Claude Code (startup, standalone only):
 * the registry then holds that one provider, so the consent ask, the launches and the hook route
 * all concern it alone. shortcut: one CLI per server process, since the runtime has one provider;
 * upgrade when two CLIs have to share an office.
 */
export function selectHookProvider(id: string): HookProvider | undefined {
  const chosen = [claudeProvider, copilotProvider].find((p) => p.id === id);
  if (chosen) registry.splice(0, registry.length, chosen);
  return chosen;
}

/** The provider the office launches its agents with. */
export function launchProvider(): HookProvider {
  return registry[0];
}

/** Resolve a wire-supplied provider id, or undefined for an unknown one —
 *  the caller writes nothing on undefined (fail-closed, like a junk choice). */
export function hookProviderById(id: unknown): HookProvider | undefined {
  return typeof id === 'string' ? hookProviders.find((p) => p.id === id) : undefined;
}
