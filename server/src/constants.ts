// ── JSONL File Watching ─────────────────────────────────────
export const JSONL_POLL_INTERVAL_MS = 1000;
export const FILE_WATCHER_POLL_INTERVAL_MS = 500;
export const PROJECT_SCAN_INTERVAL_MS = 1000;

// ── Heuristic Agent Status Detection ────────────────────────
// These timers are the fallback when CLI hooks are not active
// (hookDelivered = false). When hooks are working, these are
// suppressed and the server receives instant events instead.
/** Delay before sending agentToolDone (prevents UI flicker on rapid tool transitions) */
export const TOOL_DONE_DELAY_MS = 300;
/** Heuristic: time after a non-exempt tool starts before showing permission bubble.
 *  Not used for teammates -- false positives on slow tools (WebFetch/WebSearch).
 *  Teammates rely on the lead's routed Notification(permission_prompt) hook. */
export const PERMISSION_TIMER_DELAY_MS = 7000;
/** Heuristic: silence duration before marking a text-only turn as complete */
export const TEXT_IDLE_DELAY_MS = 5000;
/** Heuristic: idle threshold for per-agent /clear detection (content check prevents stealing) */
export const CLEAR_IDLE_THRESHOLD_MS = 2000;

// ── External Session Detection ──────────────────────────────
export const EXTERNAL_SCAN_INTERVAL_MS = 3000;
/** Only adopt JSONL files modified within this window */
export const EXTERNAL_ACTIVE_THRESHOLD_MS = 120_000; // 2 minutes
/** Remove external agents after this much inactivity */
// export const EXTERNAL_STALE_TIMEOUT_MS = 300_000; // 5 minutes - deprecated
export const EXTERNAL_STALE_CHECK_INTERVAL_MS = 30_000;
/** Cooldown after user closes an agent via X. Must be > EXTERNAL_ACTIVE_THRESHOLD_MS
 *  so the file's mtime becomes stale before the dismissal expires. */
export const DISMISSED_COOLDOWN_MS = 180_000; // 3 minutes

// ── Background spawns ───────────────────────────────────────
/** A background agent that paused (an interim notice: it stopped to wait on
 *  background work of its own) and has written nothing since is taken as
 *  finished after this long. Claude Code can keep calling every stop interim
 *  (an old Monitor it still counts as running) and then never notify again. */
export const PAUSED_SPAWN_END_MS = 10 * 60_000;
/** How often paused spawns are checked. */
export const PAUSED_SPAWN_CHECK_INTERVAL_MS = 30_000;
/** A paused agent's transcript gets its last records (the stop hook's) a
 *  moment before the notice lands; a write later than this after the notice
 *  means the agent resumed. */
export const PAUSED_SPAWN_WRITE_SLACK_MS = 5_000;

// ── Context Window Usage ────────────────────────────────────
/** Window size assumed until a transcript proves otherwise. Transcripts never
 *  state the model's context limit, so this is the floor, not the truth. */
export const DEFAULT_MAX_CONTEXT_TOKENS = 200_000;
/** Known window sizes, ascending. The smallest tier that fits the largest
 *  context observed so far wins; beyond the last tier we round up to a whole
 *  multiple of it, so an unknown future window still reads under 100%. */
export const CONTEXT_WINDOW_TIERS = [200_000, 1_000_000] as const;
/** How much of a transcript's tail to read when seeding an agent's context on
 *  adoption or restore. Comfortably more than one turn's worth of records. */
export const CONTEXT_SEED_TAIL_BYTES = 256 * 1024;

// ── Global Session Scanning ─────────────────────────────────
/** Only adopt global JSONL files larger than this (filters out empty/init-only sessions) */
export const GLOBAL_SCAN_ACTIVE_MIN_SIZE = 3_072; // 3KB
/** Only adopt global JSONL files modified within this window */
export const GLOBAL_SCAN_ACTIVE_MAX_AGE_MS = 600_000; // 10 minutes

// ── Directory Suggestions ───────────────────────────────────
/** How much of a session transcript is read to recover the working directory it
 *  records. The cwd sits on the first records, so the head is enough — whole
 *  transcripts run to megabytes and there is one per session on the machine. */
export const DIRECTORY_SUGGESTION_HEAD_BYTES = 8_192;
/** Transcripts tried per session directory before moving on. Every session in
 *  one directory shares a cwd (the directory name encodes it), so the extra
 *  attempts only cover empty or half-written files. */
