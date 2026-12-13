import { useState } from 'react';

import { transport } from '../transport/index.js';
import { usePassword } from '../transport/passwordStore.js';
import { Button } from './ui/Button.js';

const INPUT =
  'flex-1 min-w-0 text-xs py-2 px-4 bg-bg border-2 border-border rounded-none text-text';

/** Change the office password (standalone). Ends every session, this one too. */
export function PasswordSetting() {
  const { status } = usePassword();
  const [current, setCurrent] = useState('');
  const [draft, setDraft] = useState('');
  if (!status) return null;

  return (
    <form
      className="flex flex-col gap-4 py-4 px-10"
      onSubmit={(e) => {
        e.preventDefault();
        if (!current || !draft) return;
        transport.send({ type: 'setPassword', password: draft, currentPassword: current });
        setCurrent('');
        setDraft('');
      }}
    >
      <span className="text-xs text-text-muted">Change password</span>
      <input
        type="password"
        autoComplete="current-password"
        aria-label="Current password"
        value={current}
        placeholder="Current password"
        onChange={(e) => setCurrent(e.target.value)}
        className={INPUT}
      />
      <div className="flex items-center gap-4">
        <input
          type="password"
          autoComplete="new-password"
          aria-label="New password"
          value={draft}
          placeholder="New password (8 or more)"
          onChange={(e) => setDraft(e.target.value)}
          className={INPUT}
        />
        <Button type="submit" variant="default" size="sm" className="shrink-0">
          Change
        </Button>
      </div>
      {status.error && <span className="text-xs text-status-error">{status.error}</span>}
    </form>
  );
}
