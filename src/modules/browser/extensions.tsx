// Extensions in a browser window's nav bar (browser/extensions.rs): the pinned ones' icons, and the
// puzzle button with the menu that installs, pins, turns off and removes them. They belong to the
// shown page's Browser Profile. WebView2 only. A popup is a native webview over the page, so nothing
// has to hide for it.

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { For, Show, createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { type Profile, activePage, addPage, app, pageProfile, projectById } from "../../shared/state/state";
import { browserInfo, browserReload, callPage, debugPortOf, debugSupport, pageOfLabel } from "./browsers";
import { ProfileAvatar } from "./profiles";
import { Icon } from "../../shared/ui/lucide";
import { Popover } from "../../shared/ui/Popover";
import { ask, flash } from "../../shared/ui/ui";

export type Extension = {
  id: string; name: string; version: string; enabled: boolean;
  /** its icon is in the nav bar, not only in the menu */ pinned: boolean;
  popup: boolean;
  /** its options page's address */ options: string | null;
  /** a data URL */ icon: string | null;
};

/** Extensions need WebView2, which has the DevTools protocol too. */
export const extensionsSupported = () => debugSupport().protocol;

/** Each Browser Profile's extensions, read the first time a window in it is drawn. */
const [installed, setInstalled] = createStore<Record<string, Extension[]>>({});
const asked = new Set<string>();

function extensionsOf(profileId: string): Extension[] {
  if (!asked.has(profileId)) {
    asked.add(profileId);
    invoke<Extension[]>("extension_list", { profile: profileId })
      .then((l) => setInstalled(profileId, l))
      .catch((e) => console.warn("extension_list failed:", e));
  }
  return installed[profileId] ?? [];
}

/** Most icons the nav bar shows; the menu has them all. */
const MAX_PINNED = 5;

/** Run a change and keep the list it returns; what went wrong is flashed. */
async function change(profileId: string, what: string, run: () => Promise<Extension[]>): Promise<boolean> {
  try {
    setInstalled(profileId, await run());
    return true;
  } catch (e) {
    flash(`can't ${what}: ${String(e).replace(/^Error: /, "")}`);
    return false;
  }
}

// ---- the stores ----

/** Extensions being asked about or installed, by id: a second press on "Add" is ignored meanwhile. */
const adding = new Set<string>();

// The Chrome Web Store's or Edge Add-ons' own "Add" button was pressed in a page: its download was
// stopped (browser/downloads.rs), and the extension is installed from the store once the user agrees.
listen<{ label: string; store: string; id: string }>("extension-offer", async (e) => {
  const { label, store, id } = e.payload;
  const owner = pageOfLabel(label);
  const project = owner && app.projects.find((p) => p.tabs.some((t) => t.id === owner.tab.id));
  if (!owner || !project || adding.has(id)) return;
  adding.add(id);
  try {
    const prof = pageProfile(project, owner.tab, owner.tab.pages?.find((p) => p.id === owner.pageId));
    const name = browserInfo[owner.pageId]?.title?.replace(/ [-–] (Chrome Web Store|Microsoft Edge Add-?ons)$/i, "") || "this extension";
    if (!(await ask(`Add ${name} to ${prof.name}? It will be able to read and change the pages you open in ${prof.name}.`))) return;
    flash(`installing ${name}…`);
    if (await change(prof.id, `install ${name}`, () => callPage(owner.pageId, "extension_install_store", { profile: prof.id, store, id })))
      flash(`installed ${name} in ${prof.name} · reload open pages to use it there`);
  } finally {
    adding.delete(id);
  }
}).catch((e) => console.warn("listen extension-offer failed:", e));

// ---- popups ----

/** The extension whose popup is open. */
const [popup, setPopup] = createSignal<string | null>(null);
/** The popup closed last. The press on its own button closed it (it lost the keyboard), so the click
 *  that follows must not open it again. */
let closed = { id: "", at: 0 };
const REOPEN_MS = 400;

listen("extension-popup-closed", () => {
  closed = { id: popup() ?? closed.id, at: Date.now() };
  setPopup(null);
}).catch((e) => console.warn("listen extension-popup-closed failed:", e));

// The popup is placed once, by its button: it goes when the window it was measured in changes.
window.addEventListener("resize", () => {
  if (popup()) invoke("extension_popup_close").catch((e) => console.warn("extension_popup_close failed:", e));
});

function openPopup(ext: Extension, prof: Profile, pageId: string, anchor: HTMLElement) {
  if (closed.id === ext.id && Date.now() - closed.at < REOPEN_MS) return;
  // Still open: that press is closing it.
  if (popup() === ext.id) return void invoke("extension_popup_close").catch((e) => console.warn("extension_popup_close failed:", e));
  const r = anchor.getBoundingClientRect();
  callPage(pageId, "extension_popup", { profile: prof.id, id: ext.id, right: r.right, top: r.bottom + 4, debugPort: debugPortOf(prof) })
    .then(() => setPopup(ext.id))
    .catch((e) => flash(`can't open ${ext.name}: ${String(e).replace(/^Error: /, "")}`));
}

// ---- the nav buttons ----

type Menu = { projectId: string; tabId: string; anchor: HTMLElement };
const [menu, setMenu] = createSignal<Menu | null>(null);

/** The menu is HTML, so native browser webviews under it hide while it is open (see App). */
export const extensionMenuOpen = () => menu() !== null;
export const closeExtensionMenu = () => setMenu(null);

function ExtIcon(props: { ext: Extension; size: number }) {
  return (
    <Show when={props.ext.icon} fallback={<Icon name="puzzle" size={props.size} />}>
      {(src) => <img src={src()} width={props.size} height={props.size} alt="" draggable={false} />}
    </Show>
  );
}

/** What a press on an extension's icon does: its popup, else its options page. */
function press(ext: Extension, prof: Profile, m: { projectId: string; tabId: string; pageId: string }, anchor: HTMLElement) {
  if (ext.popup) return openPopup(ext, prof, m.pageId, anchor);
  if (ext.options) return openOptions(ext, m);
  flash(`${ext.name} has nothing to open; it works on pages by itself`);
}

function openOptions(ext: Extension, m: { projectId: string; tabId: string; pageId: string }) {
  if (ext.options) addPage(m.projectId, m.tabId, ext.options, { opener: m.pageId, show: true });
}

export function ExtensionButtons(props: { projectId: string; tabId: string; pageId: string; profile: Profile }) {
  const pinned = () => extensionsOf(props.profile.id).filter((x) => x.pinned && x.enabled).slice(0, MAX_PINNED);
  return (
    <>
      <For each={pinned()}>
        {(x) => (
          <button class="extbtn" aria-pressed={popup() === x.id} title={x.name} aria-label={x.name} onClick={(e) => press(x, props.profile, props, e.currentTarget)}>
            <ExtIcon ext={x} size={16} />
          </button>
        )}
      </For>
      <button
        class="extbtn"
        aria-haspopup="menu"
        aria-expanded={menu()?.tabId === props.tabId}
        title="Extensions"
        aria-label="Extensions"
        onClick={(e) => {
          const anchor = e.currentTarget;
          setMenu((m) => (m?.anchor === anchor ? null : { projectId: props.projectId, tabId: props.tabId, anchor }));
        }}
      >
        <Icon name="puzzle" size={14} />
      </button>
    </>
  );
}

// ---- the menu ----

/** Mount once (in App). Closes on an outside pointerdown; Escape is handled in hotkeys.ts. */
export function ExtensionMenu() {
  const [busy, setBusy] = createSignal(false);
  const during = async (f: () => Promise<unknown>) => {
    if (busy()) return;
    setBusy(true);
    try {
      await f();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Show when={menu()} keyed>
      {(m) => (
        <Show when={projectById(m.projectId)} keyed>
          {(project) => (
            <Show when={project.tabs.find((t) => t.id === m.tabId)} keyed>
              {(tab) => {
                const page = () => activePage(tab);
                const pid = () => page()?.id ?? "";
                const prof = () => pageProfile(project, tab, page());
                const at = () => ({ projectId: project.id, tabId: tab.id, pageId: pid() });
                const install = () => during(async () => {
                  const p = prof(), id = pid();
                  const path = await openDialog({ directory: true, title: "Pick an unpacked extension's folder" });
                  if (typeof path !== "string") return;
                  const before = new Set(extensionsOf(p.id).map((x) => x.id));
                  if (!(await change(p.id, "install it", () => callPage(id, "extension_install", { profile: p.id, path })))) return;
                  const added = extensionsOf(p.id).find((x) => !before.has(x.id));
                  flash(`${added ? `installed ${added.name}` : "updated the extension"} in ${p.name} · reload open pages to use it there`);
                });
                const toggle = (x: Extension) => during(async () => {
                  const p = prof(), id = pid();
                  if (await change(p.id, `turn ${x.name} ${x.enabled ? "off" : "on"}`, () => callPage(id, "extension_enable", { profile: p.id, id: x.id, on: !x.enabled }))) browserReload(id);
                });
                const pin = (x: Extension) => during(() => change(prof().id, "pin it", () => invoke("extension_pin", { profile: prof().id, id: x.id, pinned: !x.pinned })));
                const remove = (x: Extension) => during(async () => {
                  const p = prof(), id = pid();
                  if (!(await ask(`Remove ${x.name} from ${p.name}? Its settings go too.`))) return;
                  if (await change(p.id, `remove ${x.name}`, () => callPage(id, "extension_remove", { profile: p.id, id: x.id }))) flash(`removed ${x.name}`);
                });
                return (
                  <Popover class="extmenu" role="dialog" label="Extensions" anchor={m.anchor} side="below-end" gap={4} onClose={closeExtensionMenu}>
                    <header>
                      <ProfileAvatar profile={prof()} size={20} />
                      <b>Extensions in {prof().name}</b>
                    </header>
                    <div class="extrows">
                      <For each={extensionsOf(prof().id)} fallback={<p>None yet. Press Add on an extension's page in the Chrome Web Store or Edge Add-ons, or pick an unzipped one's folder.</p>}>
                        {(x) => (
                          <div class="extrow" classList={{ off: !x.enabled }}>
                            <button
                              class="main"
                              disabled={!x.enabled}
                              title={x.popup ? `Open ${x.name}` : x.name}
                              onClick={() => { closeExtensionMenu(); press(x, prof(), at(), m.anchor); }}
                            >
                              <ExtIcon ext={x} size={18} />
                              <span><b>{x.name}</b><small>{x.version}{x.enabled ? "" : " · off"}</small></span>
                            </button>
                            <Show when={x.options && x.enabled}>
                              <button title="Options" aria-label={`${x.name} options`} onClick={() => { closeExtensionMenu(); openOptions(x, at()); }}><Icon name="settings" size={13} /></button>
                            </Show>
                            <button aria-pressed={x.pinned} title={x.pinned ? "Unpin from the bar" : "Pin to the bar"} aria-label={`Pin ${x.name}`} onClick={() => void pin(x)}>
                              <Icon name={x.pinned ? "pin" : "pin-off"} size={13} />
                            </button>
                            <button title="Remove" aria-label={`Remove ${x.name}`} disabled={busy()} onClick={() => void remove(x)}><Icon name="trash-2" size={13} /></button>
                            <button role="switch" aria-checked={x.enabled} title={x.enabled ? "Turn off" : "Turn on"} aria-label={x.name} disabled={busy()} onClick={() => void toggle(x)}><span class="sw" /></button>
                          </div>
                        )}
                      </For>
                    </div>
                    <Show when={page()?.url} fallback={<p>Open a page in this window to install extensions.</p>}>
                      <button class="add" disabled={busy()} onClick={() => void install()}><Icon name="folder-plus" size={13} /> Install from a folder…</button>
                    </Show>
                    <p class="note">An extension can read and change every page opened in {prof().name}. Install only ones you trust.</p>
                  </Popover>
                );
              }}
            </Show>
          )}
        </Show>
      )}
    </Show>
  );
}