export const DIRECTORY_SUGGESTION_FILES_PER_SESSION_DIR = 5;
/** Upper bound on suggestions returned, so a long agent history can't flood the
 *  Directory modal on a phone. The newest survive the cut — the list is ordered
 *  by when a session last ran there. */
export const DIRECTORY_SUGGESTION_LIMIT = 10;

// ── Display Truncation + Pixel Agents Server paths ──────────
// Centralized in core/src/constants.ts; re-exported here for back-compat.
export {
  BASH_COMMAND_DISPLAY_MAX_LENGTH,
  HOOK_API_PREFIX,
  HOOK_SCRIPTS_DIR,
  SERVER_JSON_DIR,
  SERVER_JSON_NAME,
  TASK_DESCRIPTION_DISPLAY_MAX_LENGTH,
  USAGE_API_PREFIX,
} from '../../core/src/constants.js';

// ── Multi-Server Discovery ──────────────────────────────────
/** Subdirectory (under SERVER_JSON_DIR) holding one registry entry per live
 *  server, so a hook event can fan out to every running instance instead of
 *  only the single legacy server.json pointer. See server/src/server.ts. */
export const SERVERS_DIR = 'servers';
/** Valid explicit TCP port range. Port 0 remains an internal-only signal for
 *  OS-assigned ephemeral binding and is never accepted from persisted records
 *  or the CLI's --port option. */
export const MIN_PORT = 1;
export const MAX_PORT = 65_535;
/** Format version stamped on every registry entry (both the per-server records
 *  and the legacy server.json). Bump on breaking field changes; additive
 *  fields (servesSpa, protocol itself) don't require a bump -- readers already
 *  tolerate unknown/missing fields (see ServerConfig.debugLog precedent). */
export const SERVER_REGISTRY_PROTOCOL_VERSION = 1;

// ── WebSocket close codes (application range 4000-4999) ────
/** The embedded `/ws` handshake's Bearer token is missing or wrong. */
export const WS_CLOSE_UNAUTHORIZED = 4001;

/** Standalone mode: the handshake's Origin is not this server's own origin.
 *  WebSocket connects bypass CORS, so this is the only thing standing between
 *  a drive-by web page and the client-message channel. */
export const WS_CLOSE_FORBIDDEN_ORIGIN = 4003;
/** Terminal socket: the agent has no PTY on this server (never spawned, or
 *  already exited). The route only ever attaches; it cannot start one. */
export const WS_CLOSE_NO_SESSION = 4004;

export const HOOK_EVENT_BUFFER_MS = 5_000;
/** Grace period after SessionEnd(reason=clear/resume) before triggering onSessionEnd.
 *  /clear and /resume fire SessionEnd then SessionStart within ms. This timeout is a
 *  safety net: if SessionStart never arrives (e.g. the CLI crashes mid-transition),
 *  the agent is cleaned up instead of staying as a zombie with pendingClear forever. */
export const SESSION_END_GRACE_MS = 2000;
export const MAX_HOOK_BODY_SIZE = 65_536; // 64KB

// ── Standalone Embedded Terminal ────────────────────────────
/** PTY module ids tried in order by the loader. @lydell/node-pty ships prebuilt
 *  binaries for all six platform/arch targets as optionalDependencies with no
 *  install scripts; official node-pty has no Linux prebuild and relies on
 *  install scripts that npm >=11.16 gates by default. Keeping a candidate LIST
 *  means anyone who prefers the Microsoft package can just install it.
 *  See docs/design/standalone-terminal.md. */
export const PTY_MODULE_CANDIDATES = ['@lydell/node-pty', 'node-pty'] as const;
/** Loopback hostnames. Used to warn when the server binds off-loopback, and
 *  always part of the Host allowlist (wsAuth.privilegedHostnames). */
export const LOOPBACK_HOSTNAMES = ['127.0.0.1', 'localhost', '::1'] as const;
/** Wildcard bind addresses: listen targets, never a name a browser sends as
 *  Host, so binding to one adds nothing to the Host allowlist. */
export const WILDCARD_HOSTNAMES = ['0.0.0.0', '::'] as const;

/** Scrollback lines the per-session headless-xterm mirror retains. Matches the
 *  browser's TERMINAL_SCROLLBACK_LINES so a reattach replays the same depth the
 *  client would have kept. Bounds the serialized replay snapshot. */
