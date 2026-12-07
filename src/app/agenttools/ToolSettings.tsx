// Settings › Agent tools: a switch for each tool tri-code's MCP server offers agents, grouped as the
// app is. The server's own tools come from Rust with their descriptions; the rest are agenttools.ts's.
// A switch changed from its default is kept in `settings.agentTools`; agenttools.ts sends the off ones
// to Rust.

import { For, createResource } from "solid-js";
import { invoke } from "@tauri-apps/api/core";
import { app, setSettings } from "../../shared/state/state";
import { OnOff, Section, Setting } from "../../shared/ui/settings";
import { BUILTIN_GROUPS, BUILTIN_TITLES, TOOLS, type ToolGroup } from "./agenttools";
import { OFF_BY_DEFAULT, RISKY, setTool, toolOn } from "./pure";

type Row = { name: string; title: string; desc: string };

const GROUPS: { group: ToolGroup; note: string }[] = [
  { group: "Terminal windows", note: "Opening a Command's window also needs Agent switched on for that Command in the Commands window." },
  { group: "Worktrees", note: "Only offered in a git repo." },
  { group: "Commands", note: "Anything the Command Palette (Alt+X) runs: new windows, layout, workspaces, themes, signals and settings." },
  { group: "Windows", note: "Every window of the agent's own project, and the status line." },
  { group: "Editor", note: "Showing files to you. Agents edit files with their own tools either way." },
  { group: "Browser", note: "The project's browser windows." },
  { group: "Issues", note: "The project's Issues, through its Sources' accounts, as the Issues window uses them." },
];

/** The first sentence: enough to say what a tool does in a Setting row. */
const first = (s: string) => s.match(/^.*?[.!?](\s|$)/)?.[0].trim() ?? s;

const set = (name: string, on: boolean) => setSettings({ agentTools: setTool(app.settings.agentTools, name, on) });

export function ToolsPage() {
  const [builtin] = createResource(() => invoke<{ name: string; description: string }[]>("agent_builtin_tools").catch(() => []));
  const rows = (g: ToolGroup): Row[] => [
    ...(builtin() ?? []).filter((t) => BUILTIN_GROUPS[t.name] === g).map((t) => ({ name: t.name, title: BUILTIN_TITLES[t.name] ?? t.name, desc: first(t.description) })),
    ...TOOLS.filter((t) => t.group === g).map((t) => ({ name: t.name, title: t.title, desc: first(t.description) })),
    ...(g === "Commands" ? [{ name: RISKY, title: "Risky commands", desc: "Let run_command remove a worktree, restart to update, import a configuration or close the focused window." }] : []),
  ];
  return (
    <>
      <Section
        title="How these work"
        note={<>An agent in one of tri-code's terminals reaches these through tri-code's MCP server, and only in its own project. An agent reads the list as it starts, so one already running keeps a tool you switch off in its list, but its calls are refused. Handing back a Workflow's result is always on.</>}
      >
        <Setting label="All tools" desc="Switch every tool on or off at once. Risky commands keep their own switch." keywords="agent tools mcp all every">
          <span class="ag-acts">
            <button type="button" onClick={() => setSettings({ agentTools: toolOn(app.settings.agentTools, RISKY) ? { [RISKY]: true } : undefined })}>All on</button>
            <button
              type="button"
              onClick={() => setSettings({ agentTools: Object.fromEntries([...Object.keys(BUILTIN_GROUPS), ...TOOLS.map((t) => t.name)].map((n) => [n, false]).concat(toolOn(app.settings.agentTools, RISKY) ? [[RISKY, true]] : [])) })}
            >
              All off
            </button>
          </span>
        </Setting>
      </Section>
      <For each={GROUPS}>
        {({ group, note }) => (
          <Section title={group} note={note}>
            <For each={rows(group)}>
              {(r) => (
                <Setting
                  label={r.title}
                  desc={<>{r.desc} <code>{r.name}</code></>}
                  keywords={`agent tool mcp ${r.name.replace(/_/g, " ")} ${group}`}
                  changed={app.settings.agentTools?.[r.name] !== undefined}
                  onReset={() => set(r.name, !OFF_BY_DEFAULT.has(r.name))}
                  resetTitle={OFF_BY_DEFAULT.has(r.name) ? "Back to off" : "Back to on"}
                >
                  <OnOff label={r.title} on={toolOn(app.settings.agentTools, r.name)} set={(on) => set(r.name, on)} />
                </Setting>
              )}
            </For>
          </Section>
        )}
      </For>
    </>
  );
}
