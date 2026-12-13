import { startRegistration } from '@simplewebauthn/browser';

import { transport } from './index.js';
import { passkeyName, setPasswordStatus } from './passwordStore.js';

/** Answer the server's passkeyOptions: have the browser make the passkey. */
export async function createPasskey(options: Record<string, unknown>): Promise<void> {
  try {
    const response = await startRegistration({
      optionsJSON: options as unknown as Parameters<typeof startRegistration>[0]['optionsJSON'],
    });
    transport.send({
      type: 'addPasskey',
      name: passkeyName,
      response: response as unknown as Record<string, unknown>,
    });
  } catch (err) {
    console.warn('[Webview] No passkey was made:', err);
    setPasswordStatus({ error: 'No passkey was added.' });
  }
}
