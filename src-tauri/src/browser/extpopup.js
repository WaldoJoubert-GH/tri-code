// Runs in an Extension's popup webview (browser/extensions.rs) before the popup's own scripts.
// WebView2 has no extension toolbar, so a popup opened as a page thinks it is the current tab. This
// first finds the browser page the toolbar belongs to (on the extension's manifest.json, a page
// with the chrome.* API and nothing else in it), then opens the popup with the tab lookups
// answering with that page. It reports its size, links and closing over a DevTools binding.
(() => {
  if (window.top !== window || location.protocol !== "chrome-extension:") return;
  const cfg = __CFG__;
  const KEY = "tricode-tab";
  const say = (msg, tries = 40) => {
    if (typeof window.tricodeExt === "function") window.tricodeExt(JSON.stringify(msg));
    else if (tries) setTimeout(() => say(msg, tries - 1), 50);
  };
  // Callbacks rather than promises: Manifest V2 only has the first.
  const ask = (f, ...args) =>
    new Promise((res, rej) => f(...args, (v) => (chrome.runtime.lastError ? rej(new Error(chrome.runtime.lastError.message)) : res(v))));
  const tabs = chrome.tabs;
  const query = tabs && tabs.query.bind(tabs);
  const get = tabs && tabs.get.bind(tabs);

  if (location.pathname === "/manifest.json") {
    const open = (id) => {
      const to = new URL(cfg.popup, location.origin + "/");
      if (id !== undefined) {
        sessionStorage.setItem(KEY, String(id));
        // uBlock Origin asks its background page for the current tab, unless it is told one here.
        to.searchParams.set("tabId", String(id));
      }
      location.replace(to.href);
    };
    const find = async () => {
      const self = await ask(tabs.getCurrent.bind(tabs)).catch(() => undefined);
      const all = (await ask(query, {})).filter((t) => t.id !== self?.id);
      // The same address open twice: the one used last is the one the toolbar was clicked in.
      const same = all.filter((t) => t.url === cfg.page);
      return (same.length ? same : all).sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0]?.id;
    };
    find().then(open, () => open());
    return;
  }

  const kept = sessionStorage.getItem(KEY);
  const tab = kept === null ? undefined : Number(kept);
  const put = (on, name, f) => {
    try {
      if (on && on[name]) on[name] = f;
    } catch (e) {
      console.warn(`tri-code: can't stand in for ${name}`, e);
    }
  };
  /** `f` as an extension API: a callback as the last argument, or a promise. */
  const api = (f) => (...args) => {
    const cb = typeof args[args.length - 1] === "function" ? args.pop() : undefined;
    const p = f(...args);
    if (!cb) return p;
    p.then(cb, (e) => { console.warn(e); cb(); });
  };
  const target = () => ask(get, tab);
  if (tabs && tab !== undefined) {
    put(tabs, "query", api(async (q = {}) => {
      const current = (q.active || q.highlighted) && q.windowId === undefined && q.url === undefined;
      return current || q.currentWindow || q.lastFocusedWindow ? [await target()] : ask(query, q);
    }));
    if (chrome.windows) {
      const win = chrome.windows.get.bind(chrome.windows);
      const mine = api(async (opts) => ask(win, (await target()).windowId, opts || {}));
      put(chrome.windows, "getCurrent", mine);
      put(chrome.windows, "getLastFocused", mine);
    }
  }
  const go = (url) => say({ open: new URL(url, location.origin + "/").href });
  const create = tabs && tabs.create.bind(tabs);
  put(tabs, "create", api(async (props = {}) => {
    if (!props.url) return ask(create, props);
    go(props.url);
    return tab === undefined ? undefined : target();
  }));
  if (cfg.options) put(chrome.runtime, "openOptionsPage", api(async () => go(cfg.options)));
  window.close = () => say({ close: true });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && !e.defaultPrevented) say({ close: true }); });

  // A popup is as big as what is in it, as in a browser, up to 800 by 600.
  addEventListener("DOMContentLoaded", () => {
    const root = document.documentElement;
    root.style.width = "max-content";
    let last = "";
    const measure = () => {
      const r = root.getBoundingClientRect();
      const size = [Math.ceil(r.width), Math.ceil(Math.max(r.height, document.body?.scrollHeight ?? 0))];
      if (size.join() === last || !size[0] || !size[1]) return;
      last = size.join();
      say({ size });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(root);
    if (document.body) ro.observe(document.body);
    addEventListener("load", measure);
  });
})();
