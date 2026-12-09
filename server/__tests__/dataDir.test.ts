import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import { readConfig, writeConfig } from '../src/configPersistence.js';
import { dataDir, resolveDataDir } from '../src/dataDir.js';
import { writeLayoutToFile } from '../src/layoutPersistence.js';
import { saveSkill, skillsDir } from '../src/skills/skillLibrary.js';
import { addTask } from '../src/taskBoard/taskBoard.js';

describe('the data folder', () => {
  afterEach(() => {
    delete process.env.PIXEL_AGENTS_DATA_DIR;
  });

  it('is ~/.pixel-agents unless told otherwise', () => {
    expect(dataDir()).toBe(path.join(os.homedir(), '.pixel-agents'));
  });

  it('reads a folder as typed: ~ is home, a relative one is from where it starts', () => {
    expect(resolveDataDir('~/offices/home')).toBe(path.join(os.homedir(), 'offices', 'home'));
    expect(resolveDataDir('~')).toBe(os.homedir());
    expect(resolveDataDir('data', '/srv/pixel')).toBe(path.resolve('/srv/pixel', 'data'));
  });

  it('holds everything the office keeps when moved, the home folder untouched', () => {
    const moved = fs.mkdtempSync(path.join(os.tmpdir(), 'pxl-data-'));
    process.env.PIXEL_AGENTS_DATA_DIR = moved;
    const config = readConfig();
    writeConfig({ ...config, directories: [{ name: 'shop', path: '/srv/shop' }] });
    writeLayoutToFile({ version: 1, cols: 1, rows: 1, tiles: [1], furniture: [] });
    addTask(() => {}, { title: 'Ship it' });
    saveSkill({ name: 'Deploy', description: 'Deploying the shop.' });

    for (const file of ['config.json', 'layout.json', 'tasks.json', 'skills/deploy/SKILL.md']) {
      expect(fs.existsSync(path.join(moved, file))).toBe(true);
    }
    expect(skillsDir()).toBe(path.join(moved, 'skills'));
    expect(fs.existsSync(path.join(os.homedir(), '.pixel-agents', 'layout.json'))).toBe(false);
    fs.rmSync(moved, { recursive: true, force: true });
  });
});
