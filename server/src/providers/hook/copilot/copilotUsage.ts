/**
 * The office's usage bar for Copilot: the plan's monthly quota, asked of the CLI itself
 * (`account.getQuota` over `copilot --headless --stdio`, what its SDK uses). The query starts
 * no session and costs no credits. Nothing of Copilot's is written: turning the bar on only
 * leaves a marker in the office's own data folder.
 */
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';

import { isRecord } from '../../../../../core/src/isRecord.js';
import type { ReportedUsage, UsageBridge } from '../../../../../core/src/provider.js';
import { dataPath } from '../../../dataDir.js';

const MARKER_FILE = 'copilot-usage-bar';
const QUOTA_TIMEOUT_MS = 30_000;
/** The plan's budget, by preference: paid plans meter premium interactions, free ones chat. */
const QUOTA_KINDS = ['premium_interactions', 'chat'];

/** The quota answer of one `copilot` process, which is then ended. */
function queryQuota(): Promise<unknown> {
  return new Promise((resolve) => {
    const child = spawn('copilot', ['--headless', '--stdio', '--no-auto-update'], {
      cwd: os.homedir(),
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    let buffer = Buffer.alloc(0);
    const done = (result: unknown) => {
      clearTimeout(timer);
      child.kill();
      resolve(result);
    };
    const timer = setTimeout(() => done(null), QUOTA_TIMEOUT_MS);
    child.on('error', () => done(null));
    child.on('exit', () => done(null));
    child.stdin.on('error', () => done(null));
    child.stdout.on('data', (data: Buffer) => {
      buffer = Buffer.concat([buffer, data]);
      // JSON-RPC frames: `Content-Length: n`, a blank line, n bytes. Notifications are skipped.
      for (;;) {
        const head = buffer.indexOf('\r\n\r\n');
        const length = Number(/Content-Length: (\d+)/i.exec(buffer.toString('utf8', 0, head))?.[1]);
        if (head < 0 || !(buffer.length >= head + 4 + length)) return;
        const frame = buffer.toString('utf8', head + 4, head + 4 + length);
        buffer = buffer.subarray(head + 4 + length);
        try {
          const message: unknown = JSON.parse(frame);
          if (isRecord(message) && message.id === 1) return done(message.result);
        } catch {
          return done(null);
        }
      }
    });
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'account.getQuota', params: {} });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  });
}

/** The monthly window of a quota answer; null when it meters nothing. */
export function normalizeCopilotQuota(raw: unknown): ReportedUsage | null {
  if (!isRecord(raw) || !isRecord(raw.quotaSnapshots)) return null;
  for (const kind of QUOTA_KINDS) {
    const quota = raw.quotaSnapshots[kind];
    if (!isRecord(quota) || quota.hasQuota === false || quota.isUnlimitedEntitlement) continue;
    const { remainingPercentage, resetDate } = quota;
    const resetsAt = typeof resetDate === 'string' ? Date.parse(resetDate) / 1000 : NaN;
    if (typeof remainingPercentage !== 'number' || !Number.isFinite(resetsAt)) continue;
    return {
      monthly: { usedPercentage: Math.min(Math.max(100 - remainingPercentage, 0), 100), resetsAt },
    };
  }
  return null;
}

export const copilotUsageBridge: UsageBridge = {
  disclosure: [
    'Pixel Agents asks Copilot CLI for your plan’s monthly quota every few minutes, and shows what is left, top-left of the office.',
    'The query starts no session and costs no credits. None of your Copilot settings are changed; turning this off stops the queries.',
  ].join('\n\n'),
  monthly: true,
  isInstalled: () => fs.existsSync(dataPath(MARKER_FILE)),
  async install() {
    fs.mkdirSync(dataPath(), { recursive: true });
    fs.writeFileSync(dataPath(MARKER_FILE), '');
  },
  async uninstall() {
    fs.rmSync(dataPath(MARKER_FILE), { force: true });
  },
  refreshScript: () => {},
  poll: queryQuota,
  normalizeReport: normalizeCopilotQuota,
  normalizeContext: () => null,
};
