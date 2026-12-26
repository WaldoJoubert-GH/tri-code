// What a transfer asks before it starts: a name already at the target, or a folder holding files
// git ignores (transfers.ts).

import { For, Show, createSignal, onMount } from "solid-js";
import { Modal } from "../../shared/ui/Modal";
import { asked, closeTransferAsk } from "./transfers";

/** Mount once (in App). */
export function TransferAsk() {
  return (
    <Show when={asked()} keyed>
      {(q) => {
        const [all, setAll] = createSignal(false);
        let row!: HTMLDivElement;
        onMount(() => row.querySelector<HTMLElement>(".primary")?.focus());
        return (
          <Modal label={q.title} role="alertdialog" onClose={closeTransferAsk}>
            <div class="wt-dlg xask">
              <h2>{q.title}</h2>
              <p>{q.text}</p>
              <div class="xacts" ref={row}>
                <Show when={q.more}>
                  <label><input type="checkbox" checked={all()} onChange={(e) => setAll(e.currentTarget.checked)} /> Same for the other {q.more}</label>
                </Show>
                <span class="sp" />
                <For each={q.choices}>
                  {(c) => <button type="button" classList={{ primary: c.primary }} onClick={() => q.answer(c.id, all())}>{c.label}</button>}
                </For>
              </div>
            </div>
          </Modal>
        );
      }}
    </Show>
  );
}