export const TERMINAL_MIRROR_SCROLLBACK_LINES = 5_000;
/** The DEC private modes that pick a mouse encoding, by xterm's encoding
 *  name. The serialize addon restores mouse tracking but not its encoding,
 *  so a replay appends this (the default X10 encoding needs none). */
export const TERMINAL_MOUSE_ENCODING_MODES: Readonly<Record<string, string>> = {
  SGR: '\x1b[?1006h',
  SGR_PIXELS: '\x1b[?1016h',
};
/** Terminal size used until the browser reports its real geometry. */
export const TERMINAL_DEFAULT_COLS = 80;
export const TERMINAL_DEFAULT_ROWS = 24;
/** TERM value exported into the PTY. */
export const TERMINAL_TERM_NAME = 'xterm-256color';
/** LANG exported into the PTY when the server's environment names no locale
 *  (a launchd service has none): without one, macOS tools such as pbcopy
 *  read UTF-8 as Mac Roman, and "í" reaches the clipboard as "√≠". */
export const TERMINAL_DEFAULT_LANG = 'en_US.UTF-8';
/** Grace period between SIGHUP and SIGKILL when disposing a PTY. */
export const TERMINAL_KILL_GRACE_MS = 2_000;
/** How long shutdown waits past the SIGKILL escalation for the exits to land. */
export const TERMINAL_SHUTDOWN_SLACK_MS = 1_000;

// ── PTY host (development only: `pixel-agents --pty-host`) ──
/** The host exits after this long with no terminal and no server connected. */
export const PTY_HOST_IDLE_EXIT_MS = 60_000;
/** How long a server waits for a host it just started to accept connections. */
export const PTY_HOST_START_TIMEOUT_MS = 5_000;
/** Between connection attempts while waiting for a host to come up. */
export const PTY_HOST_CONNECT_RETRY_MS = 100;
/** A request the host never answers (a replay) gives up after this long. */
export const PTY_HOST_REQUEST_TIMEOUT_MS = 5_000;
/** The host's bundle, next to dist/cli.js. Not in the npm package: dev only. */
export const PTY_HOST_SCRIPT = 'pty-host.js';
/** unavailableReason() when the operator opted out with --no-terminal. Shown
 *  verbatim as the disabled + Agent button's tooltip in the browser. */
export const TERMINAL_DISABLED_BY_FLAG_REASON = 'Terminal disabled with --no-terminal.';
/** directoryRejected reason when the shared config write behind a Directory
 *  save or delete failed. The detail (permissions, disk full, ...) is on the
 *  host's console, where writeConfig logged it. */
export const DIRECTORY_WRITE_FAILED_REASON =
  "Couldn't save the change: writing ~/.pixel-agents/config.json failed (see the host's log).";

// ── Password protection (standalone; see passwordGate.ts) ────
/** The password record (scrypt hash), mode 0600, beside the standalone token. */
export const PASSWORD_FILE_NAME = 'password';
export const SETUP_CODE_FILE_NAME = 'setup-code';
export const SETUP_CODE_LENGTH = 12;
/** No 0/O or 1/I: these codes are read and typed (setup, recovery). */
export const TYPED_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
export const SETUP_CODE_TTL_MS = 15 * 60_000;
export const PASSKEY_FILE_NAME = 'passkeys';
export const PASSKEY_MAX_COUNT = 20;
export const PASSKEY_NAME_MAX_LENGTH = 64;
export const PASSKEY_CHALLENGE_TTL_MS = 5 * 60_000;
export const PASSKEY_MAX_CHALLENGES = 100;
export const TOTP_FILE_NAME = 'totp';
export const TOTP_SECRET_BYTES = 20;
export const TOTP_DIGITS = 6;
export const TOTP_STEP_MS = 30_000;
/** Steps accepted either side of now, for a clock that is off. */
export const TOTP_WINDOW_STEPS = 1;
export const TOTP_RECOVERY_CODE_COUNT = 10;
export const TOTP_RECOVERY_CODE_LENGTH = 10;
export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 256;
export const SESSION_COOKIE_NAME = 'pixel_agents_session';
export const SESSIONS_FILE_NAME = 'sessions';
/** A session ends this long after its login, or after this long unused. */
export const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export const SESSION_IDLE_MS = 7 * 24 * 60 * 60 * 1000;
/** How stale "last seen" may get before it is written again. */
export const SESSION_TOUCH_MS = 60_000;
/** Past this, a new login drops the least recently used session. */
export const SESSION_MAX_COUNT = 50;
export const SESSION_USER_AGENT_MAX_LENGTH = 300;
/** Login attempts one address gets per window (a success clears them). */
export const LOGIN_MAX_ATTEMPTS = 5;
export const LOGIN_WINDOW_MS = 60_000;
/** How often a running server notices a password changed outside it. */
export const PASSWORD_POLL_INTERVAL_MS = 1000;

