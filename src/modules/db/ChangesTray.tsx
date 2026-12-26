// The Changes tray (design/database-editing-prototype.html, variant C): every Pending Edit in every
// table, listed beside the grid. Each can be taken back on its own; Apply writes them together.

import { For, Show, createMemo, type JSX } from "solid-js";
import { Icon } from "../../shared/ui/lucide";
import { KeyText } from "../../shared/keys/Keys";
import {
  type DbConn, type Pointing, type Problem, type Win, apply, deletePointing, discard, dropChange, goToChange, keepPointed, pendingTotal, problemsOf, review, selOf, settles, stepId,
  stepsOf, undo,
} from "./db";
import { type Cell, type Step, cellText } from "./dbsql";

const MARK = { add: "+", edit: "~", delete: "−" } as const;
/** Changes listed per table: an import can stage thousands. */
const SHOWN = 200;

const plural = (n: number, one: string) => `${n.toLocaleString()} ${n === 1 ? one : `${one}s`}`;

/** A row by something a person would know it by: its name-like column, else its key. */
function rowName(w: Win, id: string, row: Record<string, Cell>): string {
  const s = w.structs[id];
  const label = ["name", "title", "label", "email", "username", "slug"].find((c) => typeof row[c] === "string" && row[c]);
  const key = (s?.key ?? []).map((k) => cellText(row[k] ?? null)).join(", ");
  if (label) return `${row[label] as string}${key ? ` · ${key}` : ""}`;
  return key ? `${s!.key.join(", ")} ${key}` : "row";
}

export function ChangesTray(props: { tabId: string; conn: DbConn; win: Win; sql: boolean; onSql: (v: boolean) => void; onHide: () => void }): JSX.Element {
  const id = props.tabId;
  const w = () => props.win;
  const list = createMemo(() => stepsOf(props.conn.kind, w()));
  const problems = createMemo(() => problemsOf(props.conn.kind, w()));
  const blocking = () => w().pointing.filter((p) => !settles(p.ref));
  const prod = () => props.conn.tag === "prod";
  /** By table, in the order the tables were first changed. */
  const tables = createMemo(() => Object.keys(w().pending).map((t) => ({ t, steps: list().filter((s) => s.id === t) })).filter((g) => g.steps.length));
  const doubts = () => problems().length + blocking().length;
  const go = () => (prod() ? review(props.conn, id) : void apply(props.conn, id));

  return (
    <aside class="db-tray" aria-label="Changes">
      <div class="db-tray-h">
        <b class="db-grow">Changes{list().length ? ` · ${list().length.toLocaleString()}` : ""}</b>
        <Show when={list().length}>
          <button class="db-btn db-ghost" onClick={() => props.onSql(!props.sql)}>{props.sql ? "Show values" : props.conn.kind === "mongo" ? "Show commands" : "Show SQL"}</button>
        </Show>
        <button class="db-ib" title="Hide the changes" onClick={props.onHide}><Icon name="x" size={13} /></button>
      </div>
      <div class="db-tray-b">
        <Show when={w().applyError}>
          {(e) => <div class="db-note bad" role="alert"><Icon name="triangle-alert" size={13} /><div class="mono">{e()}</div></div>}
        </Show>
        <For each={w().pointing}>{(p) => <PointingNote tabId={id} win={w()} p={p} />}</For>
        <For each={problems().slice(0, 5)}>{(p) => <ProblemNote tabId={id} win={w()} p={p} />}</For>
        <Show when={problems().length > 5}><div class="muted small db-tray-more">and {problems().length - 5} more like these</div></Show>
        <Show when={list().length} fallback={
          <div class="db-dim center">
            No changes yet.
            <br /><br />
            Edit a cell, add a row, or point at a row's number to delete it. Changes from every table collect here until you apply them.
          </div>
        }>
          <For each={tables()}>
            {(g) => (
              <section>
                <h4><span class="db-grow">{selOf(w(), g.t)?.name ?? g.t}</span><span class="db-c">{g.steps.length.toLocaleString()}</span></h4>
                <For each={g.steps.slice(0, SHOWN)}>{(s) => <Row tabId={id} win={w()} step={s} sql={props.sql} />}</For>
                <Show when={g.steps.length > SHOWN}><div class="muted small db-tray-more">and {(g.steps.length - SHOWN).toLocaleString()} more</div></Show>
              </section>
            )}
          </For>
        </Show>
      </div>
      <Show when={pendingTotal(w())}>
        <div class="db-tray-f">
          <button class="db-btn db-ghost" disabled={w().applying} onClick={() => undo(id)}>Undo <KeyText text="Mod+Z" /></button>
          <span class="db-grow" />
          <button class="db-btn" disabled={w().applying} onClick={() => discard(id)}>Discard all</button>
          <button
            class="db-btn" classList={{ "db-pri": !prod(), "db-danger": prod() }} disabled={w().applying || !list().length} onClick={go}
            title={doubts() ? "The database will likely refuse this. If it does, nothing is written." : undefined}
          >
            <Show when={w().applying}><Icon name="loader" size={12} class="spin" /></Show>
            {prod() ? "Apply to prod…" : doubts() ? "Apply anyway" : `Apply ${list().length.toLocaleString()}`}
          </button>
        </div>
      </Show>
    </aside>
  );
}

