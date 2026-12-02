# Agent windows: the tri-code MCP server

`tri-code.mjs` lets an agent in a tri-code terminal open, read, type into, wait on and close the
terminal windows of its own project or worktree. It has no dependencies; it needs Node, which
Claude Code already runs on.

## Set up

Open a project and tri-code offers to install it for each agent it finds on this machine (Claude,
pi). Settings › Agents shows the state and can install, update the path, or remove it. The answer
is remembered, so the question is asked once.

By hand, the same registration is:

```sh
claude mcp add --scope user tri-code -- node "<path to this repo>/mcp/tri-code.mjs"
pi mcp add tri-code --exposure direct -- node "<path to this repo>/mcp/tri-code.mjs"
```

`--exposure direct` makes pi show the nine tools to the agent directly (its default, `codemode`,
hides them behind code mode). The agent gets them as `mcp__tri-code__open_window`, `list_windows`,
`status`, `read`, `send`, `wait_for`, `close_window`, `create_worktree` and `workflow_return`. They only work from a terminal that
tri-code started: the terminal carries its own token, which names its project.

## What an agent can do

- **Open** only the project's Commands with **Agent** switched on in the Commands window (the
  `agent` / `off` toggle on each row). Web apps and raw shell commands are never opened for an agent.
- **See and drive** only the windows of its own project or worktree. Other projects, and other
  worktrees of the same repo, are invisible to it.
- **Close** only windows an agent opened. Your own windows stay yours.
- **Make a Worktree and follow it** with `create_worktree`, in a git repo. tri-code makes the
  checkout, runs the repo's saved setup script in its own window and moves the agent's window to the
  new Worktree with its program still running. If the branch already has a Worktree, the window moves
  to that one. Claude then switches its working directory with `EnterWorktree` and the returned path.
  pi can't change folder while it runs, so when its turn ends tri-code restarts it in the Worktree on
  a fork of its conversation (`pi --fork`). That needs a plain `pi` Command from tri-code: a `pi`
  typed in a shell stays in its folder and is told to use full paths. A folder that isn't a repo is
  refused: make its copy with New worktree.
- **Hand back a Workflow result** with `workflow_return`, when a Workflow's Agent Node gave it a task:
  `{"status": "done", ...}` with the fields the task asked for, or `"blocked"` with `notes`. The run
  waiting on that window takes it; an agent without the tool can end its turn with the same JSON in a
  ```json block instead.

The endpoint listens on `127.0.0.1` only, on port 7521, or the first free one of 7531 to 7539 when another tri-code has it. Remote (ssh) projects are not covered yet: their
agents can't reach a loopback endpoint on this machine.
