import * as path from 'path';
import { describe, expect, it } from 'vitest';

import { loadPetSprites } from '../src/assetLoader.js';

/** The pets shipped in webview-ui/public/assets/pets, read by the real loader. */
describe('bundled pets', () => {
  const root = path.join(__dirname, '../../webview-ui/public');

  it('loads Claudio, Gitcat and Lio, in that order, with every animation drawn', async () => {
    const loaded = await loadPetSprites(root);
    expect(loaded?.manifests.map((m) => m.name)).toEqual(['Claudio', 'Gitcat', 'Lio']);
    const lio = loaded!.pets[2];
    for (const frames of [lio.walkDown, lio.idleDown, lio.walkUp, lio.idleUp, lio.walkRight]) {
      expect(frames).toHaveLength(3);
      // Not an empty fallback frame: something is painted.
      for (const frame of frames) {
        expect(frame.flat().some((px) => px !== '')).toBe(true);
      }
    }
    expect(lio.walkRight[0]).toHaveLength(32);
  });
});
