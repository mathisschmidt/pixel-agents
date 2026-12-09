import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createAgentState } from '../src/agentState.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { PIXEL_AGENTS_DIR, TOKEN_USAGE_FILE_NAME } from '../src/constants.js';
import { AgentMonitor } from '../src/monitor/monitor.js';
import {
  parseCpuTime,
  parseProcessList,
  ProcessSampler,
  treeTotals,
} from '../src/monitor/processStats.js';
import { dayOf, replyUsage, saveTokenUsage, transcriptTokens } from '../src/monitor/tokenUsage.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';
import type { TerminalSessions } from '../src/terminal/terminalSessions.js';

const reply = (id: string, usage: Record<string, number>, timestamp = '2026-12-07T10:00:00Z') =>
  JSON.stringify({ type: 'assistant', timestamp, message: { id, usage } });

describe('process stats', () => {
  it('reads ps CPU times in both spellings', () => {
    expect(parseCpuTime('00:01:05')).toBe(65); // Linux hh:mm:ss
    expect(parseCpuTime('1:02.50')).toBe(62.5); // macOS m:ss.cc
    expect(parseCpuTime('2-03:00:00')).toBe(2 * 86_400 + 3 * 3600);
    expect(parseCpuTime('junk')).toBe(0);
  });

  it('adds up a process tree: the CLI and everything it runs', () => {
    const rows = parseProcessList(
      [
        '  10     1  1000 00:00:10',
        '  11    10  2000 00:00:05',
        '  12    11   500 00:00:01',
        '  13     1  9999 00:10:00',
        'garbage',
      ].join('\n'),
    );
    expect(rows.size).toBe(4);
    expect(treeTotals(10, rows)).toEqual({ memoryBytes: 3500 * 1024, cpuSeconds: 16 });
    expect(treeTotals(99, rows)).toBeNull(); // gone
  });

  it('turns CPU time into a rate between two samples', async () => {
    if (process.platform === 'win32') return; // no ps there
    const sampler = new ProcessSampler();
    const roots = new Map([[1, process.pid]]);
    const first = await sampler.sample(roots, Date.now());
    expect(first.available).toBe(true);
    expect(first.byKey.get(1)?.cpuPercent).toBeUndefined(); // nothing to compare with yet
    expect(first.byKey.get(1)?.memoryBytes).toBeGreaterThan(0);
    const second = await sampler.sample(roots, Date.now() + 1000);
    expect(second.byKey.get(1)?.cpuPercent).toBeGreaterThanOrEqual(0);
  });
});

