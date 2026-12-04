// Settings › Agents: what's in the + menu (the Welcome window's switches, looked up on PATH on each open),
// and agent windows: whether a claude tri-code starts is connected, and whether pi and a claude typed in a
// shell are set up, read from their own configs, with the action that fits: install, update the path,
// remove, or ask again after Don't ask again.

import { For, Show, onMount } from "solid-js";
import { agentNames, app, isWebApp, setAgentNames, setNameCommand } from "../../shared/state/state";
import { namesWindows, parseNames } from "../../shared/agentnames";
import { PlusMenuList, lookForAgents } from "../welcome";
import { Caps } from "../../shared/keys/Keys";
import { OnOff, Section, Setting } from "../../shared/ui/settings";
import {
  AGENT_KEYS,
  AGENT_NAMES,
  type AgentKey,
  type SetupState,
  askAgain,
  claudeConnects,
  installAgent,
  removeAgent,
  setupBusy,
  setupError,
  setupStatus,
  neverAsk,
  setClaudeConnects,
} from "./agentsetup";

const LABEL: Record<SetupState, string> = { missing: "not set up", installed: "set up", stale: "points at another path" };

function AgentRow(props: { agent: AgentKey }) {
  const info = () => setupStatus()?.[props.agent];
  const answer = () => app.agentSetup?.[props.agent];
  const label = () => {
    const i = info();
    if (!i) return "checking…";
    return i.present ? LABEL[i.state] : "not installed";
  };
  const tone = () => (info()?.state === "installed" ? "ok" : info()?.present ? "" : "warn");
  return (
    <Setting label={props.agent === "claude" ? "Claude typed in a shell" : AGENT_NAMES[props.agent]} desc={<span class={`ag-state ${tone()}`}>{label()}</span>} keywords="agent windows server mcp install set up">
      <span class="ag-acts">
        <Show when={info()?.present}>
          <Show
            when={info()?.state === "installed"}
            fallback={
              <button type="button" disabled={!!setupBusy()} onClick={() => void installAgent(props.agent)}>
                {info()?.state === "stale" ? "Update path" : "Install"}
              </button>
            }
          >
            <button type="button" disabled={!!setupBusy()} onClick={() => void removeAgent(props.agent)}>
              Remove
            </button>
          </Show>
        </Show>
        <Show
          when={props.agent !== "claude" && answer() === "never"}
          fallback={
            <Show when={props.agent !== "claude" && info()?.present && info()?.state !== "installed"}>
              <button type="button" class="reset" title="Stop asking about this agent" onClick={() => neverAsk(props.agent)}>
                Don't ask
              </button>
            </Show>
          }
        >
          <button type="button" class="reset" title="Ask again the next time a project opens" onClick={() => askAgain(props.agent)}>
            Ask again
          </button>
        </Show>
      </span>
    </Setting>
  );
}

export function AgentsPage() {
  // Looks on PATH too, and reads the agent-windows state.
  onMount(() => void lookForAgents());
  return (
    <>
      <Section title="In the + menu" note={<>Icons, hotkeys, scopes and sounds for each are in the commands window, <Caps id="agents" />.</>}>
        <Setting label="Commands in the + menu" desc="Switch each on or off. tri-code looks for them on PATH when this page opens." keywords="agent claude codex pi command plus menu new window" wide>
          <PlusMenuList />
        </Setting>
      </Section>
      <Section
        title="Window names"
        note={<>A name is a label: it never changes what a window runs. Click a window's name in its title bar to rename it; an empty name goes back to the Command's.</>}
      >
        <Setting
          label="Names" wide keywords="agent window name rename label list"
          desc="Separated by commas or lines. A new window takes the first one no window of the project has; a closed window's name is free again. Once every one is taken, windows are numbered: claude 4."
          changed={!!app.settings.agentNames} onReset={() => setAgentNames(undefined)} resetTitle="Back to the default names"
        >
          <textarea
            class="set-text"
            rows={2}
            spellcheck={false}
            aria-label="Window names"
            value={agentNames().join(", ")}
            onChange={(e) => setAgentNames(parseNames(e.currentTarget.value))}
          />
        </Setting>
        <For each={app.agents.filter((a) => !isWebApp(a))}>
          {(a) => (
            <Setting
              label={<>Name new <b>{a.name || "untitled"}</b> windows</>}
              keywords="agent window name rename label"
              changed={app.settings.nameCommands?.[a.id] !== undefined}
              onReset={() => setNameCommand(a.id, undefined)}
              resetTitle="Back to the default: on for claude and pi"
            >
              <OnOff label={`Name new ${a.name} windows`} on={namesWindows(a, app.settings.nameCommands)} set={(on) => setNameCommand(a.id, on)} />
            </Setting>
          )}
        </For>
      </Section>
      <Section
        title="Agent windows"
        note={
          <>
            An agent in a project's terminal can open, read and close that project's windows, such as a dev server. Claude is connected as tri-code starts it; pi, and a claude you type in a shell, need tri-code's server added to their own config. Only Commands with <b>Agent</b> switched on in the Commands window can be opened.
            <Show when={setupError()}> {setupError()}</Show>
          </>
        }
      >
        <Setting label="Connect Claude automatically" desc="For each claude tri-code starts from now on. Needs no setup." keywords="agent windows server mcp" changed={!claudeConnects()} onReset={() => setClaudeConnects(true)}>
          <input type="checkbox" aria-label="Connect Claude automatically" checked={claudeConnects()} onChange={(e) => setClaudeConnects(e.currentTarget.checked)} />
        </Setting>
        <For each={AGENT_KEYS}>{(k) => <AgentRow agent={k} />}</For>
      </Section>
    </>
  );
}
