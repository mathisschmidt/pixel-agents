/**
 * Whether the board lives in Linear, and where: the API key and the team, from the
 * environment (PIXEL_AGENTS_LINEAR_API_KEY, PIXEL_AGENTS_LINEAR_TEAM; with Docker, the
 * tokens.env file docker/start.sh passes to the container) or from linear.json in the data
 * folder. The environment wins, field by field. No key: the board stays in tasks.json.
 */

import * as fs from 'fs';

import { isRecord } from '../../../../core/src/isRecord.js';
import { LINEAR_API_KEY_ENV, LINEAR_CONFIG_FILE_NAME, LINEAR_TEAM_ENV } from '../../constants.js';
import { dataPath } from '../../dataDir.js';

export interface LinearConfig {
  /** A personal API key, sent as is in the Authorization header. */
  apiKey: string;
  /** The team's key ("PIX") or name; undefined = the workspace's only team. */
  team?: string;
}

/** linear.json's settings, or {} when there is no such file (or it is not one). */
function fromFile(file: string): { apiKey?: string; team?: string } {
  try {
    if (!fs.existsSync(file)) return {};
    const value: unknown = JSON.parse(fs.readFileSync(file, 'utf-8'));
    if (!isRecord(value)) return {};
    if ((fs.statSync(file).mode & 0o077) !== 0) {
      console.warn(`[Pixel Agents] ${file} holds an API key: make it private (chmod 600).`);
    }
    return {
      apiKey: typeof value.apiKey === 'string' ? value.apiKey : undefined,
      team: typeof value.team === 'string' ? value.team : undefined,
    };
  } catch (err) {
    console.warn(`[Pixel Agents] Ignoring ${file}: ${String(err)}`);
    return {};
  }
}

/** The Linear settings, or undefined when no API key is set anywhere. */
export function linearConfig(
  env: NodeJS.ProcessEnv = process.env,
  file = dataPath(LINEAR_CONFIG_FILE_NAME),
): LinearConfig | undefined {
  const saved = fromFile(file);
  const apiKey = env[LINEAR_API_KEY_ENV]?.trim() || saved.apiKey?.trim();
  if (!apiKey) return undefined;
  const team = env[LINEAR_TEAM_ENV]?.trim() || saved.team?.trim();
  return team ? { apiKey, team } : { apiKey };
}
