// The WhatsApp accounts: each one's icon and colour, and the dialog that names them, links and unlinks
// them, and hides their messages behind a PIN. The list they show in is WhatsAppPanel.tsx.

import { For, Show, createSignal, type JSX } from "solid-js";
import { PROFILE_COLORS } from "../../shared/state/state";
import { isEnter } from "../../shared/ui/enterkey";
import { Icon, toggleIconPicker } from "../../shared/ui/lucide";
import { Modal } from "../../shared/ui/Modal";
import { Seg } from "../../shared/ui/settings";
import { ask, flash } from "../../shared/ui/ui";
import { accountsOpen, addAccount, closeAccounts, editAccount, errorText, lock, lockNow, online, removeAccount, setPin, setRelock, showOnline, tryPin, wa } from "./whatsapp";
import { type Account, colorOf, usable } from "./whatsappdata";
import "./whatsapp.css";

const problem = (e: unknown) => flash(errorText(e));

/** An account's icon on its colour. */
export const Badge = (props: { account: Account; size?: number }) => (
  <span class="wa-badge" style={{ "--c": colorOf(props.account.color), "--s": `${props.size ?? 16}px` }} aria-hidden="true">
    <Icon name={props.account.icon} size={Math.round((props.size ?? 16) * 0.64)} />
  </span>
);

/** Its icon, name and colour, to change in place. */
export function AccountFields(props: { account: Account }): JSX.Element {
  const a = () => props.account;
  const edit = (patch: Parameters<typeof editAccount>[1]) => void editAccount(a(), patch).catch(problem);
  return (
    <div class="wa-ident">
      <button type="button" class="wa-pick" title="Choose an icon" aria-label={`${a().name}'s icon`} onClick={(e) => toggleIconPicker(e.currentTarget, a().icon, (icon) => edit({ icon }))}>
        <Badge account={a()} size={30} />
      </button>
      <input
        class="wa-name"
        value={a().name}
        maxlength={40}
        spellcheck={false}
        aria-label="Account name"
        onKeyDown={(e) => isEnter(e) && e.currentTarget.blur()}
        onChange={(e) => {
          const name = e.currentTarget.value.trim();
          if (name) edit({ name });
          else e.currentTarget.value = a().name;
        }}
      />
      <span class="wa-colors" role="group" aria-label={`${a().name}'s colour`}>
        <For each={PROFILE_COLORS}>
          {(c) => <button type="button" aria-pressed={a().color === c} title={c} aria-label={c} style={{ "--c": `var(--p-${c})` }} onClick={() => edit({ color: c })} />}
        </For>
        <label classList={{ on: a().color.startsWith("#") }} title="Any colour" style={{ "--c": a().color.startsWith("#") ? a().color : "transparent" }}>
          <Show when={!a().color.startsWith("#")}><Icon name="plus" size={10} /></Show>
          <input type="color" aria-label="Any colour" value={a().color.startsWith("#") ? a().color : "#7aa2f7"} onChange={(e) => edit({ color: e.currentTarget.value })} />
        </label>
      </span>
    </div>
  );
}

const digits = (el: HTMLInputElement) => (el.value = el.value.replace(/\D/g, "").slice(0, 8));

/** What the PIN form is open for: setting the first one to hide an account's messages, changing it,
 *  or giving it before an account stops hiding them. */
type Asking = { what: "set"; id: string } | { what: "change" } | { what: "show"; id: string };

function PinForm(props: { asking: Asking; done: () => void }): JSX.Element {
  const [cur, setCur] = createSignal("");
  const [pin, setNew] = createSignal("");
  const [again, setAgain] = createSignal("");
  const [error, setError] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const fresh = () => props.asking.what !== "show";
  const old = () => props.asking.what !== "set";

  async function submit(e: Event) {
    e.preventDefault();
    if (busy()) return;
    if (fresh() && pin().length < 4) return setError("Use 4 to 8 digits.");
    if (fresh() && pin() !== again()) return setError("The two PINs aren't the same.");
    setBusy(true);
    const a = props.asking;
    try {
      if (a.what === "show") {
        const wrong = await tryPin(cur());
        if (wrong) throw wrong;
        const account = wa.accounts.find((x) => x.id === a.id);
        if (account) await editAccount(account, { hide: false });
      } else {
        await setPin(pin(), a.what === "change" ? cur() : null, a.what === "set" ? a.id : null);
        flash(a.what === "set" ? "messages are hidden behind your PIN" : "PIN changed");
      }
      props.done();
    } catch (err) {
      setError(errorText(err));
      setCur("");
    }
    setBusy(false);
  }
  const Field = (p: { label: string; value: string; set: (v: string) => void; first?: boolean }) => (
    <input
      class="pin" type="password" inputmode="numeric" maxlength={8} autocomplete="off" aria-label={p.label} placeholder={p.label} value={p.value}
      ref={(el) => p.first && requestAnimationFrame(() => el.focus())}
      onInput={(e) => { p.set(digits(e.currentTarget)); setError(""); }}
    />
  );
  return (
    <form class="wa-pinform" onSubmit={(e) => void submit(e)}>
      <div class="pin-fields">
        <Show when={old()}><Field label={fresh() ? "Current PIN" : "PIN"} value={cur()} set={setCur} first /></Show>
        <Show when={fresh()}>
          <Field label="New PIN" value={pin()} set={setNew} first={!old()} />
          <Field label="PIN again" value={again()} set={setAgain} />
        </Show>
      </div>
      <Show when={error()}><p class="bad" role="alert">{error()}</p></Show>
      <div class="wa-btns">
        <button class="wa-btn wa-pri" disabled={busy()}>{{ set: "Set PIN and hide", change: "Change PIN", show: "Stop hiding" }[props.asking.what]}</button>
        <button type="button" class="wa-btn" onClick={() => props.done()}>Cancel</button>
      </div>
    </form>
  );
}

