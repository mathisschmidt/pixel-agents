import { useState } from 'react';
import { encode } from 'uqr';

import { QR_DARK, QR_LIGHT, QR_MODULE_PX, QR_QUIET_ZONE } from '../constants.js';
import { useDevicePixelRatio } from '../hooks/useDevicePixelRatio.js';
import { transport } from '../transport/index.js';
import { usePassword } from '../transport/passwordStore.js';
import { Button } from './ui/Button.js';
import { devicePixelsPerArtPixel } from './ui/pixelSnap.js';
import { PixelSvg } from './ui/PixelSvg.js';
import { PixelText } from './ui/PixelText.js';

function QrCode({ text }: { text: string }) {
  const dpr = useDevicePixelRatio();
  const { data, size } = encode(text, { border: QR_QUIET_ZONE });
  const dark = data.flatMap((row, y) => row.flatMap((on, x) => (on ? [[x, y, 1] as const] : [])));
  return (
    <PixelSvg
      rects={dark}
      width={size}
      height={size}
      unit={devicePixelsPerArtPixel(QR_MODULE_PX, dpr) / dpr}
      className="self-center"
      style={{ color: QR_DARK, backgroundColor: QR_LIGHT }}
    />
  );
}

/** The Security dialog's second factor. `password` is the dialog's field. */
export function TotpSection({ password, onUsed }: { password: string; onUsed: () => void }) {
  const { recoveryCodesLeft, totpSetup, recoveryCodes } = usePassword();
  const [code, setCode] = useState('');
  const on = recoveryCodesLeft !== undefined;

  const send = (type: 'beginTotp' | 'disableTotp') => {
    transport.send({ type, password });
    onUsed();
  };

  return (
    <div className="flex flex-col gap-4">
      <span className="text-sm text-accent-bright">Two-step login (TOTP)</span>
      <span className="text-xs text-text-muted">
        {on ? 'On: a login also asks for a code from your app.' : 'Off.'}
      </span>
      {on && <PixelText text={`${recoveryCodesLeft} recovery codes left`} className="text-xs" />}

      {recoveryCodes && (
        <>
          <span className="text-xs text-text">
            Save these recovery codes now: each logs in once without the app, and they are not shown
            again.
          </span>
          <ul
            aria-label="Recovery codes"
            className="grid grid-cols-2 gap-x-8 m-0 p-0 list-none text-xs text-text select-text"
          >
            {recoveryCodes.map((recovery) => (
              <li key={recovery}>{recovery}</li>
            ))}
          </ul>
        </>
      )}

      {!on && totpSetup && (
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!code) return;
            transport.send({ type: 'enableTotp', code });
            setCode('');
          }}
        >
          <span className="text-xs text-text-muted">
            Scan this with an authenticator app, or type the secret, then enter the code it shows.
          </span>
          <QrCode text={totpSetup.uri} />
          <span data-testid="totp-secret" className="text-xs text-text break-all select-text">
            {totpSetup.secret}
          </span>
          <div className="flex items-center gap-4">
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              aria-label="Code from the app"
              value={code}
              placeholder="Code from the app"
              onChange={(e) => setCode(e.target.value)}
              className="flex-1 min-w-0 text-xs py-2 px-4 bg-bg border-2 border-border rounded-none text-text"
            />
            <Button type="submit" size="sm" disabled={!code} className="shrink-0">
              Turn on
            </Button>
          </div>
        </form>
      )}

      {on ? (
        <Button size="sm" disabled={!password} onClick={() => send('disableTotp')}>
          Turn off
        </Button>
      ) : (
        !totpSetup && (
          <Button size="sm" disabled={!password} onClick={() => send('beginTotp')}>
            Set up
          </Button>
        )
      )}
    </div>
  );
}
