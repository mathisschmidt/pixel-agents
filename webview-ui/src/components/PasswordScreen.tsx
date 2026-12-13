import { useState } from 'react';

import {
  LOGIN_CODE_REQUIRED,
  LOGIN_PATH,
  LOGIN_WRONG_CODE,
  SETUP_PATH,
} from '../../../core/src/constants.js';
import App from '../App.js';
import { usePassword } from '../transport/passwordStore.js';
import { Button } from './ui/Button.js';

const ERRORS: Record<number, string> = {
  400: 'The password must be 8 to 256 characters.',
  401: 'Wrong password.',
  403: 'This address is not allowed. Restart with --allowed-host.',
  410: 'The setup code expired. Run pixel-agents --reset-auth on the host.',
  429: 'Too many attempts. Wait a minute.',
};

const INPUT = 'text-base py-4 px-6 bg-bg border-2 border-border rounded-none text-text';

/** The office, or (not logged in) nothing but the login or setup screen. */
export function Root() {
  const { locked } = usePassword();
  return locked ? <PasswordScreen setup={locked === 'setup'} /> : <App />;
}

function PasswordScreen({ setup }: { setup: boolean }) {
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  // The second factor, asked for once the server says TOTP is on.
  const [askOtp, setAskOtp] = useState(false);
  const [otp, setOtp] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  const submit = async () => {
    setPending(true);
    setError('');
    try {
      const response = await fetch(setup ? SETUP_PATH : LOGIN_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          setup ? { code, password } : { password, ...(askOtp ? { code: otp } : {}) },
        ),
      });
      // A fresh page: the session cookie rides its sockets. 409 = a password
      // was chosen meanwhile, so the reload shows the login screen.
      if (response.ok || response.status === 409) {
        window.location.reload();
        return;
      }
      const reason = response.status === 401 ? await response.text() : '';
      if (reason === LOGIN_CODE_REQUIRED) setAskOtp(true);
      else if (reason === LOGIN_WRONG_CODE) setError('Wrong or already used code.');
      else {
        setError(
          setup && response.status === 401
            ? 'Wrong setup code.'
            : (ERRORS[response.status] ?? 'Could not log in.'),
        );
      }
    } catch {
      setError('Cannot reach the server.');
    }
    setPending(false);
  };

  return (
    <div className="fixed inset-0 flex items-center justify-center p-8 bg-bg">
      <form
        className="flex flex-col gap-8 p-12 bg-bg border-2 border-border rounded-none shadow-pixel max-w-full"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {setup && (
          <>
            <label htmlFor="setup-code" className="text-2xl text-accent-bright">
              Setup code
            </label>
            <span className="text-sm text-text-muted">Printed by pixel-agents on the host.</span>
            <input
              id="setup-code"
              autoComplete="one-time-code"
              autoCapitalize="characters"
              autoFocus
              value={code}
              onChange={(e) => setCode(e.target.value)}
              className={INPUT}
            />
          </>
        )}
        <label htmlFor="office-password" className="text-2xl text-accent-bright">
          {setup ? 'Choose a password' : 'Office password'}
        </label>
        <input
          id="office-password"
          type="password"
          autoComplete={setup ? 'new-password' : 'current-password'}
          autoFocus={!setup}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={INPUT}
        />
        {askOtp && (
          <>
            <label htmlFor="login-code" className="text-2xl text-accent-bright">
              Code
            </label>
            <span className="text-sm text-text-muted">
              From your authenticator app, or a recovery code.
            </span>
            <input
              id="login-code"
              autoComplete="one-time-code"
              autoFocus
              value={otp}
              onChange={(e) => setOtp(e.target.value)}
              className={INPUT}
            />
          </>
        )}
        {error && (
          <div role="alert" className="text-sm text-status-error">
            {error}
          </div>
        )}
        <Button
          type="submit"
          variant="accent"
          disabled={pending || !password || (setup && !code) || (askOtp && !otp)}
        >
          Enter
        </Button>
      </form>
    </div>
  );
}
