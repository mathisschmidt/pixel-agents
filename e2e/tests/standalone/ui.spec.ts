import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { expect, test } from '../../fixtures/standalone';
import type { TestHooksWindow } from '../../helpers/editor';
import { sendHookEvent, sessionStartStartup } from '../../helpers/hooks';
import { buildSeedLayout } from '../../helpers/layout-seed';
import {
  closeAgentFromOverlay,
  expectOverlayCount,
  expectOverlayVisible,
} from '../../helpers/office';
import { E2E_PASSWORD } from '../../helpers/standalone';
import { totpNow } from '../../helpers/totp';
import { openSettingsModal, setSettings } from '../../helpers/webview';

// The DebugView diagnostics block polls every 2s (see DebugView.tsx); allow a
// few polling rounds plus IPC/render slop.
const DIAGNOSTICS_POLL_TIMEOUT_MS = 15_000;
// onReloadAssets does its filesystem work after the externalAssetDirectoriesUpdated
// reply, so the re-broadcast lands slightly later than the dir-list update.
const ASSET_RELOAD_TIMEOUT_MS = 15_000;
// WebSocketTransport reconnects with capped exponential backoff (up to 4s);
// allow a couple of retry cycles for the state to settle both ways.
const CONNECTION_STATE_TIMEOUT_MS = 15_000;