// ── ~/.pixel-agents Persistence ────────────────────────────
export const PIXEL_AGENTS_DIR = '.pixel-agents';
/** Names another folder for the data (dataDir.ts); the CLI's --data-dir sets it. */
export const DATA_DIR_ENV = 'PIXEL_AGENTS_DATA_DIR';
export const LAYOUT_FILE_NAME = 'layout.json';
export const JSON_FILE_POLL_INTERVAL_MS = 2000;
export const LAYOUT_REVISION_KEY = 'layoutRevision';
export const CONFIG_FILE_NAME = 'config.json';

// ── Usage bars (plan rate limits) ───────────────────────────
/** The last usage report per provider, in the persistence dir (shared by both surfaces). */
export const USAGE_LIMITS_FILE_NAME = 'usage-limits.json';
/** An unchanged usage report is still passed on (and saved) once this old, so
 *  the office's "updated N min ago" stays true while a session is open. */
export const USAGE_UNCHANGED_REFRESH_MS = 60_000;

// ── Avatar Customization ────────────────────────────────────
/** The character profiles agents are drawn from, in the persistence dir (shared by both surfaces). */
export const CHARACTER_PROFILES_FILE_NAME = 'characters.json';
/** The custom wardrobe items saved from the pixel editor, beside characters.json. */
export const WARDROBE_ITEMS_FILE_NAME = 'wardrobe-items.json';
/** Inclusive upper bound for a valid agent repeat (which copy of its character
 *  it is; there are never nearly this many agents in an office). Used by
 *  clientMessageHandler to guard saveAgentSeats payloads from a remote or
 *  hand-edited source corrupting the stored values with out-of-range values. */
export const MAX_CHARACTER_REPEAT = 1_000;

// ── Task board ──────────────────────────────────────────────
/** The task board's tasks, in the persistence dir (shared by both surfaces). */
export const TASKS_FILE_NAME = 'tasks.json';
/** The task board's quick tasks (tasks set up once, added with one press). */
export const QUICK_TASKS_FILE_NAME = 'quick-tasks.json';

// ── Rewards ─────────────────────────────────────────────────
/** The stars of every rewarded character, by permanent id, in the persistence dir. */
export const REWARDS_FILE_NAME = 'rewards.json';

// ── Skills ──────────────────────────────────────────────────
/** The skill library: one folder per skill, SKILL.md inside (the Agent Skills format). */
export const SKILLS_DIR_NAME = 'skills';
/** Which characters have which skills, by the character's permanent id. */
export const CHARACTER_SKILLS_FILE_NAME = 'character-skills.json';
/** Where a character's skills are gathered for its agents to load: one folder per character,
 *  each a plugin named after its last folder (the skills read as pixel-agents:<skill>). */
export const SKILL_BUNDLES_DIR_NAME = 'skill-bundles';
export const SKILL_BUNDLE_PLUGIN_NAME = 'pixel-agents';
/** Where scripts (the task writer's) add and list tasks: Bearer-authenticated like hooks. */
export const TASKS_API_PATH = '/api/tasks';
/** The task command the task writer runs, bundled beside the hook scripts (dist/hooks/). */
export const TASK_SCRIPT_NAME = 'pixel-agents-task.js';
/** Where the task command reads an agent's ticket and comments on it:
 *  GET <path>/<agentId>, POST <path>/<agentId>/comments. */
export const TASK_AGENT_API_PATH = '/api/tasks/agent';
/** Set in every terminal the office starts an agent in: the agent's id, so the task command
 *  knows whose ticket it means. Never inherited from the server's own environment. */
