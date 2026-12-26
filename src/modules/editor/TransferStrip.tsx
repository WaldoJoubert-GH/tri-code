// The strip under the file tree: the project's downloads and uploads, each with its progress, a
// Cancel, and Retry or Show once it ends (transfers.ts).

import { For, Show, createMemo } from "solid-js";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { type Project, envName } from "../../shared/state/state";
import { Icon } from "../../shared/ui/lucide";
import { flash } from "../../shared/ui/ui";
import { type Transfer, clearTransfers, dismissTransfer, retryTransfer, transfersOf } from "./transfers";

const size = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${(n / 1e6).toFixed(1)} MB` : n >= 1000 ? `${Math.round(n / 1000)} KB` : `${n} B`;
// A folder's total is counted before it is sent, so a file still growing can take it past the end.
const pct = (t: Transfer) => (t.total ? Math.min(100, Math.floor((t.done / t.total) * 100)) : 0);
const parent = (path: string) => path.replace(/[\\/][^\\/]*$/, "") || "/";

export function TransferStrip(props: { project: Project }) {
  const list = createMemo(() => transfersOf(props.project));
  const active = () => list().filter((t) => t.status === "run" || t.status === "wait").length;
  return (
    <Show when={list().length}>
      <section class="xstrip" aria-label="Transfers">
        <div class="xhead">
          <span role="status">{active() ? `Transferring ${active()}` : "Transfers"}</span>
          <Show when={active() < list().length}>
            <button type="button" onClick={() => clearTransfers(props.project)}>Clear</button>
          </Show>
        </div>
        <For each={list()}>
          {(t) => (
            <div class="xrow" data-status={t.status}>
              <div class="xline">
                <Icon name={t.status === "done" ? "check" : t.status === "fail" ? "triangle-alert" : t.up ? "upload" : "download"} size={13} />
                <span class="xname" title={`${t.path}\n${t.local}`}>{t.name}</span>
                <Show when={t.status === "run"}><span class="xpct">{pct(t)}%</span></Show>
                <Show when={t.status === "fail"}><button type="button" onClick={() => retryTransfer(t)}>Retry</button></Show>
                <Show when={t.status === "done" && !t.up}>
                  <button type="button" title="Show it in its folder" onClick={() => void revealItemInDir(t.local).catch((e) => flash(`can't open ${t.local}: ${e}`))}>Show</button>
                </Show>
                <button
                  type="button"
                  class="xx"
                  title={t.status === "run" || t.status === "wait" ? "Cancel" : "Remove from the list"}
                  aria-label={`${t.status === "run" || t.status === "wait" ? "Cancel" : "Remove"} ${t.name}`}
                  onClick={() => dismissTransfer(t)}
                ><Icon name="x" size={12} /></button>
              </div>
              <Show when={t.status === "run"}>
                <div class="xbar" role="progressbar" aria-label={t.name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct(t)}><i style={{ width: `${pct(t)}%` }} /></div>
              </Show>
              <div class="xnote" title={t.error}>
                <Show when={t.status !== "fail"} fallback={t.error}>
                  {t.status === "wait" ? "Waiting" : size(t.status === "done" ? t.done || t.total : t.total)}
                  {t.skipped ? `, ${t.skipped} left out` : ""}
                  {" · "}
                  {t.up ? `to ${envName(t.host)}:${parent(t.path)}` : `to ${parent(t.local)}`}
                </Show>
              </div>
            </div>
          )}
        </For>
      </section>
    </Show>
  );
}
