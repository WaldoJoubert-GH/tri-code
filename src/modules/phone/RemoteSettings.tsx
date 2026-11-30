// Settings › Remote: turn Remote Control on, pick how phones reach it (Tailscale, the local network
// or only this computer) and its ports, pair phones and pick which signals push to them.
// Chosen from design/remote-control.html (desktop variant B).

import { For, Show, createSignal, onCleanup } from "solid-js";
import { EVENTS } from "../signals";
import {
  type PhoneReach, cancelPairing, forgetPhone, pairPhone, phoneBusy, phoneError, phonePairing, phoneStatus, pushesFor, setPhoneConfig, setPushFor,
  startPhone, stopPhone, testPush,
} from "./phone";
import { copyText } from "../../shared/ui/clipboard";
import { Icon } from "../../shared/ui/lucide";
import { flash } from "../../shared/ui/ui";
import { ago as agoAt } from "../../shared/text/ago";
import { Section, Setting } from "../../shared/ui/settings";

/** "5 minutes ago": when a phone was last seen, in seconds since the epoch. */
const ago = (secs: number) => agoAt(secs * 1000, "long");

function Pairing() {
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(timer));
  const left = () => Math.max(0, Math.round(((phonePairing()?.until ?? 0) - now()) / 1000));
  return (
    <Show when={phonePairing()}>
      {(p) => (
        <div class="rc-pair">
          <div class="rc-qr" innerHTML={p().qr} />
          <div class="rc-pair-text">
            <Show
              when={left() > 0}
              fallback={<p>That code has expired.</p>}
            >
              <p>Scan with your phone's camera, or open the address on the phone and type the code:</p>
              <div class="rc-code">{p().code.slice(0, 3)} {p().code.slice(3)}</div>
              <p class="rc-dim">Expires in {Math.floor(left() / 60)}:{String(left() % 60).padStart(2, "0")}. On an iPhone, add the page to the Home Screen before pairing; it pairs when it opens from there.</p>
            </Show>
            <div class="rc-actions">
              <button type="button" class="rc-btn" onClick={pairPhone}>New code</button>
              <button type="button" class="rc-btn ghost" onClick={cancelPairing}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </Show>
  );
}

const REACHES: [PhoneReach, string, string][] = [
  ["tailscale", "Tailscale", "HTTPS on your tailnet, with notifications. Needs Tailscale on this computer and the phone, with HTTPS certificates on for the tailnet."],
  ["lan", "Local network", "Plain HTTP on this computer's Wi-Fi or Ethernet address. No notifications, and anyone on the same network can read what is sent."],
  ["local", "Only this computer", "Listens on 127.0.0.1 only, for a tunnel or reverse proxy of your own (cloudflared, ngrok, a VPN). Notifications work when it gives HTTPS."],
];

/** A port box: saved when it loses focus or on Enter, and put back if tri-code refused it. */
function PortField(props: { label: string; value: number; save: (n: number) => Promise<void> }) {
  return (
    <Setting label={props.label} keywords="port network">
      <span class="px">
        <input
          type="number" min={1} max={65535} value={props.value} disabled={phoneBusy()} aria-label={props.label}
          onChange={(e) => {
            const el = e.currentTarget, n = Math.round(+el.value);
            if (!el.value || n === props.value) return void (el.value = String(props.value));
            void props.save(n).then(() => (el.value = String(props.value)));
          }}
        />
      </span>
    </Setting>
  );
}

function Connection() {
  const s = phoneStatus;
  return (
    <Section
      title="Connection"
      note={
        <>
          Changing these serves again at the new address, if it is on. A phone opens the new address and pairs there once, since each
          address keeps its own sign-in.{s().reach === "lan" ? " The first time, Windows or macOS may ask to let tri-code accept connections." : ""}
        </>
      }
    >
      <Setting label="How phones reach it" wide keywords="tailscale tailnet local network lan wifi tunnel https">
        <div class="radios">
          <For each={REACHES}>
            {([reach, name, about]) => (
              <label class="radio">
                <input type="radio" name="rc-reach" checked={s().reach === reach} disabled={phoneBusy()} onChange={() => void setPhoneConfig({ reach })} />
                <span>{name}<small>{about}</small></span>
              </label>
            )}
          </For>
        </div>
      </Setting>
      <PortField label="Port on this computer" value={s().port} save={(port) => setPhoneConfig({ port })} />
      <Show when={s().reach === "tailscale"}>
        <PortField label="Tailnet HTTPS port" value={s().tsPort} save={(tsPort) => setPhoneConfig({ tsPort })} />
      </Show>
      <Show when={s().reach === "local"}>
        <Setting label="Address your tunnel gives" keywords="tunnel proxy url cloudflared ngrok">
          <input
            class="set-input mono" placeholder={`http://127.0.0.1:${s().port}`} value={s().address} disabled={phoneBusy()} spellcheck={false} aria-label="Address your tunnel gives"
            onChange={(e) => {
              const el = e.currentTarget;
              if (el.value.trim() === s().address) return;
              void setPhoneConfig({ address: el.value }).then(() => (el.value = s().address));
            }}
          />
        </Setting>
      </Show>
    </Section>
  );
}

export function RemotePage() {
  const on = () => !!phoneStatus().url;
  return (
    <>
      <Section
        title="Remote control"
        note={
          <>
            {{
              tailscale: "Only your tailnet can reach the page.",
              lan: "Anything on your local network can reach the page; a phone still needs a pair code to use it.",
              local: "Only this computer can reach the page, and whatever you put in front of it.",
            }[phoneStatus().reach]}{" "}
            Each phone pairs once. Phones see the projects of unlocked Environments and their windows, watch any terminal and can type into
            it. Remote control stays on across restarts until you turn it off.
          </>
        }
      >
        <Setting
          label="Serve tri-code to your phone" keywords="phone mobile remote control serve"
          desc={phoneBusy() ? (on() ? "working…" : "starting…") : on() ? "On" : "Off"}
          below={<Show when={phoneError()}><p class="set-err">{phoneError()}</p></Show>}
        >
          <button
            type="button"
            class="rc-switch"
            role="switch"
            aria-checked={on()}
            aria-label="Serve tri-code to your phone"
            disabled={phoneBusy()}
            onClick={() => (on() ? stopPhone() : startPhone())}
          >
            <span class="track" />
          </button>
        </Setting>
        <Show when={phoneStatus().url}>
          {(url) => (
            <Setting label="Address" desc={<code class="rc-url">{url()}</code>} keywords="url link phone">
              <button type="button" class="rc-icon" title="Copy" aria-label="Copy the address" onClick={() => { copyText(url()); flash("address copied"); }}>
                <Icon name="copy" size={13} />
              </button>
            </Setting>
          )}
        </Show>
      </Section>
      <Connection />
      <Show when={phoneStatus().url}>
        <Section title="Phones">
          <For each={phoneStatus().devices}>
            {(d) => (
              <Setting
                label={<span class="set-ic"><Icon name="smartphone" size={14} />{d.name}</span>} keywords="phone paired device"
                desc={<span classList={{ "rc-on": d.online }}>{d.online ? "connected" : ago(d.seen)}</span>}
              >
                <span class="rc-dim" title={d.push ? "Notifications are on" : "Notifications aren't allowed on this phone yet"}>
                  <Icon name={d.push ? "bell" : "bell-off"} size={13} />
                </span>
                <button type="button" class="set-btn" onClick={() => forgetPhone(d)}>Forget</button>
              </Setting>
            )}
          </For>
          <Setting
            label="Pair a phone" keywords="phone pair qr code device"
            desc={phoneStatus().devices.length ? undefined : "No phone paired yet."}
            below={<Show when={phonePairing()}><Pairing /></Show>}
          >
            <Show when={!phonePairing()}>
              <button type="button" class="set-btn" onClick={pairPhone}><Icon name="plus" size={12} />Pair…</button>
            </Show>
          </Setting>
        </Section>
        <Section title="Push to phones" note="A phone gets a push whenever the desktop alerts: it follows the project's alert setting and Do not disturb.">
          <Show
            when={phoneStatus().reach !== "lan"}
            fallback={<Setting label="Notifications" desc="Notifications need HTTPS, which the local network can't give: pick Tailscale to get them." keywords="push phone signal" />}
          >
            <Setting label="Signals that push" wide keywords="notifications push phone signal needs you done error">
              <div class="rc-push">
                <For each={EVENTS}>
                  {([ev, label]) => (
                    <label>
                      <input type="checkbox" checked={pushesFor(ev)} onChange={(e) => setPushFor(ev, e.currentTarget.checked)} />
                      {label}
                    </label>
                  )}
                </For>
              </div>
            </Setting>
            <Setting label="Send a test push" keywords="notifications push phone">
              <button type="button" class="set-btn" onClick={testPush}><Icon name="bell-ring" size={12} />Send</button>
            </Setting>
          </Show>
        </Section>
      </Show>
    </>
  );
}
