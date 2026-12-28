// Polls and events: how one looks in a conversation, and the form to ask a new one.

import { For, Index, Show, createSignal, onMount, type JSX } from "solid-js";
import { Icon } from "../../shared/ui/lucide";
import { flash } from "../../shared/ui/ui";
import { errorText, sendAsk, vote } from "./whatsapp";
import { type Asked, type Msg, spanOf } from "./whatsappdata";

/** A poll's options or an event's answers, to choose from. */
export function AskCard(props: { m: Msg; ask: Asked }): JSX.Element {
  const [busy, setBusy] = createSignal(false);
  const over = () => props.ask.canceled || (props.ask.end !== null && props.ask.end < Date.now());
  const most = () => Math.max(1, ...props.ask.choices.map((c) => c.who.length));
  const event = () => props.m.kind === "event";

  async function choose(name: string, on: boolean) {
    // An event's answer can be changed, but not taken back.
    if (busy() || (event() && !on)) return;
    const now = props.ask.many ? props.ask.choices.filter((c) => c.me && c.name !== name).map((c) => c.name) : [];
    setBusy(true);
    await vote(props.m, on ? [...now, name] : now).catch((e) => flash(`couldn't answer: ${errorText(e)}`));
    setBusy(false);
  }

  return (
    <div class="wa-ask">
      <b class="wa-askname"><Icon name={event() ? "calendar" : "chart-bar-big"} size={14} />{props.m.text || (event() ? "Event" : "Poll")}</b>
      <Show when={event()} fallback={<small>{over() ? "This poll has ended" : props.ask.many ? "Choose one or more" : "Choose one"}</small>}>
        <Show when={props.ask.canceled}><small class="wa-bad">Canceled</small></Show>
        <Show when={props.ask.start}>{(t) => <small>{spanOf(t(), props.ask.end)}</small>}</Show>
        <Show when={props.ask.place}><small>{props.ask.place}</small></Show>
        <Show when={props.ask.about}><p>{props.ask.about}</p></Show>
      </Show>
      <div class="wa-choices" role="group" aria-label={props.m.text}>
        <For each={props.ask.choices}>
          {(c) => (
            <button
              type="button"
              aria-pressed={c.me}
              disabled={over() || busy()}
              title={c.who.join(", ") || "Nobody yet"}
              style={{ "--part": `${(c.who.length / most()) * 100}%` }}
              onClick={() => void choose(c.name, !c.me)}
            >
              <Icon name={c.me ? "circle-check" : "circle"} size={13} />
              <span class="wa-grow">{c.name}</span>
              <span class="wa-num2">{c.who.length || ""}<span class="wa-vh"> {c.who.length === 1 ? "vote" : "votes"}</span></span>
            </button>
          )}
        </For>
      </div>
    </div>
  );
}

const local = (t: number) => new Date(t - new Date(t).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** Ask a new poll or plan an event in `chat`. */
export function AskForm(props: { kind: "poll" | "event"; chat: string; done: (sent: boolean) => void }): JSX.Element {
  const [name, setName] = createSignal("");
  const [options, setOptions] = createSignal(["", ""]);
  const [many, setMany] = createSignal(false);
  const [start, setStart] = createSignal(local(Math.ceil(Date.now() / 3_600_000) * 3_600_000));
  const [place, setPlace] = createSignal("");
  const [about, setAbout] = createSignal("");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  let first!: HTMLInputElement;
  onMount(() => first.focus());
  const poll = () => props.kind === "poll";

  function option(i: number, v: string) {
    const l = options().with(i, v);
    // There is always an empty one to go on with.
    if (l.every((o) => o.trim()) && l.length < 12) l.push("");
    setOptions(l);
  }
  async function submit(e: Event) {
    e.preventDefault();
    if (busy()) return;
    const at = new Date(start()).getTime();
    if (!poll() && Number.isNaN(at)) return setError("Choose when it starts.");
    setBusy(true);
    try {
      await sendAsk(props.chat, name(), poll()
        ? { options: options(), many: many(), start: null, end: null, place: null, about: null, link: null, canceled: false }
        : { options: [], many: false, start: at, end: null, place: place(), about: about(), link: null, canceled: false });
      props.done(true);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  }

  return (
    <form class="wa-form" aria-label={poll() ? "New poll" : "New event"} onSubmit={(e) => void submit(e)}>
      <input ref={first} aria-label={poll() ? "Question" : "Event name"} placeholder={poll() ? "Ask a question" : "Event name"} maxlength={255} value={name()} onInput={(e) => setName(e.currentTarget.value)} />
      <Show
        when={poll()}
        fallback={
          <>
            <input type="datetime-local" aria-label="Starts" value={start()} onInput={(e) => setStart(e.currentTarget.value)} />
            <input aria-label="Place" placeholder="Place (optional)" maxlength={255} value={place()} onInput={(e) => setPlace(e.currentTarget.value)} />
            <input aria-label="Details" placeholder="Details (optional)" maxlength={2000} value={about()} onInput={(e) => setAbout(e.currentTarget.value)} />
          </>
        }
      >
        <Index each={options()}>
          {(o, i) => <input aria-label={`Option ${i + 1}`} placeholder={`Option ${i + 1}`} maxlength={100} value={o()} onInput={(e) => option(i, e.currentTarget.value)} />}
        </Index>
        <label class="wa-check"><input type="checkbox" checked={many()} onChange={(e) => setMany(e.currentTarget.checked)} />People can choose more than one</label>
      </Show>
      <Show when={error()}><p class="wa-err" role="alert">{error()}</p></Show>
      <div class="wa-btns">
        <button class="wa-btn wa-pri" disabled={busy()}>{poll() ? "Send poll" : "Send event"}</button>
        <button type="button" class="wa-btn" onClick={() => props.done(false)}>Cancel</button>
      </div>
    </form>
  );
}
