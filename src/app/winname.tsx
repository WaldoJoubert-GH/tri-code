// A window's name in its title bar. A terminal's is a button: a click (or a click on its Tab Strip
// tab while it is focused) turns it into a field. Enter or clicking away saves, Escape cancels, an
// empty field goes back to the Command's name. Chosen from design/agent-names.html (title B: the
// name alone, the Command in its tooltip).

import { Show, createSignal } from "solid-js";
import { type Project, type Tab, agentOf, setTabLabel, tabName } from "../shared/state/state";
import { WINDOW_NAME_MAX } from "../shared/agentnames";
import { flash } from "../shared/ui/ui";

/** The window whose name is being edited, by tab id. */
export const [renaming, setRenaming] = createSignal<string | null>(null);

/** The name of the Command a window was opened from: `claude`, or `shell`. */
const commandName = (t: Tab) => agentOf(t)?.name || t.name || "shell";

export function WinName(props: { project: Project; tab: Tab }) {
  const t = () => props.tab;
  const commit = (value: string) => {
    if (renaming() !== t().id) return;
    setRenaming(null);
    const was = tabName(t());
    const v = value.trim();
    if (v === (t().label ?? "")) return;
    setTabLabel(props.project.id, t().id, v);
    flash(v ? `${was} is now “${v.slice(0, WINDOW_NAME_MAX)}”` : `${was} → ${commandName(t())}`);
  };
  return (
    <Show when={t().kind === "term"} fallback={<span class="kind">{tabName(t())}</span>}>
      <Show
        when={renaming() === t().id}
        fallback={
          <span class="kind win-name" title={`${commandName(t())} · click to rename`} onClick={() => setRenaming(t().id)}>
            {tabName(t())}
          </span>
        }
      >
        <input
          class="win-name-edit"
          ref={(el) => requestAnimationFrame(() => { el.focus(); el.select(); })}
          value={t().label ?? ""}
          placeholder={commandName(t())}
          maxLength={WINDOW_NAME_MAX}
          spellcheck={false}
          autocomplete="off"
          aria-label={`Name for ${tabName(t())}`}
          title={`Enter saves, Escape cancels, empty is ${commandName(t())}`}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              // An IME confirms its text with Enter: that one is not ours.
              if (e.isComposing || e.keyCode === 229) return;
              commit(e.currentTarget.value);
            } else if (e.key === "Escape") {
              e.preventDefault();
              setRenaming(null);
            }
          }}
          onBlur={(e) => commit(e.currentTarget.value)}
        />
      </Show>
    </Show>
  );
}
