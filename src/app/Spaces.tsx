// The toolbar's workspace buttons. Clicking another workspace goes there; clicking the one you
// are on opens a field to name it (design/workspace-rename.html, variant A: `1 api`). The name
// stays on the project's workspace until it is cleared: an empty field, the field's ×, or the
// right-click menu.

import { For, Show, createSignal } from "solid-js";
import {
  SPACES, SPACE_NAME_MAX, focusedTab, goSpace, screenOf, setSpaceName, spaceLabel, tabName, wsOf, type Project,
} from "../shared/state/state";
import { useScreen } from "../shared/screens";
import { SIG_TEXT, sigOf, topSig } from "../modules/signals";
import { keyOf } from "../shared/keys/keymap";
import { HoldFace } from "../shared/keys/Keys";
import { flash } from "../shared/ui/ui";
import { openCtxMenu } from "../shared/ui/ctxmenu";
import { sendWindow } from "./commands";

export function Spaces(props: { project: Project }) {
  const p = () => props.project;
  const mine = useScreen();
  /** The workspace this window shows, and the Screen that shows `i`. */
  const ws = () => wsOf(p(), mine);
  const elsewhere = (i: number) => i !== ws() && !!screenOf(p(), i);
  const [editing, setEditing] = createSignal<number | null>(null);

  const go = (i: number) => {
    const swap = elsewhere(i);
    goSpace(p().id, i, mine);
    flash(`workspace ${spaceLabel(p(), i)}${swap ? " · swapped with the other window" : ""}`);
  };

  const commit = (i: number, value: string) => {
    if (editing() !== i) return;
    setEditing(null);
    const was = p().spaces[i].name ?? "";
    const v = value.trim();
    if (v === was) return;
    setSpaceName(p().id, i, v);
    flash(v ? `workspace ${i + 1} is now “${v.slice(0, SPACE_NAME_MAX)}”` : `workspace ${i + 1} name cleared`);
  };

  const menu = (e: MouseEvent, i: number) => {
    const named = !!p().spaces[i].name;
    const f = focusedTab(p(), ws());
    openCtxMenu(e, [
      { label: `Go to workspace ${i + 1}`, kbd: keyOf(`ws-${i + 1}`), disabled: i === ws(), run: () => go(i) },
      { label: named ? "Rename…" : "Name…", run: () => { if (i !== ws()) go(i); setEditing(i); } },
      ...(named ? [{ label: "Clear name", run: () => { setSpaceName(p().id, i, ""); flash(`workspace ${i + 1} name cleared`); } }] : []),
      "sep",
      { label: f ? `Send ${tabName(f)} here` : "Send focused window here", kbd: keyOf(`send-${i + 1}`), disabled: !f || f.space === i, run: () => f && sendWindow(p(), f, i) },
    ]);
  };

  return (
    <div class="spaces" id="spaces" role="group" aria-label="Workspaces">
      <For each={Array.from({ length: SPACES }, (_, i) => i)}>
        {(i) => {
          const inWs = () => p().tabs.filter((t) => t.space === i);
          const sig = () => (screenOf(p(), i) ? null : topSig(inWs(), true));
          const name = () => p().spaces[i].name;
          const here = () => ws() === i;
          const title = () =>
            `${name() ? `${name()} · workspace ${i + 1}` : `Workspace ${i + 1}`}` +
            `${inWs().length ? ": " + inWs().map((t) => tabName(t) + (sigOf(t) ? ` (${SIG_TEXT[sigOf(t)!]})` : "")).join(", ") : " (empty)"}` +
            `${elsewhere(i) ? " · on the other window, click to swap" : ""} · ${keyOf(`ws-${i + 1}`)}${here() ? ` · click to ${name() ? "rename" : "name"}` : ""}`;
          return (
            <Show
              when={editing() === i}
              fallback={
                <button
                  data-ws={i}
                  classList={{ used: inWs().length > 0, named: !!name(), elsewhere: elsewhere(i), att: !!sig(), [`s-${sig()}`]: !!sig() }}
                  aria-current={here()}
                  title={title()}
                  onClick={() => (here() ? setEditing(i) : go(i))}
                  onContextMenu={(e) => menu(e, i)}
                >
                  <span class="n"><HoldFace id={`ws-${i + 1}`}>{i + 1}</HoldFace></span>
                  <Show when={name()}><span class="nm">{name()}</span></Show>
                </button>
              }
            >
              <span class="space-edit" data-ws={i}>
                <span class="n">{i + 1}</span>
                <input
                  ref={(el) => requestAnimationFrame(() => { el.focus(); el.select(); })}
                  value={name() ?? ""}
                  placeholder="name"
                  maxLength={SPACE_NAME_MAX}
                  spellcheck={false}
                  autocomplete="off"
                  aria-label={`Name for workspace ${i + 1}`}
                  onKeyDown={(e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") {
                      e.preventDefault();
                      // An IME confirms its text with Enter: that one is not ours.
                      if (e.isComposing || e.keyCode === 229) return;
                      commit(i, e.currentTarget.value);
                    } else if (e.key === "Escape") {
                      e.preventDefault();
                      setEditing(null);
                    }
                  }}
                  onBlur={(e) => commit(i, e.currentTarget.value)}
                />
                <button
                  class="clr"
                  title="Clear name"
                  aria-label={`Clear the name of workspace ${i + 1}`}
                  // Before the field's blur, so the blur does not save what is typed.
                  onPointerDown={(e) => { e.preventDefault(); commit(i, ""); }}
                  onClick={() => commit(i, "")}
                >
                  ×
                </button>
              </span>
            </Show>
          );
        }}
      </For>
    </div>
  );
}
