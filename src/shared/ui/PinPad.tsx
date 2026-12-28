// A pad to type a PIN on, by click or with the keyboard: a locked Environment's, and the WhatsApp
// Window's hidden messages. Checking the PIN is the caller's.

import { For, createSignal, onCleanup, type JSX } from "solid-js";
import { onWindows } from "../screens";
import { Icon } from "./lucide";

export function PinPad(props: {
  title: string;
  sub: string;
  /** Check it. Returns what to show when it is wrong, else "". */
  submit: (pin: string) => Promise<string>;
  /** Whether plain keys type the PIN now. Always, when unset. */
  active?: () => boolean;
  /** Under the pad. */
  children?: JSX.Element;
}): JSX.Element {
  const [pin, setPin] = createSignal("");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [shake, setShake] = createSignal(false);

  const submit = async () => {
    if (busy() || !pin()) return;
    setBusy(true);
    const problem = await props.submit(pin());
    setBusy(false);
    if (!problem) return;
    setPin("");
    setError(problem);
    setShake(true);
    setTimeout(() => setShake(false), 300);
  };
  const digit = (d: string) => {
    if (pin().length < 8) setPin(pin() + d);
    setError("");
  };

  // Plain keys type the PIN while the pad is up; nothing else on screen takes digits.
  const onKey = (e: KeyboardEvent) => {
    if (props.active && !props.active()) return;
    if (e.altKey || e.ctrlKey || e.metaKey || (e.target as HTMLElement).closest?.("input, textarea, [contenteditable]")) return;
    if (/^\d$/.test(e.key)) digit(e.key);
    else if (e.key === "Backspace") setPin(pin().slice(0, -1));
    else if (e.key === "Enter") void submit();
    else return;
    e.preventDefault();
  };
  onCleanup(onWindows("keydown", onKey));

  return (
    <div class="pin-wrap">
      <div class="pin-pad" classList={{ shake: shake() }} role="dialog" aria-label={`Unlock ${props.title}`}>
        <Icon name="lock" size={20} />
        <div class="who">{props.title}</div>
        <div class="sub">{props.sub}</div>
        <div class="dots" aria-label={`${pin().length} digits entered`}>
          <For each={Array.from({ length: Math.max(4, pin().length) })}>{(_, i) => <i classList={{ f: i() < pin().length }} />}</For>
        </div>
        <div class="keys">
          <For each={["1", "2", "3", "4", "5", "6", "7", "8", "9"]}>{(d) => <button type="button" onClick={() => digit(d)}>{d}</button>}</For>
          <button type="button" title="Delete" aria-label="Delete" onClick={() => setPin(pin().slice(0, -1))}><Icon name="delete" size={16} /></button>
          <button type="button" onClick={() => digit("0")}>0</button>
          <button type="button" title="Unlock (Enter)" aria-label="Unlock" disabled={busy()} onClick={submit}><Icon name="lock-open" size={16} /></button>
        </div>
        <div class="err" role="alert">{error()}</div>
        {props.children}
      </div>
    </div>
  );
}