const PHASE = { off: "Not connected", linking: "Not linked", ended: "Not linked", connecting: "Connecting", online: "Connected", offline: "No connection" };

/** Unlink an account after asking. False when it is still here. */
export async function unlinkAccount(a: Account): Promise<boolean> {
  if (!(await ask(`Unlink ${a.name} from tri-code? Its copy of your chats is deleted from this computer. Your phone keeps everything.`))) return false;
  try {
    await removeAccount(a.id);
    flash(`${a.name} is unlinked`);
    return true;
  } catch (e) {
    flash(`couldn't unlink: ${errorText(e)}`);
    return false;
  }
}

function Dialog(): JSX.Element {
  const [asking, setAsking] = createSignal<Asking | null>(null);
  const askingFor = (id: string) => { const a = asking(); return a && a.what !== "change" && a.id === id ? a : null; };

  function toggle(a: Account) {
    if (asking()) setAsking(null);
    if (!a.hide && !lock().pin) return setAsking({ what: "set", id: a.id });
    if (a.hide && lock().locked) return setAsking({ what: "show", id: a.id });
    editAccount(a, { hide: !a.hide }).catch(problem);
  }

  return (
    <Modal onClose={closeAccounts} label="WhatsApp accounts">
      <div class="env-dlg wa-accts">
        <header>WhatsApp accounts<button type="button" aria-label="Close" title="Close (Esc)" onClick={closeAccounts}>×</button></header>
        <div class="body">
          <For each={wa.accounts}>
            {(a) => (
              <section aria-label={a.name}>
                <AccountFields account={a} />
                <div class="wa-acctline">
                  <span class="hint">{[a.number, PHASE[a.status.phase]].filter(Boolean).join(" · ")}</span>
                  <button type="button" class="pin-switch" role="switch" aria-checked={a.hide} onClick={() => toggle(a)}>
                    <span class="track" /> Hide messages
                  </button>
                  <Show when={a.linked || wa.accounts.length > 1}>
                    <button type="button" class="wa-btn" onClick={() => void unlinkAccount(a)}>{usable(a.status) ? "Unlink…" : "Remove…"}</button>
                  </Show>
                </div>
                <Show when={askingFor(a.id)} keyed>{(x) => <PinForm asking={x} done={() => setAsking(null)} />}</Show>
              </section>
            )}
          </For>
          <Show when={!wa.accounts.some((a) => !a.linked)}>
            <button type="button" class="wa-btn wa-addacct" onClick={() => { closeAccounts(); addAccount().catch(problem); }}><Icon name="plus" size={13} />Link another account</button>
          </Show>
          <section aria-label="Online and typing">
            <h3>Online and typing</h3>
            <div class="wa-acctline">
              <button type="button" class="pin-switch" role="switch" aria-checked={online()} onClick={() => void showOnline(!online()).catch(problem)}>
                <span class="track" /> Show when I'm online and typing
              </button>
            </div>
            <p class="note">
              While you're at a chat here, people see you online, as with WhatsApp Web, and your phone may stay quiet. WhatsApp only shows you when they're online if this is on.
            </p>
          </section>
          <section aria-label="Hidden messages">
            <h3>Hidden messages</h3>
            <p class="note">
              With Hide messages on, you still see who wrote and when. The text, photos and files show once you enter your PIN, and alerts leave the text out.
              Your chats aren't encrypted on this computer. If you forget the PIN, unlink the account and link it again.
            </p>
            <Show when={lock().pin}>
              <Show when={!lock().locked} fallback={<p class="note">Locked. Open a hidden chat and enter your PIN to change these.</p>}>
                <div class="wa-acctline">
                  <span class="hint">Lock after</span>
                  <Seg label="Lock after this long without use" value={lock().relock} items={[[1, "1 min"], [5, "5 min"], [15, "15 min"], [60, "1 hour"]] as const} set={(m) => void setRelock(m).catch(problem)} />
                  <button type="button" class="wa-btn" onClick={() => void lockNow().catch(problem)}><Icon name="lock" size={13} />Lock now</button>
                  <button type="button" class="wa-btn" onClick={() => setAsking({ what: "change" })}>Change PIN…</button>
                </div>
              </Show>
              <Show when={asking()?.what === "change" && asking()} keyed>{(x) => <PinForm asking={x} done={() => setAsking(null)} />}</Show>
            </Show>
          </section>
        </div>
      </div>
    </Modal>
  );
}

/** Mount once (in App). */
export const AccountsDialog = () => <Show when={accountsOpen()}><Dialog /></Show>;