function Row(props: { tabId: string; win: Win; step: Step; sql: boolean }): JSX.Element {
  const s = () => props.step;
  const p = () => props.win.pending[s().id];
  const edit = () => p()?.edits[s().at];
  const row = (): Record<string, Cell> => (s().change === "add" ? p()?.added[Number(s().at)] : s().change === "edit" ? edit()?.row : p()?.deleted[s().at]) ?? {};
  const given = () => Object.entries(row()).filter(([, v]) => v !== null && v !== "").slice(0, 4);
  return (
    <div class={`db-chg ${s().change}`} classList={{ refused: props.win.refused === stepId(s()) }}>
      <span class="mk" aria-hidden="true">{MARK[s().change]}</span>
      <button class="db-chg-m" title="Show the row" aria-label={`Show the ${s().change === "add" ? "new" : s().change === "edit" ? "changed" : "deleted"} row`} onClick={() => void goToChange(props.tabId, s().id, s().change, s().at)}>
        <span class="n">{s().change === "add" ? "New row" : rowName(props.win, s().id, row())}</span>
        <Show when={!props.sql} fallback={<span class="d">{s().text.slice(0, 600)}</span>}>
          <Show when={s().change === "edit"}>
            <For each={Object.keys(edit()?.set ?? {})}>
              {(c) => <span class="d">{c} <s>{cellText(row()[c] ?? null).slice(0, 80)}</s> → <b>{cellText(edit()!.set[c]).slice(0, 80)}</b></span>}
            </For>
          </Show>
          <Show when={s().change === "add"}>
            <span class="d">{given().length ? given().map(([, v]) => cellText(v).slice(0, 40)).join(", ") : "every column takes its default"}</span>
          </Show>
        </Show>
      </button>
      <button class="db-ib" title="Take this change back" onClick={() => dropChange(props.tabId, s().id, s().change, s().at)}><Icon name="undo-2" size={13} /></button>
    </div>
  );
}

function ProblemNote(props: { tabId: string; win: Win; p: Problem }): JSX.Element {
  const where = () => {
    const p = props.win.pending[props.p.id];
    return props.p.change === "add" ? "New row" : rowName(props.win, props.p.id, p?.edits[props.p.at]?.row ?? {});
  };
  return (
    <div class="db-note">
      <Icon name="triangle-alert" size={13} />
      <div>
        {where()} in {selOf(props.win, props.p.id)?.name}: {props.p.msg}.
        <div class="db-row"><button class="db-btn" onClick={() => void goToChange(props.tabId, props.p.id, props.p.change, props.p.at)}>Go to row</button></div>
      </div>
    </div>
  );
}

function PointingNote(props: { tabId: string; win: Win; p: Pointing }): JSX.Element {
  const p = () => props.p;
  const one = () => p().count === 1 && !p().more;
  const rows = () => `${plural(p().count, "row").replace(" ", p().more ? "+ " : " ")} in ${p().ref.table}`;
  const here = () => selOf(props.win, p().id)?.name ?? p().id;
  return (
    <Show when={!settles(p().ref)} fallback={
      <div class="db-note info">
        <Icon name="info" size={13} />
        <div>
          {rows()} {one() ? "points" : "point"} at the {here()} rows you're deleting.{" "}
          {/^cascade$/i.test(p().ref.onDelete) ? `The database deletes ${one() ? "it" : "them"} too.` : `The database resets ${p().ref.cols.join(", ")} on ${one() ? "it" : "them"}.`}
        </div>
      </div>
    }>
      <div class="db-note">
        <Icon name="triangle-alert" size={13} />
        <div>
          {rows()} still {one() ? "points" : "point"} at the {here()} rows you're deleting.
          <div class="db-row">
            <button class="db-btn" onClick={() => void deletePointing(props.tabId, p().id)}><Icon name="trash-2" size={12} />Delete {one() ? "it" : "those"} too</button>
            <button class="db-btn" onClick={() => void keepPointed(props.tabId, p())}>Keep the {here()} rows</button>
          </div>
        </div>
      </div>
    </Show>
  );
}