describe('token usage', () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-tokens-'));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('reads a reply and ignores everything else', () => {
    expect(
      replyUsage(
        reply('m1', {
          input_tokens: 5,
          output_tokens: 7,
          cache_read_input_tokens: 100,
          cache_creation_input_tokens: 20,
        }),
      ),
    ).toEqual({
      id: 'm1',
      day: dayOf('2026-12-07T10:00:00Z'),
      usage: { input: 5, output: 7, cacheRead: 100, cacheCreation: 20 },
    });
    expect(replyUsage('{"type":"user"}')).toBeNull();
    expect(replyUsage(reply('m2', { input_tokens: 0, output_tokens: 0 }))).toBeNull(); // no news
    expect(replyUsage('not json')).toBeNull();
  });

  it('counts a reply split over several records once, and only what was appended', () => {
    const file = path.join(dir, 'session.jsonl');
    fs.writeFileSync(
      file,
      [
        reply('m1', { input_tokens: 10, output_tokens: 1 }),
        reply('m1', { input_tokens: 10, output_tokens: 30 }), // the same reply, its next block
        '{"type":"user"}',
        '',
      ].join('\n'),
    );
    expect(transcriptTokens(file)?.totals).toEqual({
      input: 10,
      output: 30,
      cacheRead: 0,
      cacheCreation: 0,
    });

    fs.appendFileSync(file, reply('m2', { input_tokens: 2, output_tokens: 3 }) + '\n' + '{"half');
    const entry = transcriptTokens(file)!;
    expect(entry.totals).toEqual({ input: 12, output: 33, cacheRead: 0, cacheCreation: 0 });
    expect(entry.byDay[dayOf('2026-12-07T10:00:00Z')].output).toBe(33);
    expect(entry.offset).toBe(fs.statSync(file).size - '{"half'.length); // the half line waits
  });

  it('reads a long history over several snapshots, within each one’s budget', () => {
    const file = path.join(dir, 'long.jsonl');
    const line = reply('x', { input_tokens: 1, output_tokens: 1 });
    const lines = Array.from({ length: 3000 }, (_, i) => line.replace('"x"', `"m${i}"`));
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const size = fs.statSync(file).size;
    expect(size).toBeGreaterThan(256 * 1024);

    const budget = { bytes: 1 }; // at least one chunk per call
    const first = transcriptTokens(file, budget)!;
    expect(budget.bytes).toBeLessThanOrEqual(0);
    expect(first.totals.output).toBe(3000); // the first chunk (1 MB) holds it all

    const big = path.join(dir, 'big.jsonl');
    const many = Array.from({ length: 12_000 }, (_, i) => line.replace('"x"', `"b${i}"`));
    fs.writeFileSync(big, many.join('\n') + '\n');
    const partial = transcriptTokens(big, { bytes: 1 })!;
    expect(partial.totals.output).toBeLessThan(12_000);
    expect(transcriptTokens(big)!.totals.output).toBe(12_000); // the rest, next time
  });

  it('keeps the totals in ~/.pixel-agents between runs', () => {
    const file = path.join(dir, 'kept.jsonl');
    fs.writeFileSync(file, reply('m1', { input_tokens: 4, output_tokens: 6 }) + '\n');
    transcriptTokens(file);
    saveTokenUsage();
    const saved = JSON.parse(
      fs.readFileSync(path.join(os.homedir(), PIXEL_AGENTS_DIR, TOKEN_USAGE_FILE_NAME), 'utf-8'),
    );
    expect(saved[file].totals).toEqual({ input: 4, output: 6, cacheRead: 0, cacheCreation: 0 });
  });
});

describe('the monitor snapshot', () => {
  it('lists every agent, live or asleep, and every project with its tokens', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-monitor-'));
    const sessions = path.join(dir, 'sessions');
    fs.mkdirSync(sessions);
    const today = new Date().toISOString();
    fs.writeFileSync(
      path.join(sessions, 's-1.jsonl'),
      reply('a', { input_tokens: 100, output_tokens: 50 }, today) + '\n',
    );
    fs.writeFileSync(
      path.join(sessions, 'old.jsonl'),
      reply('b', { input_tokens: 1000, output_tokens: 1 }, '2020-01-01T00:00:00Z') + '\n',
    );
    const store = new AgentStateStore();
    for (const id of [1, 2]) {
      const agent = createAgentState({
        id,
        sessionId: `s-${id}`,
        projectDir: sessions,
        jsonlFile: path.join(sessions, `s-${id}.jsonl`),
        isExternal: false,
      });
      agent.cwd = dir;
      store.set(id, agent);
    }
    store.get(2)!.asleep = true;
    store.get(1)!.turnActive = true;
    const terminals = {
      get: (id: number) => (id === 1 ? { pid: process.pid } : undefined),
    } as unknown as TerminalSessions;
    const provider = { ...claudeProvider, getSessionDirs: () => [sessions] };
    const monitor = new AgentMonitor(store, provider, () => terminals);

    const snapshot = await monitor.snapshot([{ name: 'shop', path: dir, source: 'user' }]);

    const [one, two] = [1, 2].map((id) => snapshot.agents.find((a) => a.id === id)!);
    expect(one).toMatchObject({ state: 'working', live: true, managed: true, pid: process.pid });
    expect(one.tokens).toEqual({ input: 100, output: 50, cacheRead: 0, cacheCreation: 0 });
    expect(two).toMatchObject({ state: 'asleep', live: false, managed: true });
    expect(snapshot.projects).toEqual([
      expect.objectContaining({
        name: 'shop',
        sessions: 2,
        liveAgents: 1,
        asleepAgents: 1,
        tokens: { input: 1100, output: 51, cacheRead: 0, cacheCreation: 0 },
        tokensToday: { input: 100, output: 50, cacheRead: 0, cacheCreation: 0 },
      }),
    ]);
    expect(snapshot.host.totalMemoryBytes).toBeGreaterThan(0);
    monitor.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
