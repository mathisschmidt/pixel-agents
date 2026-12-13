import { SESSION_COOKIE_NAME } from '../src/constants.js';
import { createSetupCode, PasswordGate } from '../src/passwordGate.js';

/** The Cookie header of a logged-in browser: first setup, done directly. Needs
 *  an isolated home with no password yet. */
export async function sessionCookie(): Promise<string> {
  const gate = new PasswordGate();
  try {
    const result = await gate.setup('test', createSetupCode(), 'test password');
    if (typeof result !== 'object') throw new Error(`setup failed: ${result}`);
    return `${SESSION_COOKIE_NAME}=${result.session}`;
  } finally {
    gate.dispose();
  }
}
