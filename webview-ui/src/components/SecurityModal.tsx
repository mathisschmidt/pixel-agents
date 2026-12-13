import { useEffect, useState } from 'react';

import { transport } from '../transport/index.js';
import { forgetTotpSecrets, usePassword } from '../transport/passwordStore.js';
import { ago } from './ago.js';
import { PasskeySection } from './PasskeySection.js';
import { TotpSection } from './TotpSection.js';
import { Button } from './ui/Button.js';
import { Modal } from './ui/Modal.js';
import { PixelText } from './ui/PixelText.js';

const INPUT = 'min-w-0 text-xs py-2 px-4 bg-bg border-2 border-border rounded-none text-text';

/** Every security control of a standalone office. One password field serves all
 *  the actions that ask for it again. */
export function SecurityModal({ isOpen, onClose }: { isOpen: boolean; onClose: () => void }) {
  const { status, sessions, logins } = usePassword();
  const [password, setPassword] = useState('');
  const [draft, setDraft] = useState('');

  useEffect(() => {
    if (isOpen) transport.send({ type: 'requestSecurity' });
    else {
      setPassword('');
      setDraft('');
      forgetTotpSecrets();
    }
  }, [isOpen]);

  const revoke = (sessionId?: string) => {
    transport.send({ type: 'revokeSessions', password, ...(sessionId ? { sessionId } : {}) });
    setPassword('');
  };

  return (
    <Modal isOpen={isOpen} onClose={onClose} title="Security" zIndex={60}>
      <div className="flex flex-col gap-8 px-10 pb-8 max-w-md">
        <input
          type="password"
          autoComplete="current-password"
          aria-label="Current password"
          value={password}
          placeholder="Current password, to change anything"
          onChange={(e) => setPassword(e.target.value)}
          className={INPUT}
        />
        {status?.error && (
          <span role="alert" className="text-xs text-status-error">
            {status.error}
          </span>
        )}

        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!password || !draft) return;
            transport.send({ type: 'setPassword', password: draft, currentPassword: password });
            setPassword('');
            setDraft('');
          }}
        >
          <span className="text-sm text-accent-bright">Change password</span>
          <span className="text-xs text-text-muted">Logs out every session, this one too.</span>
          <div className="flex items-center gap-4">
            <input
              type="password"
              autoComplete="new-password"
              aria-label="New password"
              value={draft}
              placeholder="New password (8 or more)"
              onChange={(e) => setDraft(e.target.value)}
              className={`flex-1 ${INPUT}`}
            />
            <Button type="submit" size="sm" disabled={!password || !draft} className="shrink-0">
              Change
            </Button>
          </div>
        </form>

        <TotpSection password={password} onUsed={() => setPassword('')} />

        <PasskeySection password={password} onUsed={() => setPassword('')} />

        <div className="flex flex-col gap-4">
          <span className="text-sm text-accent-bright">Sessions</span>
          <ul className="flex flex-col gap-4 m-0 p-0 list-none">
            {sessions.map((session) => (
              <li key={session.id} className="flex items-center justify-between gap-8">
                <div className="flex flex-col min-w-0">
                  <span className="text-xs text-text">
                    {session.device}
                    {session.current ? ' (this one)' : ''}
                  </span>
                  <PixelText
                    text={`${session.ip} · seen ${ago(session.lastSeenAt)} · since ${ago(session.createdAt)}`}
                    className="text-xs text-text-muted"
                    smaller
                  />
                </div>
                <Button
                  size="sm"
                  disabled={!session.current && !password}
                  onClick={() => revoke(session.id)}
                  className="shrink-0"
                >
                  {session.current ? 'Log out' : 'Revoke'}
                </Button>
              </li>
            ))}
          </ul>
          {sessions.length > 1 && (
            <Button size="sm" disabled={!password} onClick={() => revoke()}>
              Revoke all others
            </Button>
          )}
        </div>

        <div className="flex flex-col gap-4">
          <span className="text-sm text-accent-bright">Recent logins</span>
          <ul
            aria-label="Recent logins"
            tabIndex={0}
            className="flex flex-col gap-4 m-0 p-0 list-none max-h-160 overflow-y-auto"
          >
            {logins.map((login, i) => (
              <li key={`${login.at}-${i}`} className="flex flex-col min-w-0">
                <span className={`text-xs ${login.ok ? 'text-text' : 'text-status-error'}`}>
                  {login.device}: {login.what}
                </span>
                <PixelText
                  text={`${login.ip} · ${ago(login.at)}`}
                  className="text-xs text-text-muted"
                  smaller
                />
              </li>
            ))}
          </ul>
        </div>
      </div>
    </Modal>
  );
}
