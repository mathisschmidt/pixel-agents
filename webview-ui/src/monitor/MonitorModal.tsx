/**
 * The monitor, opened by pressing a server rack in the office: every agent of every project
 * in one place. What runs and what sleeps, each one's CPU, memory and tokens (who uses the
 * most), and every project's tokens, today and in all. The server measures; this only draws
 * its snapshots (monitorStore), polled while open.
 */

import { useState } from 'react';

import type {
  MonitorAgent,
  MonitorAgentState,
  MonitorHost,
  MonitorProject,
  MonitorSnapshot,
  TokenTotals,
} from '../../../core/src/messages.js';
import { CharacterMugShot } from '../components/CharacterMugShot.js';
import { Button } from '../components/ui/Button.js';
import { Modal } from '../components/ui/Modal.js';
import { PixelText } from '../components/ui/PixelText.js';
import {
  MONITOR_ALARM_SHARE,
  MONITOR_STATE_COLORS,
  MONITOR_TOKEN_COLORS,
  MONITOR_WARN_SHARE,
} from '../constants.js';
import { transport } from '../transport/index.js';
import {
  addTokenTotals,
  type AgentSort,
  formatBytes,
  formatShare,
  formatTokens,
  formatUptime,
  NO_TOKENS,
  sortAgents,
  totalTokens,
} from './monitorFormat.js';
import { useMonitor } from './monitorStore.js';

const STATE_LABELS: Record<MonitorAgentState, string> = {
  working: 'Working',
  idle: 'Done',
  waiting: 'Waiting for you',
  permission: 'Needs approval',
  asleep: 'Asleep',
};

const SORTS: Array<{ by: AgentSort; label: string }> = [
  { by: 'tokens', label: 'Tokens' },
  { by: 'memory', label: 'Memory' },
  { by: 'cpu', label: 'CPU' },
];

const TOKEN_KINDS: Array<{ key: keyof TokenTotals; label: string }> = [
  { key: 'input', label: 'Input' },
  { key: 'output', label: 'Output' },
  { key: 'cacheRead', label: 'Cache read' },
  { key: 'cacheCreation', label: 'Cache write' },
];

interface MonitorModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** A read-only office shows the monitor but can't put agents to sleep or wake them. */
  readOnly: boolean;
}

export function MonitorModal({ isOpen, onClose, readOnly }: MonitorModalProps) {
  const snapshot = useMonitor(isOpen);
  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Monitor" className="w-[min(1100px,100%)]">
      <div data-testid="monitor" className="flex flex-col gap-10 px-10 pb-6">
        {snapshot ? (
          <MonitorBody snapshot={snapshot} readOnly={readOnly} />
        ) : (
          <p className="text-sm text-text-muted">Measuring…</p>
        )}
      </div>
    </Modal>
  );
}

