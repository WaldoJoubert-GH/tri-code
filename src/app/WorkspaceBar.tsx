// The toolbar's left group, in the main window and the Second Window: the workspaces, the tiling
// layout and the windows of the workspace that Screen shows.

import { For } from "solid-js";
import { type Layout, type Project, setLayout, space, wsOf } from "../shared/state/state";
import { useScreen } from "../shared/screens";
import { withKey } from "../shared/keys/keymap";
import { HoldFace } from "../shared/keys/Keys";
import { Icon } from "../shared/ui/lucide";
import { Spaces } from "./Spaces";
import { TabStrip } from "./tabs";

const LAYOUTS: { id: Layout; label: string; tip: string; icon: string }[] = [
  { id: "master", label: "Main + stack", tip: "Main + stack", icon: "layout-panel-left" },
  { id: "grid", label: "Grid", tip: "Grid", icon: "layout-grid" },
  { id: "mono", label: "Mono (centered column)", tip: "Mono", icon: "columns-3" },
];

export function WorkspaceBar(props: { project: Project }) {
  const mine = useScreen();
  const layout = () => space(props.project, wsOf(props.project, mine)).layout;
  return (
    <>
      <Spaces project={props.project} />
      <div class="sep" />
      <div class="seg" role="group" aria-label="Tiling layout">
        <For each={LAYOUTS}>
          {(l) => (
            <button aria-label={l.label} aria-pressed={layout() === l.id} title={withKey(l.tip, "layout")} onClick={() => setLayout(props.project.id, l.id, mine)}>
              <HoldFace id="layout" when={layout() === l.id}><Icon name={l.icon} size={14} /></HoldFace>
            </button>
          )}
        </For>
      </div>
      <div class="sep" />
      <TabStrip project={props.project} />
    </>
  );
}
