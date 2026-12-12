/** The consent terms for Copilot CLI's hooks (the same gate, the same three facts as Claude's). */

import { COPILOT_HOOK_EVENTS, COPILOT_HOOKS_FILE_NAME } from './constants.js';

export const COPILOT_CONSENT_HEADLINE = 'One more thing: hooks!';

export const COPILOT_CONSENT_DISCLOSURE = [
  `To bring your agents to life in real time, Pixel Agents adds hooks for ` +
    `${COPILOT_HOOK_EVENTS.length} GitHub Copilot CLI events in a file of its own, ` +
    `~/.copilot/hooks/${COPILOT_HOOKS_FILE_NAME}. Your own hooks and settings are not touched.`,
  'Copilot CLI will send those events - including tool names and tool arguments - to a Pixel Agents ' +
    'server on this machine. Everything stays local - the server listens only on 127.0.0.1 - unless ' +
    'you explicitly start it with --host to expose it on your network.',
  'You can remove the hooks at any time from Settings → Instant Detection (Hooks).',
].join('\n\n');
