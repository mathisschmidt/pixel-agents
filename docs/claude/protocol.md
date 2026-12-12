# Protocol: communication flow, AsyncAPI, transport

Moved out of CLAUDE.md verbatim; read it when working in this area.

## Communication Flow

Hub-and-spoke. The server is the single aggregation point for all agent activity, regardless of source.

```
Hook scripts ─POST /api/hooks/:providerId─┐
                                          ├─→ HookProvider.normalizeHookEvent()
JSONL transcripts ─FileWatcher─→ TranscriptParser ┤
                                                   ↓
                                              AgentEvent (canonical)
                                                   ↓
                                              AgentRuntime (dispatch on .kind)
                                                   ↓
                                           AgentStateStore (mutate)
                                                   ↓
                                              StoreEvents → broadcast
                                                   ↓
                          PostMessageTransport ──┤├── WebSocketTransport
                                 (VS Code)      (standalone browser)
```

The VS Code adapter wires `PostMessageTransport` against `acquireVsCodeApi()`. The standalone CLI exposes the same protocol over WebSocket at `/ws` with the webview SPA served from the same Fastify instance. **The protocol shape is identical; only the wire differs.**

Adding a new CLI integration is one subdirectory under `server/src/providers/hook/<id>/`: provider, optional `TeamProvider`, installer, hook scripts. Zero changes to the runtime, the UI, or any existing provider.

## AsyncAPI Protocol Contract

`core/asyncapi.yaml` is the contract. Pinned to **3.0.0** because `@asyncapi/modelina@5.10.1` declares `supportedVersions: ['3.0.0']` only; bumping to 3.1.0 produces `export type Root = any`. Revisit when Modelina ships 3.1.0 support.

- **59 ServerMessage variants** (server → client): agent lifecycle, agent activity, sub-agent activity, team + context usage, character profiles (`characterProfilesLoaded`, `recentCharactersLoaded` — the roster's most-recently-launched order, server-kept and machine-wide so every office lists the roster alike), assets, access (`officeAccess` — sent first on `webviewReady`; `readOnly` hides every control a read-only office would only have refused; `passwordStatus` — token holders only), settings (`bypassPermissionsUpdated` — the skip-permissions posture, broadcast to every office on change because every launch reads it) + directories (`directoriesLoaded`, `directorySaved` — a save's ack to its sender, carrying the entry as stored, whose name keys the Area mapping; `directoryRejected`, `directorySuggestions`), terminal, card order (`cardOrderLoaded` — sent on `webviewReady` before `existingAgents`, broadcast after every save), usage bars (`usageBridgeStatus`, `usageLimits` — privileged sockets only), conversations (`conversationsLoaded` — each Directory's `more` says older ones exist; `conversationSearchResults` — to its asker, echoing the request; `conversationDeleted` — broadcast once deleted, to the asker alone with `error` when refused), task board (`tasksLoaded` — sent on `webviewReady`, broadcast after every change), asleep agents (`agentAsleep` — broadcast on every sleep and wake, replayed on connect; `agentSessionReset` — an agent started over), monitor (`monitorSnapshot` — to its asker), skills (`skillsLoaded` — library + character skills, sent on `webviewReady`, broadcast after every change), quick tasks (`quickTasksLoaded`, same), `serverStopping` (standalone, broadcast as it shuts down: how many sessions stop), characters and their Directories (`charactersMadeGlobal` — the move's warning, privileged offices only, sent on `webviewReady` while not empty, broadcast empty once dismissed; `launchRefused` — to the asker, why a launch did not happen), MCP servers (`mcpServersLoaded` — the list, healths and furniture links, privileged offices only, sent on `webviewReady`, broadcast after every change; `mcpServerRejected` — to the asker), diagnostics.
- **54 ClientMessage variants** (client → server): access (`setPassword` — token holders only; login is HTTP, `POST /api/login`), lifecycle (`webviewReady`, `launchAgent`, `focusAgent`, `closeAgent`), layout (`saveAgentSeats`, `saveLayout`, `exportLayout`, `importLayout`), characters (`saveCharacterProfiles` — profiles plus, optionally, the custom wardrobe items, `exportFile` — VS Code save dialog for generated files), card order (`saveCardOrder`), settings (`setSoundEnabled`, `setHooksEnabled`, `setUsageBridgeEnabled`, `setWatchAllSessions`, `setAlwaysShowLabels`, `setHooksInfoShown`, `setLastSeenVersion`, `setBypassPermissions`, `setShowHostDirectories` — whether the host's own Directories are listed, off by default; only the list is gated, launches still name agents after them), directories (`saveDirectory`, `removeDirectory`, `requestDirectorySuggestions`), conversations (`requestConversations` — optional per-Directory `limits` for "Show 5 more", `searchConversations` — title search, `limit` paged, optionally one Directory, `resumeConversation`, `deleteConversation`), task board (`addTask`, `updateTask`, `removeTask`, `launchTaskWriter` — standalone only), asleep agents + monitor (`wakeAgent`, `sleepAgent`, `resetAgentSession`, `requestMonitor` — standalone only), skills (`saveSkill` — `previousId` renames, `removeSkill`, `setCharacterSkills`), quick tasks (`saveQuickTask`, `removeQuickTask`), `dismissCharactersMadeGlobal`, MCP servers (`saveMcpServer` — `previousName` edits or renames, `removeMcpServer`, `checkMcpServer`, `placeMcpServer` — standalone only), terminal, discovery + assets, diagnostics.

Both unions use `oneOf` with `discriminator: type`. Every concrete message sets `additionalProperties: false`.

`core/src/messages.ts` is generated by `scripts/generate-messages.ts` invoking `@asyncapi/modelina` with custom constraints (`propertyKey` preserves `type`/`status` field names; `constant` inlines `const` literals). The file has an auto-generation banner. **CI runs `asyncapi:generate` then `git diff --exit-code core/src/messages.ts` — any non-empty diff fails the build.**

## Transport Abstraction

```typescript
export interface MessageTransport {
  send(msg: ClientMessage): void;
  onMessage(handler: (msg: ServerMessage) => void): () => void;
  readonly ready: Promise<void>;
  readonly state: TransportState;
  onStateChange(handler: (state: TransportState) => void): () => void;
  dispose(): void;
}
export type TransportState = 'connecting' | 'connected' | 'reconnecting' | 'disconnected';
```

`PostMessageTransport` reports `connected` for its entire lifetime. `WebSocketTransport` reconnects with exponential backoff (250 ms, 500 ms, 1 s, 2 s, 4 s, capped) and queues sends while disconnected. **Broadcasts sent while a client is disconnected are lost, never replayed**, so every reconnect (`transport/onReconnect.ts`) re-sends `webviewReady` and the webview takes that snapshot as the whole truth (`resyncFromSnapshot` in `useExtensionMessages`): agents it doesn't list are closed, and tools, statuses and sub-agents are dropped for the replay to rebuild — a live sub-agent returns on its old spot with no spawn effect (`OfficeState.detachSubagentsForResync`). Without this, a `subagentClear` missed while a phone slept left its sub-agent in the office until a reload.

`createTransport()` in `webview-ui/src/transport/index.ts` is the **only branching point** in the UI codebase. Everything downstream uses the `MessageTransport` interface and never knows which transport is active.
