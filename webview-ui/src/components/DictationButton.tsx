import { useEffect, useRef, useState } from 'react';

import {
  canRecord,
  dictationEnabled,
  type Recording,
  startRecording,
  transcribe,
} from '../terminal/dictation.js';
import { Button } from './ui/Button.js';
import { PixelText } from './ui/PixelText.js';

/**
 * Mic button: click to talk, click again to send. The words are typed into the
 * shown terminal without Enter. Absent unless the server has dictation set up
 * (PIXEL_AGENTS_STT_URL) and this browser may use the microphone.
 */
export function DictationButton({ onText }: { onText: (text: string) => void }) {
  const [enabled, setEnabled] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'recording' | 'sending'>('idle');
  const [error, setError] = useState<string | null>(null);
  const recording = useRef<Recording | null>(null);

  useEffect(() => {
    if (canRecord()) void dictationEnabled().then(setEnabled);
  }, []);

  if (!enabled) return null;

  const toggle = async () => {
    setError(null);
    try {
      if (phase === 'idle') {
        recording.current = await startRecording();
        setPhase('recording');
      } else if (phase === 'recording' && recording.current) {
        setPhase('sending');
        const wav = await recording.current.stop();
        recording.current = null;
        const text = await transcribe(wav);
        if (text) onText(text);
        setPhase('idle');
      }
    } catch (err) {
      recording.current = null;
      setPhase('idle');
      setError(err instanceof Error ? err.message : 'Dictation failed');
    }
  };

  return (
    <div className="flex items-center gap-8">
      {error && <PixelText text={error} />}
      <Button
        variant={phase === 'recording' ? 'accent' : phase === 'sending' ? 'disabled' : 'default'}
        size="icon_lg"
        icon="mic"
        disabled={phase === 'sending'}
        onClick={() => void toggle()}
        title={phase === 'recording' ? 'Click to send what you said' : 'Dictate into the terminal'}
        aria-label={phase === 'recording' ? 'Stop dictation' : 'Start dictation'}
      />
    </div>
  );
}
