import { useState } from 'react';

import { LOGIN_PATH } from '../../../core/src/constants.js';
import App from '../App.js';
import { usePassword } from '../transport/passwordStore.js';
import { Button } from './ui/Button.js';

/** The office, or (locked) nothing but the password screen. */
export function Root() {
  return usePassword().locked ? <PasswordScreen /> : <App />;
}

function PasswordScreen() {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);

  const logIn = async () => {
    setPending(true);
    setError('');
    try {
      const response = await fetch(LOGIN_PATH, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (response.ok) {
        // A fresh page: the session cookie rides its sockets.
        window.location.reload();
        return;
      }
      setError(response.status === 429 ? 'Too many attempts. Wait a minute.' : 'Wrong password.');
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
          void logIn();
        }}
      >
        <label htmlFor="office-password" className="text-2xl text-accent-bright">
          Office password
        </label>
        <input
          id="office-password"
          type="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className="text-base py-4 px-6 bg-bg border-2 border-border rounded-none text-text"
        />
        {error && (
          <div role="alert" className="text-sm text-status-error">
            {error}
          </div>
        )}
        <Button type="submit" variant="accent" disabled={pending || !password}>
          Enter
        </Button>
      </form>
    </div>
  );
}