export const AGENT_ID_ENV = 'PIXEL_AGENTS_AGENT_ID';
/** Longest comment an agent may add to its ticket. */
export const MAX_TASK_COMMENT_LENGTH = 10_000;
/** The most comments the task command shows with a ticket (the newest ones). */
export const TICKET_COMMENTS_SHOWN = 30;
/** A freshly launched agent is handed a task only once its CLI has had time to start. */
export const TASK_BOOT_DELAY_MS = 4_000;
/** How long an agent rests after a turn before it picks up a task: the Done bubble shows,
 *  and a user about to type into its terminal gets there first. */
export const TASK_PICKUP_DELAY_MS = 2_500;
/** Between pasting a task into a terminal and pressing Enter: a TUI reads the paste first. */
export const TASK_PROMPT_SUBMIT_DELAY_MS = 150;

// ── Task board on Linear (standalone) ───────────────────────
/** The Linear personal API key (Settings > Security & access in Linear). Set: the board lives
 *  in Linear. Kept from the agents' terminals: it is the office's, not theirs. */
export const LINEAR_API_KEY_ENV = 'PIXEL_AGENTS_LINEAR_API_KEY';
/** The Linear team whose tickets the office works: its key ("PIX") or name. Unset: the
 *  workspace's only team. */
export const LINEAR_TEAM_ENV = 'PIXEL_AGENTS_LINEAR_TEAM';
/** The same two settings in a file of the data folder ({ "apiKey", "team" }), for an office
 *  started without them in its environment. The environment wins. */
export const LINEAR_CONFIG_FILE_NAME = 'linear.json';
export const LINEAR_API_URL = 'https://api.linear.app/graphql';
/** Linear's app, where a team's issues are opened from the office's board. */
export const LINEAR_APP_URL = 'https://linear.app';
/** How often the office asks Linear for the team's tickets: one request for the whole office,
 *  ~120 an hour against an API key's ~2,500. A ticket waits at most this long for a character. */
export const LINEAR_POLL_INTERVAL_MS = 30_000;
/** A Linear request that takes longer is given up (the next poll tries again). */
export const LINEAR_REQUEST_TIMEOUT_MS = 15_000;
/** After a failed setup (bad key, unknown team, Linear down), how long before trying again. */
export const LINEAR_SETUP_RETRY_MS = 60_000;
/** A ticket claimed by a character no agent in the office wears goes back to Todo, but only
 *  once the office has been up this long (its agents restored and reattached). */
export const LINEAR_ORPHAN_GRACE_MS = 60_000;
/** Done tickets stay on the office's board this long after they were completed. */
export const LINEAR_DONE_WINDOW = '-P7D';
/** The most tickets one poll reads (open ones, and done ones of the window). */
export const LINEAR_MAX_ISSUES = 100;
/** A write to Linear that keeps failing is given up after this many tries (one per poll). */
export const LINEAR_MAX_WRITE_ATTEMPTS = 3;
/** The label group whose labels say which character works a ticket, one label per nickname.
 *  A group takes one label per ticket: one character per ticket. */
export const LINEAR_AGENT_LABEL_GROUP = 'Agent';
/** The workflow state a ticket goes to while its character waits on the user. Created in the
 *  team (as a started state) when it has none. */
export const LINEAR_BLOCKED_STATE_NAME = 'Blocked';
export const LINEAR_BLOCKED_STATE_COLOR = '#EB5757';

// ── Agents asleep (standalone) ──────────────────────────────
/** How long an agent stays Done before the office ends its process (its session stays, and
 *  it wakes for a task or when pressed). `--sleep-after <minutes>`, 0 = never. */
export const DEFAULT_SLEEP_AFTER_MINUTES = 10;

// ── Quitting ────────────────────────────────────────────────
/** Ctrl+C while agent sessions run only warns; a second one within this quits. */
export const QUIT_CONFIRM_WINDOW_MS = 5_000;

// ── Monitor ─────────────────────────────────────────────────
/** Token totals per transcript, kept between runs so the monitor never re-reads a whole
 *  history: in the persistence dir, beside the other shared files. */
export const TOKEN_USAGE_FILE_NAME = 'token-usage.json';
/** Transcript bytes the monitor counts per snapshot (it polls; a long history is counted
 *  over several), and the smallest read it makes. */
export const TOKEN_READ_BUDGET_BYTES = 32 * 1024 * 1024;
export const TOKEN_READ_CHUNK = 1024 * 1024;
/** The longest a process listing may take before the monitor shows no process numbers. */
export const PROCESS_LIST_TIMEOUT_MS = 2_000;

