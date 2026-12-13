import { useState } from 'react';

import { transport } from '../transport/index.js';
import { passkeysWork, setPasskeyName, usePassword } from '../transport/passwordStore.js';
import { ago } from './ago.js';
import { Button } from './ui/Button.js';
import { PixelText } from './ui/PixelText.js';

/** The Security dialog's passkeys. `password` is the dialog's field. */
export function PasskeySection({ password, onUsed }: { password: string; onUsed: () => void }) {
  const { passkeys } = usePassword();
  const [name, setName] = useState('');

  return (
    <div className="flex flex-col gap-4">
      <span className="text-sm text-accent-bright">Passkeys</span>
      <span className="text-xs text-text-muted">
        {passkeysWork()
          ? 'A passkey logs in on its own, without the password or a code.'
          : 'To add one, open the office over HTTPS or at http://localhost.'}
      </span>
      <ul aria-label="Passkeys" className="flex flex-col gap-4 m-0 p-0 list-none">
        {passkeys.map((passkey) => (
          <li key={passkey.id} className="flex items-center justify-between gap-8">
            <div className="flex flex-col min-w-0">
              <span className="text-xs text-text break-all">{passkey.name}</span>
              <PixelText
                text={`${passkey.host} · ${passkey.lastUsedAt ? `used ${ago(passkey.lastUsedAt)}` : 'never used'} · since ${ago(passkey.createdAt)}`}
                className="text-xs text-text-muted"
                smaller
              />
            </div>
            <Button
              size="sm"
              disabled={!password}
              onClick={() => {
                transport.send({ type: 'removePasskey', password, passkeyId: passkey.id });
                onUsed();
              }}
              className="shrink-0"
            >
              Remove
            </Button>
          </li>
        ))}
      </ul>
      {passkeysWork() && (
        <form
          className="flex items-center gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!password) return;
            setPasskeyName(name);
            transport.send({ type: 'beginPasskey', password });
            setName('');
            onUsed();
          }}
        >
          <input
            aria-label="Passkey name"
            value={name}
            maxLength={64}
            placeholder="Name, e.g. My phone"
            onChange={(e) => setName(e.target.value)}
            className="flex-1 min-w-0 text-xs py-2 px-4 bg-bg border-2 border-border rounded-none text-text"
          />
          <Button type="submit" size="sm" disabled={!password} className="shrink-0">
            Add passkey
          </Button>
        </form>
      )}
    </div>
  );
}
