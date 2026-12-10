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
  - An agent gets, when it starts or wakes, the global MCPs, those of its character's roles
    and those of its character: passed at launch, so it uses exactly those (Claude Code:
    `--mcp-config` with `--strict-mcp-config`). A running agent keeps what it started with.