function MonitorBody({ snapshot, readOnly }: { snapshot: MonitorSnapshot; readOnly: boolean }) {
  const [sort, setSort] = useState<AgentSort>('tokens');
  const { host, agents, projects } = snapshot;
  const agentsByUse = sortAgents(agents, sort);
  const mostTokens = Math.max(1, ...agents.map((a) => totalTokens(a.tokens)));
  return (
    <>
      <HostTiles host={host} agents={agents} projects={projects} />
      {!host.processStats && (
        <p className="text-xs text-text-muted">
          Each agent's CPU and memory can't be read on this system ({host.platform}).
        </p>
      )}

      <section aria-label="Agents" className="flex flex-col gap-4">
        <header className="flex flex-wrap items-center gap-6">
          <h3 className="text-base text-text m-0">Agents</h3>
          <span className="text-xs text-text-muted">Biggest first, by</span>
          <div className="flex gap-2" role="group" aria-label="Sort agents by">
            {SORTS.map((s) => (
              <Button
                key={s.by}
                size="sm"
                variant={sort === s.by ? 'active' : 'ghost'}
                aria-pressed={sort === s.by}
                onClick={() => setSort(s.by)}
              >
                {s.label}
              </Button>
            ))}
          </div>
          <TokenLegend />
        </header>
        {agents.length === 0 ? (
          <span className="text-xs text-text-muted">No agent in the office.</span>
        ) : (
          <div className="overflow-x-auto border-2 border-border bg-bg-dark">
            <table className="w-full text-xs border-collapse" data-testid="monitor-agents">
              <thead className="text-text-muted text-left">
                <tr>
                  <Th>Agent</Th>
                  <Th>State</Th>
                  <Th>Project</Th>
                  <Th right>CPU</Th>
                  <Th right>Memory</Th>
                  <Th right>Up</Th>
                  <Th>Tokens</Th>
                  <Th>{''}</Th>
                </tr>
              </thead>
              <tbody>
                {agentsByUse.map((agent) => (
                  <AgentRow
                    key={agent.id}
                    agent={agent}
                    now={snapshot.sampledAt}
                    mostTokens={mostTokens}
                    readOnly={readOnly}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <ProjectsTable projects={projects} />
    </>
  );
}

/** The machine at a glance: memory, load, who is live, today's tokens. */
function HostTiles({
  host,
  agents,
  projects,
}: {
  host: MonitorHost;
  agents: MonitorAgent[];
  projects: MonitorProject[];
}) {
  const usedMemory = host.totalMemoryBytes - host.freeMemoryBytes;
  const memoryShare = host.totalMemoryBytes > 0 ? usedMemory / host.totalMemoryBytes : 0;
  const loadShare = host.cpuCount > 0 ? host.loadAverage / host.cpuCount : 0;
  const live = agents.filter((a) => a.live).length;
  const asleep = agents.length - live;
  const agentMemory = agents.reduce((sum, a) => sum + (a.memoryBytes ?? 0), 0);
  const today = projects.reduce((sum, p) => addTokenTotals(sum, p.tokensToday), NO_TOKENS);
  const allTime = projects.reduce((sum, p) => addTokenTotals(sum, p.tokens), NO_TOKENS);
  return (
    <div className="grid gap-6 [grid-template-columns:repeat(auto-fit,minmax(180px,1fr))]">
      <Tile label="Machine memory" share={memoryShare}>
        <PixelText text={formatBytes(usedMemory)} />
        <span className="text-text-muted">
          {' '}
          of <PixelText text={formatBytes(host.totalMemoryBytes)} />
        </span>
      </Tile>
      <Tile label={`CPU load (${host.cpuCount} cores)`} share={loadShare}>
        <PixelText text={formatShare(loadShare)} />
      </Tile>
      <Tile label="Agents">
        <PixelText text={`${live} live`} />
        <span className="text-text-muted">
          {' · '}
          <PixelText text={`${asleep} asleep`} />
        </span>
      </Tile>
      <Tile label="Agents' memory · server">
        <PixelText text={formatBytes(agentMemory)} />
        <span className="text-text-muted">
          {' · '}
          <PixelText text={formatBytes(host.serverMemoryBytes)} />
        </span>
      </Tile>
      <Tile label="Tokens today · all time">
        <PixelText text={formatTokens(totalTokens(today))} />
        <span className="text-text-muted">
          {' · '}
          <PixelText text={formatTokens(totalTokens(allTime))} />
        </span>
      </Tile>
    </div>
  );
}

function Tile({
  label,
  share,
  children,
}: {
  label: string;
  /** A share of the machine (0..1): a bar under the number, warning as it fills. */
  share?: number;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 p-6 bg-bg-dark border-2 border-border">
      <span className="text-2xs text-text-muted">{label}</span>
      <span className="text-sm text-text">{children}</span>
      {share !== undefined && (
        <span className="block h-4 bg-bg border border-border">
          <span
            className={`block h-full ${shareClass(share)}`}
            style={{ width: `${Math.min(100, Math.round(share * 100))}%` }}
          />
        </span>
      )}
    </div>
  );
}

/** A share's colour: fine, then warning, then alarm. */
function shareClass(share: number): string {
  if (share >= MONITOR_ALARM_SHARE) return 'bg-status-error';
  if (share >= MONITOR_WARN_SHARE) return 'bg-status-permission';
  return 'bg-status-success';
}

function Th({ children, right = false }: { children: React.ReactNode; right?: boolean }) {
  return (
    <th className={`px-6 py-4 font-normal border-b-2 border-border ${right ? 'text-right' : ''}`}>
      {children}
    </th>
  );
}

function AgentRow({
  agent,
  now,
  mostTokens,
  readOnly,
}: {
  agent: MonitorAgent;
  now: number;
  mostTokens: number;
  readOnly: boolean;
}) {
  const tokens = totalTokens(agent.tokens);
  return (
    <tr
      className={`border-b border-border ${agent.live ? '' : 'opacity-60'}`}
      data-testid="monitor-agent"
      data-agent-id={agent.id}
      data-state={agent.state}
    >
      <td className="px-6 py-3">
        <span className="flex items-center gap-4 min-w-0">
          {agent.palette !== undefined && (
            <CharacterMugShot palette={agent.palette} repeat={agent.repeat ?? 0} zoom={1} />
          )}
          <span className="flex flex-col leading-none min-w-0">
            <span className="text-sm text-text whitespace-nowrap">{agent.name}</span>
            <span className="text-2xs text-text-muted whitespace-nowrap">
              {agent.role ? `${agent.role} · ` : ''}
              {agent.pid !== undefined ? <PixelText text={`pid ${agent.pid}`} smaller /> : null}
              {!agent.managed && 'watched'}
            </span>
          </span>
        </span>
      </td>
      <td className="px-6 py-3 whitespace-nowrap">
        <span className="inline-flex items-center gap-3">
          <span
            className="inline-block w-6 h-6 shrink-0"
            style={{ background: MONITOR_STATE_COLORS[agent.state] }}
          />
          {STATE_LABELS[agent.state]}
        </span>
        {agent.taskTitle && (
          <span
            className="block text-2xs text-text-muted max-w-[180px] truncate"
            title={agent.taskTitle}
          >
            {agent.taskTitle}
          </span>
        )}
      </td>
      <td className="px-6 py-3 text-text-muted whitespace-nowrap">{agent.directoryName ?? '—'}</td>
      <NumberCell
        text={agent.cpuPercent !== undefined ? `${agent.cpuPercent.toFixed(0)}%` : undefined}
      />
      <NumberCell
        text={agent.memoryBytes !== undefined ? formatBytes(agent.memoryBytes) : undefined}
      />
      <NumberCell
        text={agent.startedAt !== undefined ? formatUptime(now - agent.startedAt) : undefined}
      />
      <td className="px-6 py-3 min-w-[160px]">
        <span className="flex flex-col gap-2">
          <PixelText text={formatTokens(tokens)} className="text-text" />
          <TokenBar tokens={agent.tokens} of={mostTokens} />
          {agent.contextTokens !== undefined && agent.maxContextTokens ? (
            <span className="text-2xs text-text-muted">
              context{' '}
              <PixelText text={formatShare(agent.contextTokens / agent.maxContextTokens)} smaller />
            </span>
          ) : null}
        </span>
      </td>
      <td className="px-6 py-3 text-right whitespace-nowrap">
        {!readOnly && agent.managed && (
          <Button
            size="sm"
            variant="ghost"
            title={
              agent.live
                ? 'End its process now; its session stays, and a task or a press wakes it'
                : 'Resume its session in a new terminal'
            }
            onClick={() =>
              transport.send({ type: agent.live ? 'sleepAgent' : 'wakeAgent', id: agent.id })
            }
          >
            {agent.live ? 'Sleep' : 'Wake'}
          </Button>
        )}
      </td>
    </tr>
  );
}

function NumberCell({ text }: { text: string | undefined }) {
  return (
    <td className="px-6 py-3 text-right whitespace-nowrap">
      {text === undefined ? <span className="text-text-muted">—</span> : <PixelText text={text} />}
    </td>
  );
}

/** Tokens stacked by kind, as long as their share of `of` (the biggest user's total). */
function TokenBar({ tokens, of }: { tokens: TokenTotals; of: number }) {
  const total = totalTokens(tokens);
  return (
    <span
      className="flex h-4 w-full bg-bg border border-border"
      title={TOKEN_KINDS.map((k) => `${k.label}: ${formatTokens(tokens[k.key])}`).join('\n')}
    >
      <span className="flex h-full" style={{ width: `${(total / of) * 100}%` }}>
        {TOKEN_KINDS.map((k) =>
          tokens[k.key] > 0 ? (
            <span
              key={k.key}
              className="block h-full"
              style={{
                width: `${(tokens[k.key] / total) * 100}%`,
                background: MONITOR_TOKEN_COLORS[k.key],
              }}
            />
          ) : null,
        )}
      </span>
    </span>
  );
}

function TokenLegend() {
  return (
    <span className="ml-auto flex flex-wrap gap-6 text-2xs text-text-muted">
      {TOKEN_KINDS.map((k) => (
        <span key={k.key} className="inline-flex items-center gap-2">
          <span
            className="inline-block w-6 h-6"
            style={{ background: MONITOR_TOKEN_COLORS[k.key] }}
          />
          {k.label}
        </span>
      ))}
    </span>
  );
}

/** Every project, the biggest token user first. */
function ProjectsTable({ projects }: { projects: MonitorProject[] }) {
  const sorted = [...projects].sort((a, b) => totalTokens(b.tokens) - totalTokens(a.tokens));
  const most = Math.max(1, ...projects.map((p) => totalTokens(p.tokens)));
  return (
    <section aria-label="Projects" className="flex flex-col gap-4">
      <h3 className="text-base text-text m-0">Projects</h3>
      {sorted.length === 0 ? (
        <span className="text-xs text-text-muted">No project yet.</span>
      ) : (
        <div className="overflow-x-auto border-2 border-border bg-bg-dark">
          <table className="w-full text-xs border-collapse" data-testid="monitor-projects">
            <thead className="text-text-muted text-left">
              <tr>
                <Th>Project</Th>
                <Th right>Sessions</Th>
                <Th right>Live</Th>
                <Th right>Asleep</Th>
                <Th right>Today</Th>
                <Th>All time</Th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((project) => (
                <tr
                  key={project.path}
                  className="border-b border-border"
                  data-testid="monitor-project"
                >
                  <td className="px-6 py-3">
                    <span className="flex flex-col leading-none">
                      <span className="text-sm text-text whitespace-nowrap">{project.name}</span>
                      <span
                        className="text-2xs text-text-muted whitespace-nowrap"
                        title={project.path}
                      >
                        {project.path}
                      </span>
                    </span>
                  </td>
                  <NumberCell text={String(project.sessions)} />
                  <NumberCell text={String(project.liveAgents)} />
                  <NumberCell text={String(project.asleepAgents)} />
                  <NumberCell text={formatTokens(totalTokens(project.tokensToday))} />
                  <td className="px-6 py-3 min-w-[160px]">
                    <span className="flex flex-col gap-2">
                      <PixelText
                        text={formatTokens(totalTokens(project.tokens))}
                        className="text-text"
                      />
                      <TokenBar tokens={project.tokens} of={most} />
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
