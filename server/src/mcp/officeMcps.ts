/**
 * The office's own MCP servers: the ONE owner of ~/.pixel-agents/mcp-servers.json, which
 * holds the servers given to roles and characters (the global ones are the CLI's own, see
 * mcpLibrary.ts) and the links from placed MCP_SERVER furniture to the server each shows.
 *
 * And what a launch passes: `mcpBundleFor(palette)` writes, for the character an agent
 * wears, the config of the office servers it gets (its own and its roles'), rebuilt at every
 * launch and wake like the skill bundle, so a server given since comes along.
 */

import * as fs from 'fs';
import * as path from 'path';

import { isRecord } from '../../../core/src/isRecord.js';
import {
  mcpConfigFile,
  mcpNameProblem,
  type OfficeMcp,
  officeMcpsFor,
  parseOfficeMcps,
} from '../../../core/src/mcp.js';
import { getCharacterProfiles } from '../characterProfilesStore.js';
import { MCP_BUNDLES_DIR_NAME, MCP_SERVERS_FILE_NAME } from '../constants.js';
import { dataPath } from '../dataDir.js';
import { writeJsonAtomic } from '../jsonFileWatcher.js';

export interface OfficeMcpFile {
  servers: OfficeMcp[];
  /** A placed MCP_SERVER furniture's uid → the server it shows. */
  placed: Record<string, string>;
}

const filePath = () => dataPath(MCP_SERVERS_FILE_NAME);

/** The file as it is now (absent or unreadable: nothing). */
export function readOfficeMcps(): OfficeMcpFile {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(filePath(), 'utf-8'));
    if (!isRecord(raw)) return { servers: [], placed: {} };
    const placed: Record<string, string> = {};
    if (isRecord(raw.placed)) {
      for (const [uid, name] of Object.entries(raw.placed)) {
        if (typeof name === 'string' && !mcpNameProblem(name)) placed[uid] = name;
      }
    }
    return { servers: parseOfficeMcps(raw.servers), placed };
  } catch {
    return { servers: [], placed: {} };
  }
}

/** Write the file (throws when it can't). Owner-only: a server's env and headers may hold
 *  secrets. */
export function writeOfficeMcps(file: OfficeMcpFile): void {
  writeJsonAtomic(filePath(), file, { mode: 0o600 });
  fs.chmodSync(filePath(), 0o600);
}

/**
 * The MCP config an agent wearing `palette` is launched with: the office servers its
 * character gets, written to mcp-bundles/<character id>.json. Undefined when it gets none
 * (or the file can't be written: it then starts with the CLI's own servers only).
 */
export function mcpBundleFor(palette: number | undefined): string | undefined {
  const character = palette === undefined ? undefined : getCharacterProfiles()[palette];
  if (!character?.id) return undefined;
  const bundle = path.join(dataPath(MCP_BUNDLES_DIR_NAME), `${character.id}.json`);
  try {
    const servers = officeMcpsFor(readOfficeMcps().servers, character);
    if (servers.length === 0) {
      fs.rmSync(bundle, { force: true });
      return undefined;
    }
    fs.mkdirSync(path.dirname(bundle), { recursive: true });
    fs.writeFileSync(bundle, JSON.stringify(mcpConfigFile(servers), null, 2), { mode: 0o600 });
    return bundle;
  } catch (err) {
    console.error(`[Pixel Agents] Could not gather the MCP servers of ${character.name}:`, err);
    return undefined;
  }
}
