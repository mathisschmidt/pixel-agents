# Roadmap (fork)

What is asked for and not built yet, newest last. Each line is a request as it was made; a
branch that builds one removes it from here.

- **An MCP server you can place in the office.** A new furniture, drawn as a small server,
  that stands for ONE MCP server (one furniture per MCP):
  - Its light says how the MCP is doing, in the office's pixel style: lit green when it
    answers, red when it doesn't (and something in between while it is being checked, or
    never checked yet). The look is left to the build, as long as it fits the art direction.
  - Pressing it opens its panel: set the MCP up (a local one, a command run on this machine,
    or a remote one, a URL), check that it answers and that it can be used, and see what is
    wrong when it can't.
  - An **MCP tab** (the panel the server furniture opens, as the bookshelf opens the skills)
    lists every MCP the agents could use, each with its light, and is where one is created
    and given out. Each MCP is either **global** (every agent gets it), for one or more
    **roles** (every character with one of them), or for one or more **characters**.
  - A new MCP is **global** by default; giving it to roles or characters comes after. Global
    means Claude Code's own: it is added to Claude Code's user-scope MCPs
    (`claude mcp add --scope user`), so every Claude session has it, one opened in any
    terminal outside Pixel Agents too, and Pixel Agents has nothing to pass. The MCPs already in Claude Code's user
    scope show in the tab as global. Narrowing a global MCP to roles or characters takes it
    out of Claude Code's user scope; making one global again puts it back. Writing Claude
    Code's config asks first, like the hooks.
  - An MCP for roles or characters is passed at launch, when an agent starts or wakes: those
    of its character's roles and those of its character (Claude Code: `--mcp-config`, on top
    of the user-scope ones, so never `--strict-mcp-config`). A running agent keeps what it
    started with.
