// The menu under the git window's branch chip: find a branch and switch to it, or make one. Changes
// come along when git allows it; when it refuses, or an agent is at work in the folder, the menu
// asks first. A branch checked out in another folder opens that Worktree instead.
// Chosen from design/branch-switch-prototype.html (variant A).

import { For, Show, createEffect, createMemo, createSignal, on, onMount, type JSX } from "solid-js";
import { type Project, repoOf } from "../../shared/state/state";
import { sigOf } from "../../shared/sigs";
import { ago } from "../../shared/text/ago";
import { isEnter } from "../../shared/ui/enterkey";
import { Icon } from "../../shared/ui/lucide";
import { flash } from "../../shared/ui/ui";
import { loadWorktrees, openCheckout, openNewWorktree } from "../worktrees";
import { type BranchRef, type BranchRow, type Checkout, branchRows } from "./branches";
import { type SwitchHow, gitOf, readBranches, switchBranch } from "./git";

const HEAD: Record<BranchRow["kind"], string> = { local: "Local", elsewhere: "In another worktree: opens it", remote: "Only on a remote", new: "New" };
const ICON: Record<BranchRow["kind"], string> = { local: "git-branch", elsewhere: "folder-git-2", remote: "cloud", new: "plus" };

export default function BranchMenu(props: { project: Project; at: { x: number; y: number }; onClose: () => void }): JSX.Element {
  const p = () => props.project;
  const g = () => gitOf(p().id);
  const from = () => g().status?.branch ?? null;
  const [list, setList] = createSignal<{ branches: BranchRef[]; checkouts: Checkout[] } | null>(null);
  const [error, setError] = createSignal("");
  const [query, setQuery] = createSignal("");
  const [cursor, setCursor] = createSignal(0);
  /** The branch being asked about, and the changed files that keep git from switching to it. */
  const [ask, setAsk] = createSignal<{ row: BranchRow; files: string[] } | null>(null);
  const rows = createMemo(() => (list() ? branchRows(list()!.branches, list()!.checkouts, from(), query()) : []));
  let listEl: HTMLDivElement | undefined;

  onMount(() => void readBranches(p()).then(setList, (e) => setError(String(e).split("\n")[0])));
  createEffect(on(cursor, () => listEl?.querySelector(".at")?.scrollIntoView({ block: "nearest" }), { defer: true }));

  /** An agent mid-task here: working, or waiting for an answer. */
  const agentBusy = () => p().tabs.some((t) => ["working", "blocked"].includes(sigOf(t) ?? ""));
  const busy = () => !!g().working;

  const go = async (row: BranchRow, how: SwitchHow) => {
    if (busy()) return;
    const r = await switchBranch(p(), row, how);
    if (r?.state === "blocked") setAsk({ row, files: r.files });
    else {
      props.onClose();
      // The sidebar names a checkout by its branch.
      if (!g().repo) void loadWorktrees(repoOf(p()));
    }
  };
  const pick = (row: BranchRow | undefined) => {
    if (!row || busy()) return;
    if (row.kind === "elsewhere") {
      props.onClose();
      return void openCheckout(p(), row.name, row.path!);
    }
    if (g().status?.op) return flash(`finish or abort the ${g().status!.op} first`);
    if (agentBusy()) return void setAsk({ row, files: [] });
    void go(row, "plain");
  };
  /** The list is walked from the search box: arrows move, Enter picks. */
  const onKey = (e: KeyboardEvent) => {
    const n = rows().length;
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && n) {
      e.preventDefault();
      setCursor((cursor() + (e.key === "ArrowDown" ? 1 : -1) + n) % n);
    } else if (isEnter(e)) {
      e.preventDefault();
      pick(rows()[cursor()]);
    }
  };

  const Opt = (o: { icon: string; name: string; sub: string; focus?: boolean; run: () => void }) => (
    <button class="g-swopt" disabled={busy()} ref={(el) => o.focus && queueMicrotask(() => el.focus())} onClick={o.run}>
      <Icon name={o.icon} /><b>{o.name}</b><small>{o.sub}</small>
    </button>
  );
  const WorktreeOpt = (o: { row: BranchRow }) => (
    // New worktree copies a whole folder of repos, not one repo in it.
    <Show when={!g().repo}>
      <Opt icon="git-branch-plus" name="Open in a new worktree" sub="This folder stays exactly as it is"
        run={() => { props.onClose(); openNewWorktree(p(), { name: o.row.name, existing: o.row.kind !== "new" }); }} />
    </Show>
  );

  return (
    <div class="g-menu g-destmenu g-swmenu" role="dialog" aria-label="Switch branch" style={{ left: `${props.at.x}px`, top: `${props.at.y}px` }}>
      <Show when={ask()} keyed fallback={
        <>
          <input class="g-in g-destq" placeholder="Find or create a branch" aria-label="Find or create a branch" value={query()} spellcheck={false} autocomplete="off"
            ref={(el) => queueMicrotask(() => el.focus())} onInput={(e) => { setQuery(e.currentTarget.value); setCursor(0); }} onKeyDown={onKey} />
          <div class="g-destlist" ref={(el) => (listEl = el)}>
            <Show when={list()} fallback={<div class="g-hint pad" classList={{ bad: !!error() }}>{error() || "Reading branches…"}</div>}>
              <For each={rows()} fallback={<div class="g-hint pad">{query().trim() ? "No other branch matches." : "No other branches. Type a name to make one."}</div>}>
                {(r, i) => (
                  <>
                    <Show when={r.kind !== rows()[i() - 1]?.kind}><div class="g-group">{HEAD[r.kind]}</div></Show>
                    <button classList={{ at: i() === cursor() }} disabled={busy()} title={r.path ?? (r.remote ? `Makes a local ${r.name} tracking ${r.remote}/${r.name}` : r.name)} onClick={() => pick(r)}>
                      <Icon name={ICON[r.kind]} size={13} />
                      <Show when={r.kind === "new"} fallback={<span class="nm">{r.name}</span>}>
                        <span class="ell">Create <span class="nm">{r.name}</span> from {from() ?? "here"}</span>
                      </Show>
                      <Show when={r.remote}><span class="g-swtag">{r.remote}</span></Show>
                      <Show when={r.at}><span class="when">{ago(r.at * 1000, "long")}</span></Show>
                    </button>
                  </>
                )}
              </For>
            </Show>
          </div>
        </>
      }>
        {(a) => (
          <div class="g-swask">
            <div class="g-row">
              <button class="g-btn sm" onClick={() => setAsk(null)}><Icon name="arrow-left" size={13} />Back</button>
              <span class="nm" title={a.row.name}>{a.row.name}</span>
            </div>
            <Show when={agentBusy()}>
              <div class="warn"><Icon name="triangle-alert" size={13} />
                <span>An agent is working in this folder. {a.row.kind === "new" ? "Its next commits will go to the new branch." : "Its files will change under it."}</span>
              </div>
            </Show>
            <Show when={a.files.length} fallback={
              <Opt focus icon="git-branch" name={a.row.kind === "new" ? "Create anyway" : "Switch anyway"} sub={g().status?.files.length ? "Your changes come along" : "The working tree is clean"} run={() => void go(a.row, "plain")} />
            }>
              <div>{a.files.length === 1 ? "A changed file also differs" : `${a.files.length} changed files also differ`} there, so git won't switch:</div>
              <ul>
                <For each={a.files.slice(0, 5)}>{(f) => <li title={f}>{f}</li>}</For>
                <Show when={a.files.length > 5}><li>and {a.files.length - 5} more</li></Show>
              </ul>
              <Opt focus icon="archive" name="Stash and switch" sub="All your changes stay in Stashes" run={() => void go(a.row, "stash")} />
              <Opt icon="arrow-right" name="Take them along" sub="Stash, switch, then put them back. May leave conflicts to fix" run={() => void go(a.row, "take")} />
            </Show>
            <WorktreeOpt row={a.row} />
          </div>
        )}
      </Show>
    </div>
  );
}
