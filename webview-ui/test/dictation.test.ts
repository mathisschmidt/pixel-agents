import { describe, expect, it } from 'vitest';

import { encodeWav } from '../src/terminal/dictation.js';

describe('encodeWav', () => {
  it('writes a 16 kHz mono 16-bit PCM WAV', () => {
    const wav = encodeWav(new Float32Array([0, 1, -1, 2, -2]), 16_000);
    const view = new DataView(wav.buffer);
    const tag = (at: number) => String.fromCharCode(...wav.slice(at, at + 4));
    expect([tag(0), tag(8), tag(12), tag(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(view.getUint16(22, true)).toBe(1); // mono
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(10); // 5 samples x 2 bytes
    expect(wav.length).toBe(54);
    // Full scale in both directions, and anything beyond it is clipped.
    expect([view.getInt16(46, true), view.getInt16(48, true)]).toEqual([32767, -32768]);
    expect([view.getInt16(50, true), view.getInt16(52, true)]).toEqual([32767, -32768]);
  });
});