// ── Recent conversations (the sidebar) ──────────────────────
/** Conversations the sidebar lists per Directory to begin with (running ones included), newest first. */
export const CONVERSATIONS_PER_DIRECTORY = 5;
/** Most conversations a Directory's "Show more" or a search may ask for. */
export const CONVERSATIONS_LIMIT_MAX = 2_000;
/** Most Directories a requestConversations may set a limit for. */
export const CONVERSATIONS_LIMIT_ENTRIES_MAX = 200;
/** A search query longer than this is cut. */
export const CONVERSATION_QUERY_MAX_CHARS = 200;
/** A running conversation the coding agent hasn't titled yet. */
export const NEW_CONVERSATION_TITLE = 'New conversation';

/** Most agent ids a saved card order keeps. The order is pruned to live agents
 *  on every save, so this only bounds a hand-edited or hostile payload. */
export const MAX_CARD_ORDER_LENGTH = 1_000;

// ── MCP servers ─────────────────────────────────────────────
/** A `claude mcp add-json / remove` command's time limit. */
export const CLAUDE_MCP_COMMAND_TIMEOUT_MS = 30_000;
/** `claude mcp list` reaches every server it lists, one after another: it gets longer. */
export const CLAUDE_MCP_LIST_TIMEOUT_MS = 90_000;
/** A check's time limit: the server must start (or be reached) and list its tools in it
 *  (an `npx` server may download itself first). */
export const MCP_PROBE_TIMEOUT_MS = 25_000;
/** Most an MCP server may send before one complete message. */
export const MCP_PROBE_MAX_BUFFER = 4 * 1024 * 1024;
/** The servers shown by an MCP_SERVER furniture are checked again this often. */
export const MCP_RECHECK_INTERVAL_MS = 10 * 60_000;
/** The first check of the placed servers, this long after the server starts. */
export const MCP_FIRST_CHECK_DELAY_MS = 5_000;
/** The office's MCP servers (given to roles and characters) and the furniture links. */
export const MCP_SERVERS_FILE_NAME = 'mcp-servers.json';
/** Per character, the MCP config a launch passes (rebuilt at every launch and wake). */
export const MCP_BUNDLES_DIR_NAME = 'mcp-bundles';
/** The MCP protocol version a check speaks. */
export const MCP_PROTOCOL_VERSION = '2025-06-18';

/** How often a plan quota that must be asked for (Copilot) is read. */
export const USAGE_POLL_INTERVAL_MS = 5 * 60 * 1000;

/** A terminal that ends sooner than this after starting has its last screen logged. */
export const TERMINAL_EARLY_EXIT_MS = 15_000;

// ── HTTPS and hardening (standalone) ────────────────────────
/** The longest an address is made to wait after repeated wrong logins. */
export const LOGIN_MAX_LOCK_MS = 60 * 60_000;
/** Quiet time after which an address's lockouts stop doubling. */
export const LOGIN_FORGET_MS = 24 * 60 * 60_000;
export const LOGIN_MAX_TRACKED_ADDRESSES = 10_000;
export const LOGIN_LOG_FILE_NAME = 'login-log';
/** Kept apart for logins and refusals, so guessing can't push the logins out. */
export const LOGIN_LOG_MAX_PER_KIND = 50;
export const LOGIN_LOG_SHOWN = 20;
export const LOGIN_ADDRESS_MAX_LENGTH = 64;
/** A browser message above this closes the socket (a layout or custom wardrobe items fit). */
export const WS_MAX_MESSAGE_BYTES = 16 * 1024 * 1024;
/** How long a request may take to arrive. */
export const HTTP_REQUEST_TIMEOUT_MS = 30_000;
/** Dictation: the longest recording the server takes (16 kHz mono 16-bit WAV, about 4 minutes). */
export const DICTATION_MAX_BYTES = 8 * 1024 * 1024;
/** Dictation: how long the speech-to-text service gets to answer. */
export const DICTATION_TIMEOUT_MS = 60_000;
export const HSTS_HEADER_VALUE = 'max-age=31536000';
/** Sent with every standalone response. 'unsafe-inline' styles: React and xterm set
 *  them; blob: is the radio's timer worker and picked files. */
export const SECURITY_HEADERS = {
  'content-security-policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "connect-src 'self' data: blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; '),
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
} as const;
