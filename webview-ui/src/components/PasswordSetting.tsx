import { useState } from 'react';

import { transport } from '../transport/index.js';
import { usePassword } from '../transport/passwordStore.js';
import { Button } from './ui/Button.js';

/** Set, change or remove the office password. Shown to token holders only. */
export function PasswordSetting() {
  const { status } = usePassword();
  const [draft, setDraft] = useState('');
  if (!status) return null;

  return (
    <form
      className="flex flex-col gap-4 py-4 px-10"
      onSubmit={(e) => {
        e.preventDefault();
        if (!draft) return;
        transport.send({ type: 'setPassword', password: draft });
        setDraft('');
      }}
    >
      <span className="text-xs text-text-muted">
        {status.enabled ? 'Password protection: on' : 'Password protection: off'}
      </span>
      <div className="flex items-center gap-4">
        <input
          type="password"
          autoComplete="new-password"
          aria-label="New password"
          value={draft}
          placeholder="New password (8 or more)"
          onChange={(e) => setDraft(e.target.value)}
          className="flex-1 min-w-0 text-xs py-2 px-4 bg-bg border-2 border-border rounded-none text-text"
        />
        <Button type="submit" variant="default" size="sm" className="shrink-0">
          {status.enabled ? 'Change' : 'Set'}
        </Button>
        {status.enabled && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0"
            onClick={() => transport.send({ type: 'setPassword', password: '' })}
          >
            Remove
          </Button>
        )}
      </div>
      {status.error && <span className="text-xs text-status-error">{status.error}</span>}
    </form>
  );
}
