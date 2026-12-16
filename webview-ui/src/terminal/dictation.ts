/**
 * Dictation in the browser: record the microphone, make a 16 kHz mono WAV (what
 * Whisper wants, whatever the browser recorded in) and have the server turn it
 * into text (server/src/dictation.ts). The text goes to the terminal as typed
 * input, without Enter, so it can be read and fixed first.
 */

import { encodeWav } from './wav.js';

const DICTATION_URL = '/api/dictation';
const WAV_SAMPLE_RATE = 16_000;

/** Whether this browser can record, and the page is allowed to (HTTPS or localhost). */
export function canRecord(): boolean {
  return typeof MediaRecorder !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
}

/** Whether the server has dictation set up (it needs a speech-to-text service). */
export async function dictationEnabled(): Promise<boolean> {
  try {
    const res = await fetch(DICTATION_URL);
    return res.ok && ((await res.json()) as { enabled?: boolean }).enabled === true;
  } catch {
    return false;
  }
}

export interface Recording {
  /** Stops the microphone and returns the recording as a WAV. */
  stop: () => Promise<Uint8Array>;
}

export async function startRecording(): Promise<Recording> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const recorder = new MediaRecorder(stream);
  const chunks: Blob[] = [];
  recorder.ondataavailable = (e) => chunks.push(e.data);
  recorder.start();
  return {
    stop: () =>
      new Promise((resolve, reject) => {
        recorder.onstop = () => {
          stream.getTracks().forEach((t) => t.stop());
          void toWav(new Blob(chunks, { type: recorder.mimeType })).then(resolve, reject);
        };
        recorder.stop();
      }),
  };
}

async function toWav(recorded: Blob): Promise<Uint8Array> {
  const context = new AudioContext();
  try {
    const decoded = await context.decodeAudioData(await recorded.arrayBuffer());
    // Resampling to 16 kHz mono is the offline context's job.
    const offline = new OfflineAudioContext(
      1,
      Math.max(1, Math.ceil(decoded.duration * WAV_SAMPLE_RATE)),
      WAV_SAMPLE_RATE,
    );
    const source = offline.createBufferSource();
    source.buffer = decoded;
    source.connect(offline.destination);
    source.start();
    return encodeWav((await offline.startRendering()).getChannelData(0), WAV_SAMPLE_RATE);
  } finally {
    void context.close();
  }
}

/** The recording's words, from the server. Throws a message fit for the user. */
export async function transcribe(wav: Uint8Array): Promise<string> {
  const res = await fetch(DICTATION_URL, {
    method: 'POST',
    headers: { 'content-type': 'audio/wav' },
    body: wav as unknown as BodyInit,
  });
  const body = (await res.json().catch(() => ({}))) as { text?: string; error?: string };
  if (!res.ok) throw new Error(body.error ?? `Dictation failed (${res.status})`);
  return body.text ?? '';
}
