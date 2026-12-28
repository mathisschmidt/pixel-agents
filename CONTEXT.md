# Pixel Agents

Pixel Agents turns AI coding sessions into animated characters in a pixel-art office. This glossary is the canonical language for contributors and integrators; end-user docs may simplify it but must never contradict it.

## Hosts & Adapters

**Host**:
The machine Pixel Agents runs on — a laptop, a phone, a VPS, a Raspberry Pi. The office is the same on every host, and can be reached from another device.
_Avoid_: platform, environment, server (that's the runtime process)

**Adapter**:
The integration that connects one editor or application — VS Code, standalone, a macOS app, and the like — to Pixel Agents. An adapter composes the runtime and the office UI, and binds them to that environment's terminals, storage, and conventions. One adapter per editor or application; VS Code and standalone are the two today.
_Avoid_: host (that's the machine it runs on), surface, flavor, platform, edition

**Standalone**:
The adapter that serves the office to a browser from a local server, independent of any editor.
_Avoid_: CLI (that's the entry command, not the adapter), browser mode

## Agents & Teams

**Agent**:
An AI coding session tracked by Pixel Agents, whether spawned from the office or adopted from an external terminal.
_Avoid_: bot, terminal (as a synonym), session (as a synonym)

**Headless agent**:
An agent with no terminal — a non-interactive run adopted from outside the office, for example. A full citizen: it has a seat and can be selected, but there is no terminal to focus. Agents it spawns are sub-agents or teammates like anyone else's. Optionally drawn as a Ghost.

**Character**:
The animated pixel-art figure representing an agent in the office. An agent has a status and a session; its character has a position and an animation state.
_Avoid_: avatar, sprite (a sprite is the image asset, not the figure)

**Ghost**:
A character drawn translucent because its agent is headless — the visual shorthand for "nothing to focus here". Opt-in: off unless the user turns on "Display Headless as Ghosts", and never used in adapters without terminals, where every agent would qualify and the cue would say nothing. Teammates and sub-agents are never ghosts; clicking one reaches its lead's or parent's terminal.
_Avoid_: faded, dimmed, transparent, inactive (that's a status)

**Sub-agent**:
An unnamed piece of delegated work spawned by an agent, visualized with its own character near its parent — around it, not in a seat. Not an Agent (no session of its own) and not a Teammate (no name). It exists only for the duration of its task, which may outlive the parent's turn. Having no name is what makes it a sub-agent.
_Avoid_: subtask (UI label prefix only)

**Team**:
A Lead plus the Teammates it spawned. A team exists because a teammate was spawned — whether or not the CLI recorded one. A CLI's team registry is evidence of a team, never its definition.

**Lead**:
The agent that spawned a Team's teammates. An agent becomes a lead the moment it spawns its first teammate.
_Avoid_: parent (that's the sub-agent relationship), orchestrator

**Teammate**:
A named agent spawned by another agent — the name is what makes it a teammate. Its spawner is its Lead, and together they form a Team. Every teammate has its own transcript and sits in a seat; it may or may not have its own session or terminal — how it runs never changes what it is.
_Avoid_: inline teammate, tmux teammate, session teammate (former run-style distinctions; a teammate's run style is a property, not an identity)

## Agent Lifecycle

**Launch**:
Start a new agent from the office.
_Avoid_: spawn (that's the character-level visual event), create

**Directory**:
A named filesystem location agents can be launched into. Directories come from two sources: defined by the user in the office, or contributed by the host — VS Code contributes its workspace folders, standalone contributes the directory the server was started from. Host-contributed directories cannot be edited in the office. A Directory's characters are the ones attached to it.
_Avoid_: folder, workspace folder (that's the VS Code-contributed source, not the concept), project

**Adopt**:
Begin tracking a session that was started outside the office. An adopted agent is a full citizen.
_Avoid_: import, attach

**Spawn / Despawn**:
The character-level visual event: a character materializing into or dissolving out of the office. An agent is launched or adopted; its character spawns.

**Dismiss**:
Remove an agent from the office by user choice, without judging its session. A dismissed session is not re-adopted.
_Avoid_: close, delete

**Orphaned**:
An agent whose transcript has been deleted, so the session it represents no longer exists. The office removes orphaned agents automatically.
_Avoid_: stale (implies inactivity or age, which never removes an agent), dead, ended

**Asleep**:
A launched agent whose process the office ended while keeping everything else: its character (dozing in its seat under a Zz), its card, its seat and its session. It falls asleep once it stays done for the sleep delay, when put to sleep from the monitor, or when the server stops with its terminals; it is still there after a restart. Standalone only; an adopted agent never sleeps. Asleep is not a form of inactive: an inactive agent's CLI still runs.
_Avoid_: killed, stopped, dead, paused, suspended

**Live**:
An agent whose CLI is running: every agent that is not asleep. The sidebar says Live or Asleep beside each running conversation.
_Avoid_: online, running (ambiguous with active)

**Wake**:
Give a sleeping agent a process again: its session is resumed in a new terminal, under the same agent (an asleep agent keeps its session and its character; only a past conversation, listed under a Directory, belongs to no character). Pressing it (character, card, conversation) or the monitor wakes it; so does a task for its role, which becomes the resumed session's first prompt.
_Avoid_: restart, relaunch, revive

## Task Board

**Task board**:
The furniture that holds the office's tasks (Wall tab of the layout editor). Pressing it opens the board: To do, Doing, Waiting for you, Done. The tasks belong to the host, not to the board: every office on the host shows the same ones, with or without a board placed.
_Avoid_: kanban (fine in prose, not in code), todo list, backlog

**Role**:
What a character is for, in a few words the user writes on it in the Characters view's Characteristics tab ("frontend", "reviewer", or a project's name). A character can have several; an agent wearing it takes a task when its roles hold everything the task needs: the task's role, or every label of a Linear ticket. Only agents with a role work the board; an agent without one never gets a task.
_Avoid_: skill, job, specialty

**Nickname**:
A character's short name, beside its full one. On a board kept in Linear it is the label (in the Agent label group) that shows which character works a ticket.
_Avoid_: alias, handle, username

**Linear board**:
The task board kept in a Linear team instead of the office's own file: the office reads the team every 30 s, its characters take the tickets their roles fit, and pressing a task board shows a simple view of the team whose tickets open in Linear.
_Avoid_: sync (it is the board, not a copy), integration (fine in prose)

**Global / Attached**:
Which Directory a character works in. A global character is usable in every Directory; an attached one belongs to exactly one Directory and is offered and launched only there. The character is the whole identity (look, name, roles, skills), so attaching it moves all of it.
_Avoid_: project (that is a Directory), default character (the old per-Directory list it replaced), shared character

**One character, one session**:
A character runs at most one agent at a time. A launch, or a task, wears a free character; with none free, nothing is launched and the task waits. Never a second copy of a character in other clothes for a launch the office makes (only agents it can't refuse, adopted ones, may repeat a look).
A character marked **multi-session** is the exception: it is never busy, and each extra session wears its next repeat (same character, other clothes). The roster and mug shots do not dim it.
_Avoid_: instance, clone

**Conversation (past)**:
A session's transcript listed under a Directory in the sidebar. It belongs to no character: any free character usable in that Directory can resume it, whatever skills that character loads on top; the user picks which, among the free ones, when resuming a conversation or starting a new session with the Directory's +. While its agent runs (live or Asleep) the sidebar shows the head of the character on it; an agent that leaves its session (closed) leaves the conversation behind, faceless; a live or Asleep agent keeps its session and its character.
_Avoid_: session history tied to a character

**Reset (a session)**:
Start an agent's session over with an empty context, keeping the agent and its character (look, roles, skills). The old conversation stays in the history. What a session grown too big gets, since a character never runs a second one.
_Avoid_: restart (the server's), relaunch, new agent

**Task**:
A piece of work on the task board: a title, details, and the role it needs (or any role). Never assigned to an agent by the user: the board hands it out.
_Avoid_: ticket, issue, card (that's how the board draws it), subtask (that's a sub-agent's label)

**Pick up**:
An agent with a role that is Done takes the oldest To do task its role takes: the office types the task into its terminal as its next prompt. Its next turn end settles the task: Waiting for you when it asked something, Done otherwise.
_Avoid_: assign, dispatch (fine for the code that does it), claim

**Staff a role**:
What the task board does for a To do task whose role no live agent has: wake a sleeping agent with that role, else launch one wearing the first character with that role, its session starting on the task. One agent per role; closing an agent never brings in a replacement.
_Avoid_: spawn, auto-launch

**Task writer**:
An agent launched from the board to turn what the user says into tasks, through the task command (`pixel-agents-task.js add`). An ordinary agent in every other way.
_Avoid_: copilot, task bot

**Quick task**:
A task set up once on the board (a button label, a title, details, a role) and put in To do with one press of its button. Pressing it adds an ordinary task; the quick task stays.
_Avoid_: template, preset, recurring task (nothing repeats on its own)

**Skill**:
Instructions an agent follows for a kind of work (how to deploy a project, how to run its tests), with a description saying when to use them: an Agent Skill as Claude Code reads it. Skills live in the skill library; a character has some, and every agent wearing it gets them when it starts or wakes.
_Avoid_: prompt, macro, tool

**Star / Reward**:
A mark of the user's approval of a Character: one star given (+1) or taken back (-1, "disappointed"), optionally with a short reason. A character's stars (0 to 99, never below 0) and its last few changes belong to the Character, not to an agent's session, so they survive sleep, reset, relaunch and wake. Given and taken from the Character card.
_Avoid_: score, points, karma, rating, reputation

**Character card**:
The small card a press on an agent's character opens above its head: name, roles, status, stars with the + / - buttons and a reason field, its current task, tasks done, last star change and context gauge, and a button for the agent's own action (open its terminal, or Wake when Asleep). Not the Card bar's agent card, which is the agent's tab.
_Avoid_: profile, popup, tooltip

**Data folder**:
Where Pixel Agents keeps what it remembers (layout, cast, task board, skills, stars, settings, saved agents): `~/.pixel-agents`, or the folder given with `--data-dir` / `PIXEL_AGENTS_DATA_DIR`. Two data folders are two separate offices. The machine's hook scripts and the server registry stay in `~/.pixel-agents` whatever it is.
_Avoid_: profile, workspace, home (the folder it defaults to under)

**Skill library**:
Every skill on the host, one folder each (`~/.pixel-agents/skills/<id>/SKILL.md`), shared by every office and opened from a bookshelf or a character's card.
_Avoid_: skill database, skill store

**MCP server**:
A tool server agents reach through MCP: a command run on this machine (local) or a URL (remote). In the office one is drawn as a small server furniture whose light says whether it answers: green it does, red it doesn't, amber while checked or wanting a sign-in, grey never checked. One furniture shows one MCP server; pressing it opens the MCP panel.
_Avoid_: MCP (fine in prose), connector, integration, plugin

**Global MCP / Office MCP**:
Who gets an MCP server. A global one is the CLI's own (Claude Code's user scope): every session has it, in the office or outside it, and Pixel Agents passes nothing. An office MCP is given to roles or characters and passed only to their agents when they start or wake, on top of the global ones. A new MCP server is global; narrowing it takes it out of the CLI's config, making it global again puts it back.
_Avoid_: shared / private MCP, user MCP (the CLI's word for its scope), default MCP

**External MCP**:
An MCP server the CLI already has configured outside the office's reach (Claude Code: the account's claude.ai connectors, a plugin's server, a project's). Pixel Agents lists it read only with the light the CLI reports, can place it on an MCP server furniture, and never writes it: it is changed where the CLI keeps it.
_Avoid_: imported MCP, connector (only claude.ai's own are connectors)

## Interaction

**Select**:
Mark a character as the current subject in the office (the white outline). Selection is what seat reassignment operates on.
_Avoid_: focus (reserved for terminals), highlight

**Follow**:
The camera tracking the selected character. Ends on manual pan or deselection.
_Avoid_: track

**Focus**:
Bring an agent's terminal to the front. Reserved exclusively for terminals — never the in-office highlight.

**Card bar**:
The row of agent cards: one card per running main agent (teammates and sub-agents get none), in an order the user can drag and every open office shares. Pressing a card reaches its agent.
_Avoid_: agent list, tabs, roster (that's the characters to launch as)

**Roster**:
The characters an agent can be launched as, one card each, most recently launched first — opened by the arrow beside the New agent button. Picking one launches a new agent wearing it; its `+ New` adds a character to the cast (it launches nothing).
_Avoid_: agent picker, agents (it lists characters, not running agents), card bar

**New agent**:
The `+` card that launches an agent. From it, a Directory is chosen; from the roster, a character too.
_Avoid_: `+ New` (that's the roster's add-a-character slot)

**Item**:
One wearable part in the Characters view's wardrobe (a hairstyle, a top, a hat, an accessory). Built-in items ship with the app; custom items are ones the user saved from the pixel editor ("Save as new item"), worn by any character and drawn in the colours of the built-in item they started from. A piece sheet is one item's frames alone, uncoloured, as a 128×96 PNG (Export / Import PNG).
_Avoid_: part (the code's word, fine there), asset, sprite

## First Run

**Intro**:
The four-step first-run tour the Greeter speaks: welcome, Claude Code, hooks consent, all set. The hooks consent ask is one step of it, not a separate dialog.
_Avoid_: onboarding, tutorial, wizard, consent modal

**Greeter**:
The character that speaks the Intro. Not an agent and not a Pet: it has no session, takes no seat, never wanders, and exists exactly as long as the Intro is open.
_Avoid_: mascot, tutorial character

## Agent Status

**Active**:
An agent that is executing its turn.
_Avoid_: busy, working, running

**Inactive**:
An agent that is not executing. Comes in exactly three forms: done, waiting for input, or permission request.
_Avoid_: waiting (the wire protocol's historical umbrella term), idle

**Done**:
The inactive form where the agent finished its turn and nothing is pending.

**Waiting for input**:
The inactive form where the agent asked the user something and is blocked on a reply.

**Permission request**:
The inactive form where the agent is blocked until the user approves a tool use. Unlike the other two forms, it can occur mid-turn.

**Activity label**:
The human-readable line describing what an agent is doing right now (e.g. "Reading foo.ts"), shown above its character.
_Avoid_: status text, tool status

**Speech bubble**:
The indicator above a character announcing a form of inactivity: "…" for a permission request (stays until resolved), a checkmark for a finished turn (fades on its own).
_Avoid_: bubble alone when ambiguous, notification

**Context gauge**:
The small bar under an agent's activity label showing how full its context window is. Every agent has one once it has taken a turn; sub-agents never do, having no session of their own. It reads the newest turn, so it falls when a session compacts or clears — it is a level, not a total.
_Avoid_: fuel gauge, health bar, token gauge (tokens are the unit, context is the thing)

## Office & Layout

**Monitor**:
The panel opened by pressing a server rack in the office: every agent of every project, live or asleep, with its process's CPU and memory, how long it has run and its tokens (biggest user first), and every project's tokens, today and in all. Tokens are counted from the transcripts; the counts are kept between runs.
_Avoid_: dashboard, task manager, stats

**Office**:
The whole simulated world: the layout plus its inhabitants — characters and pets — and their live state.
_Avoid_: map, scene, room, level

**Layout**:
The office's spatial arrangement: the tile grid, floors, walls, carpets, areas, and furniture. It is the part of the office that the editor edits and that can be exported and shared.
_Avoid_: floor plan, blueprint, map

**Office view**:
A way of drawing the office. Every office view draws the same layout and the same characters; switching views changes how the office looks, never what is in it. There are two: Flat and Diorama.
_Avoid_: renderer (that's the code), mode, theme, skin

**Flat**:
The office view drawn as top-down pixel-art sprites on the tile grid. The default.
_Avoid_: classic, 2D, legacy

**Diorama**:
The opt-in office view that draws the office as a lit miniature: pixel-textured blocks, a tilted camera, light, shadow and lens effects.
_Avoid_: 3D mode, HD view

**Silhouette**:
How Diorama shows a character or pet standing behind a wall: a flat figure in one neutral colour, drawn through the wall. It says only "someone is there"; status still shows through speech bubbles. Not a Ghost: a ghost is about the agent (headless), a silhouette only about the view.
_Avoid_: x-ray, outline, ghost

**Mood**:
The lighting atmosphere a layout carries — sunlight, ambient light and colour grade, such as a sunny afternoon or a night shift. Part of the layout, so it travels with an exported layout. Only Diorama draws it.
_Avoid_: time of day, theme, weather

**Tile**:
One cell of the office grid.

**Floor**:
The walkable surface of a tile, painted with a pattern and color.

**Wall**:
A blocking tile that visually connects to adjacent walls.

**Carpet**:
A decorative layer painted over floor tiles.

**Area**:
A named region of tiles: a room. Areas exist so directories can be mapped to them, and so a room can have a role: the role of the agents working there, which a task board standing in the room puts its tasks up for (that board is the room's board, and shows that role's tasks).
_Avoid_: zone, region

**Area mapping**:
The assignment of a directory to one or more areas. Many directories may share an area. Agents launched into a directory prefer seats inside any of its areas.

**Furniture**:
A placeable item in the layout — desks, chairs, storage, electronics, decor.
_Avoid_: object, prop, item

**Workshop**:
The host's personal collection of furniture under construction, live in every office on that host as it changes. Furniture leaves the workshop by being promoted into the bundled set that ships with Pixel Agents.
_Avoid_: sandbox, drafts, custom assets

**Desk**:
Furniture that seats face and that hosts surface items. An agent's character sitting at its desk is the visual expression of being active.

**Seat**:
A sittable spot the office derives from chair furniture, assignable to exactly one agent.
_Avoid_: chair (that's the furniture), workstation

**Chair**:
The furniture category whose items create seats. Every footprint tile of a chair yields one seat.

**Seat assignment**:
Which agent owns which seat. Persisted, and changeable by selecting a character and clicking a free seat.

**Pet**:
An animated creature that lives in the office and belongs to no agent. Purely decorative; wanders like a character.
_Avoid_: mascot, animal

**Wander**:
The stroll a character takes away from its seat while its agent is done. Characters whose agents are waiting for input or awaiting a permission stay seated.
_Avoid_: roam, patrol

## Activity Detection

**Hook**:
A push notification an AI tool sends about its own session activity, delivered to Pixel Agents as it happens.

**Transcript**:
The append-only record of a session. Read in both detection modes for tool content.
_Avoid_: JSONL (Claude's file format, not the concept), log

**Hooks mode**:
The preferred detection mode, in which agent status is driven by hooks.

**Heuristic mode**:
The fallback detection mode, in which agent status is inferred from transcript activity, timers, and silence.
_Avoid_: file fallback, transcript mode, polling mode

## Integration Boundary

**Provider**:
The integration that connects one coding-agent CLI — Claude Code, Codex, Pi, Antigravity, OpenClaw, and the like — to Pixel Agents. A provider normalizes its CLI's raw activity into agent events and knows how to install that CLI's hooks. One provider per CLI; Claude Code is the reference implementation.
_Avoid_: plugin, connector

**Agent event**:
The canonical, CLI-agnostic description of something happening in a session: a tool started, a turn ended, a teammate went idle. Providers produce agent events; everything downstream consumes only these, never CLI-specific names.
_Avoid_: hook event (the raw, CLI-specific payload before a provider normalizes it)

**Runtime**:
The adapter-independent core that tracks agents and drives the office. It is a separate thing from the adapters that compose it, the providers that feed it, and the office UI it serves.
_Avoid_: server, backend

**Transport**:
The channel carrying protocol messages between the office UI and the runtime. The protocol is identical on every adapter; only the wire differs.
_Avoid_: connection, socket

**Protocol**:
The message contract between the office UI and the runtime, shared by every adapter and defined in a single source of truth.
_Avoid_: API