test.describe('Standalone / UI', () => {
  test('the Security dialog lists the session and logs it out @area:standalone', async ({
    page,
    standalone,
  }) => {
    void standalone;
    await openSettingsModal(page);
    await page.getByRole('button', { name: 'Security', exact: true }).click();
    await expect(page.getByText('(this one)')).toBeVisible();
    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page.getByLabel('Office password')).toBeVisible();
  });

  test('the page runs under its security policy and lists recent logins @area:standalone', async ({
    page,
    standalone,
  }) => {
    void standalone;
    const violations: string[] = [];
    page.on('console', (message) => {
      if (/Content Security Policy/i.test(message.text())) violations.push(message.text());
    });
    await page.reload();
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.getByRole('button', { name: 'Security', exact: true }).click();
    await expect(page.getByRole('list', { name: 'Recent logins' })).toContainText('first setup');
    expect(violations).toEqual([]);
  });

  test('the Security dialog enrols TOTP and shows recovery codes @area:standalone', async ({
    page,
    standalone,
  }) => {
    void standalone;
    await openSettingsModal(page);
    await page.getByRole('button', { name: 'Security', exact: true }).click();
    await page.getByLabel('Current password').fill(E2E_PASSWORD);
    await page.getByRole('button', { name: 'Set up' }).click();
    const secret = (await page.getByTestId('totp-secret').textContent())!;
    await page.getByLabel('Code from the app').fill(totpNow(secret));
    await page.getByRole('button', { name: 'Turn on' }).click();
    await expect(page.getByRole('list', { name: 'Recovery codes' }).locator('li')).toHaveCount(10);

    // Logging out, then back in: the password alone is no longer enough.
    const recovery = (await page
      .getByRole('list', { name: 'Recovery codes' })
      .locator('li')
      .first()
      .textContent())!;
    await page.getByRole('button', { name: 'Log out' }).click();
    await page.getByLabel('Office password').fill(E2E_PASSWORD);
    await page.getByRole('button', { name: 'Enter' }).click();
    await page.getByLabel('Code', { exact: true }).fill(recovery);
    await page.getByRole('button', { name: 'Enter' }).click();
    await expect(page.getByRole('button', { name: 'Settings', exact: true }).first()).toBeVisible();
  });

  test('a passkey added in the Security dialog logs in by itself @area:standalone', async ({
    page,
    standalone,
  }) => {
    void standalone;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    });
    // A passkey needs a host name: the office again, at localhost.
    await page.goto(page.url().replace('127.0.0.1', 'localhost'));
    await page.getByLabel('Office password').fill(E2E_PASSWORD);
    await page.getByRole('button', { name: 'Enter' }).click();

    await openSettingsModal(page);
    await page.getByRole('button', { name: 'Security', exact: true }).click();
    await page.getByLabel('Current password').fill(E2E_PASSWORD);
    await page.getByLabel('Passkey name').fill('Test key');
    await page.getByRole('button', { name: 'Add passkey' }).click();
    await expect(page.getByRole('list', { name: 'Passkeys' })).toContainText('Test key');

    await page.getByRole('button', { name: 'Log out' }).click();
    await page.getByRole('button', { name: 'Use a passkey' }).click();
    await expect(page.getByRole('button', { name: 'Settings', exact: true }).first()).toBeVisible();
  });

  test('closeAgent despawns the character @area:standalone', async ({ page, standalone }) => {
    await setSettings(page, {
      alwaysShowLabels: true,
      hooksEnabled: true,
      watchAllSessions: true,
      debugView: false,
    });
    await standalone.drainMessages();

    const sessionId = 'standalone-close-agent-session';
    const filePath = path.join(standalone.workspaceDir, 'close-agent.ts');

    await sendHookEvent(
      standalone.hookServerConfig,
      sessionStartStartup(sessionId, standalone.workspaceDir),
    );
    await sendHookEvent(standalone.hookServerConfig, {
      session_id: sessionId,
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      tool_input: { file_path: filePath },
    });

    await expectOverlayCount(page, 1);
    await expectOverlayVisible(page, 'Reading close-agent.ts');
    await standalone.drainMessages();

    await closeAgentFromOverlay(page, { text: 'Reading close-agent.ts' });

    await expectOverlayCount(page, 0);
    const messages = await standalone.drainMessages();
    expect(messages.some((message) => message.type === 'agentClosed')).toBe(true);
  });

  test('Debug View renders JSONL diagnostics in standalone @area:standalone', async ({
    page,
    standalone,
  }) => {
    await setSettings(page, {
      debugView: true,
      hooksEnabled: true,
      watchAllSessions: true,
      alwaysShowLabels: true,
    });

    const sessionId = 'standalone-debug-view-session';
    const filePath = path.join(standalone.workspaceDir, 'debug-view.ts');

    await sendHookEvent(
      standalone.hookServerConfig,
      sessionStartStartup(sessionId, standalone.workspaceDir),
    );
    await sendHookEvent(standalone.hookServerConfig, {
      session_id: sessionId,
      hook_event_name: 'PreToolUse',
      tool_name: 'Read',
      tool_input: { file_path: filePath },
    });

    // Presence of the diagnostics block (either branch) is the proof that the
    // agentDiagnostics reply reached the webview via transport.onMessage; do
    // not assert a specific jsonlExists branch (a hook-only session may or may
    // not have a materialized transcript file).
    await expect(page.getByText(/JSONL (connected|not found)/)).toBeVisible({
      timeout: DIAGNOSTICS_POLL_TIMEOUT_MS,
    });
  });

  test('adding an external asset directory triggers a live asset reload @area:standalone', async ({
    page,
    standalone,
  }) => {
    const modal = await openSettingsModal(page);
    await standalone.drainMessages();

    await modal
      .locator('input[placeholder="Absolute asset directory path"]')
      .fill(standalone.workspaceDir);
    await modal.locator('button', { hasText: 'Add' }).click();

    // getByTitle matches the title attribute literally; a raw CSS
    // [title="..."] selector would mis-parse the backslashes in a Windows path
    // as CSS escapes and never match its own title.
    await expect(modal.getByTitle(standalone.workspaceDir, { exact: true })).toBeVisible();

    // Light depth: prove the onReloadAssets re-broadcast fired, not a
    // character-count delta (no fixture PNGs staged in workspaceDir).
    await expect
      .poll(
        async () => {
          const messages = await standalone.drainMessages();
          return messages.some((message) => message.type === 'characterSpritesLoaded');
        },
        { timeout: ASSET_RELOAD_TIMEOUT_MS },
      )
      .toBe(true);
  });

  test('browser Export Layout downloads the layout file @area:standalone', async ({
    page,
    standalone,
  }) => {
    await standalone.drainMessages();
    const modal = await openSettingsModal(page);

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      modal.locator('button', { hasText: 'Export Layout' }).click(),
    ]);

    expect(download.suggestedFilename()).toBe('pixel-agents-layout.json');
  });

  test('browser Import Layout applies the chosen file @area:standalone', async ({
    page,
    standalone,
  }) => {
    await standalone.drainMessages();

    const uniqueLabel = `Imported Area ${Date.now().toString()}`;
    const layout = buildSeedLayout({
      areas: [{ label: uniqueLabel, color: '#4287f5' }],
      areaTiles: [{ col: 1, row: 1, label: uniqueLabel }],
    });
    const tmpFile = path.join(os.tmpdir(), `pixel-agents-import-${Date.now().toString()}.json`);
    fs.writeFileSync(tmpFile, JSON.stringify(layout));

    try {
      const modal = await openSettingsModal(page);
      // Set the hidden import input directly rather than clicking "Import
      // Layout" (which would open the OS file dialog Playwright can't drive).
      await page.setInputFiles('input[type="file"]', tmpFile);
      await expect(modal).toBeHidden();

      // saveLayout is client→server and unrecorded by drainMessages (Seam A),
      // so assert the applied OfficeState instead of the wire message.
      await expect
        .poll(() =>
          page.evaluate(
            () => (window as TestHooksWindow).__pixelAgentsTestHooks?.getAreas?.() ?? [],
          ),
        )
        .toContainEqual({ label: uniqueLabel, color: '#4287f5' });
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  });

  test('ConnectionIndicator appears when the WebSocket connection drops @area:standalone', async ({
    page,
    standalone,
  }) => {
    await standalone.drainMessages();

    // Settle wait before the negative assertion (office.ts wait-strategy
    // convention): give the runtime a chance to render the indicator wrongly
    // before checking absence.
    await page.waitForTimeout(500);
    await expect(page.getByText(/Reconnecting|Disconnected/)).toHaveCount(0);

    // Fallback for assumption A1: `page.context().setOffline(true)` does not
    // reliably close an already-open WebSocket on this Chromium build (verified
    // empirically — the indicator never appeared). Stopping the real host
    // process closes the socket from the server side instead.
    await standalone.stopHost();
    await expect(page.getByText(/Reconnecting|Disconnected/)).toBeVisible({
      timeout: CONNECTION_STATE_TIMEOUT_MS,
    });

    await standalone.startHost();
    await expect(page.getByText(/Reconnecting|Disconnected/)).toHaveCount(0, {
      timeout: CONNECTION_STATE_TIMEOUT_MS,
    });
  });

  test('in a narrow office the radio stands clear of the toolbar, every button hit where it is drawn @area:standalone', async ({
    page,
    standalone,
  }) => {
    void standalone;
    // Still the desktop shell (wider than the phone breakpoint), but with the
    // conversation sidebar open the office is too narrow for the radio beside
    // the toolbar: it used to cover the toolbar's buttons. It gives up its
    // visualizer and the tune's name instead, where it stands.
    await page.setViewportSize({ width: NARROW_DESKTOP_WIDTH_PX, height: 700 });
    const buttons = [
      page.getByRole('button', { name: 'New agent' }),
      page.getByRole('button', { name: 'Characters', exact: true }),
      page.getByRole('button', { name: 'Layout', exact: true }),
      page.getByRole('button', { name: 'Play music' }),
    ];
    for (const button of buttons) {
      await expect(button).toBeVisible();
      await expect
        .poll(() =>
          button.evaluate((el) => {
            const b = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
          }),
        )
        .toBe(true);
    }
  });
});

// Above the phone breakpoint (768 px), below the whole radio's room beside the toolbar.
const NARROW_DESKTOP_WIDTH_PX = 780;
