# Roadmap (fork)

What is asked for and not built yet, newest last. Each line is a request as it was made; a
branch that builds one removes it from here.

- **Data folder you can change.** Everything Pixel Agents keeps (layout, characters, tasks,
  skills, quick tasks…) lives in `~/.pixel-agents/`; let it be put elsewhere (a flag such as
  `--data-dir`, or an environment variable).
- **A task board per room.** Several task boards, each belonging to the room (Area) it stands
  in: a task added on one defaults to that room's role, and each room has its own default name
  for the agents that work in it.
- **Pressing a task opens it, to read and change.** On the board, pressing a task shows the
  whole task (title, details, role, agent, dates) instead of the controls shown today, and
  lets you change any of it: its role, its text, add more to it.
- **The character follows its open terminal.** While an agent's terminal is the one open on
  the right, its character stops where it is, turns to face the user and waits, and the camera
  centres on it; with no terminal of its open, it moves about as it likes. Submitting a prompt
  there sends it running to its desk (a run animation) if it isn't there, and it starts working
  once seated (at once if it already is).
