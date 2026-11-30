// Settings › Agents: what's in the + menu (the Welcome window's switches, looked up on PATH on each open),
// and whether Claude and pi have agent windows set up, read from their own configs, with the action that
// fits: install, update the path, remove, or ask again after Don't ask again.

import { For, Show, onMount } from "solid-js";
import { app } from "../../shared/state/state";
import { PlusMenuList, lookForAgents } from "../welcome";
import { Caps } from "../../shared/keys/Keys";
import { Section, Setting } from "../../shared/ui/settings";
import {
  AGENT_KEYS,
  AGENT_NAMES,
  type AgentKey,
  type SetupState,
  askAgain,
  installAgent,
  removeAgent,
  setupBusy,
  setupError,
  setupStatus,
  neverAsk,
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
    <Setting label={AGENT_NAMES[props.agent]} desc={<span class={`ag-state ${tone()}`}>{label()}</span>} keywords="agent windows server mcp install set up">
      <span class="ag-acts">
        <Show when={info()?.present}>
          <Show
            when={info()?.state === "installed"}
            fallback={
              <button type="button" disabled={!setupStatus()?.node || !!setupBusy()} onClick={() => void installAgent(props.agent)}>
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
          when={answer() === "never"}
          fallback={
            <Show when={info()?.present && info()?.state !== "installed"}>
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
        title="Agent windows"
        note={
          <>
            An agent in a project's terminal can open, read and close that project's windows, such as a dev server. Setting it up registers a server with the agent's own config. Only Commands with <b>Agent</b> switched on in the Commands window can be opened.
            <Show when={setupStatus() && !setupStatus()!.node}> Node isn't on PATH, so the server can't run. Install Node to set up agent windows.</Show>
            <Show when={setupError()}> {setupError()}</Show>
          </>
        }
      >
        <For each={AGENT_KEYS}>{(k) => <AgentRow agent={k} />}</For>
      </Section>
    </>
  );
}
