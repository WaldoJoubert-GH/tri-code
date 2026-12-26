// Worktrees: more checkouts of a project's repo, each on its own branch in a sibling folder
// (`<repo>.worktrees/<branch>`), so several agents can work on different branches at once.
// A Worktree is a Project with a `parent`: its own windows, workspaces and signals, listed
// under the repo's row in the sidebar. The backend is git_worktree_* in src-tauri/src/git/mod.rs.
//
// A folder that is not a repo (several repos side by side, or no git at all) gets the same
// thing by copying: the folder goes to the same `<folder>.worktrees/<branch>`, each repo nested
// in it is added back as a git worktree on the branch, and finishing copies what changed outside
// git back. The copying is folder_* in src-tauri/src/git/folders.rs. Chosen from
// design/folder-worktrees.html; see ADR 0003.

import { invoke } from "@tauri-apps/api/core";
import { revealItemInDir } from "@tauri-apps/plugin-opener";
import { createSignal } from "solid-js";
import { createStore } from "solid-js/store";
import { type Agent, type Project, addTab, addWorktree, app, dropProject, focusTab, isLocalHost, projectById, repoOf, setApp, worktreesOf } from "../../shared/state/state";
import { cleanPrefix, toBranch } from "../../shared/text/branchname";
import { setupCommand, setupLines } from "./setup";
import { launchAgent } from "../agents";
import { folderStatus, gitOf, peekStatus } from "../git";
import { ask, flash } from "../../shared/ui/ui";
import { endHolders, holderLine, holdersOf, samePath, scanLeftovers } from "../leftovers";
import { ensureSandbox, newSandboxName, relativeGitdir, removeSandbox, sandboxOf } from "../sandbox";
import type { IgnoredFile } from "./ignored";

/** One entry of `git worktree list`. */
export type GitWorktree = { path: string; branch: string | null; main: boolean };

/** What git last said about each repo project's checkouts, by its id. Runtime only. */
export const [listed, setListed] = createStore<Record<string, GitWorktree[]>>({});

const norm = (path: string) => path.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();

/** What a project's folder is, for New worktree: a repo, or a folder to copy with the repos nested in it. Runtime only. */
export type FolderKind = { git: true } | { git: false; repos: string[] };
export const [kinds, setKinds] = createStore<Record<string, FolderKind>>({});

/** Ask the project's host whether its folder is a repo and, if not, which repos are inside it. */
export async function scanFolder(repo: Project): Promise<FolderKind> {
  try {
    setListed(repo.id, await invoke<GitWorktree[]>("git_worktrees", { host: repo.host, path: repo.path }));
    setKinds(repo.id, { git: true });
  } catch {
    const repos = await invoke<string[]>("folder_repos", { host: repo.host, path: repo.path });
    setKinds(repo.id, { git: false, repos });
  }
  return kinds[repo.id];
}

/** A Worktree of a folder that isn't a repo: a copy. */
export const isCopy = (p: Project) => !!p.copy;

const join = (dir: string, rel: string) => `${dir.replace(/[\\/]+$/, "")}/${rel}`;

export async function loadWorktrees(repo: Project): Promise<void> {
  try {
    setListed(repo.id, await invoke<GitWorktree[]>("git_worktrees", { host: repo.host, path: repo.path }));
  } catch {
    // not a repo, or the host is unreachable: the stored branch names stay
  }
}

/** Add the checkouts already in `<repo>.worktrees/` that the sidebar doesn't list (made with git
 *  by hand, or before the project was added), so they can be opened and removed like the rest.
 *  Only folders New worktree would have made count: `worktreeDir(repo, <name>)`. A copy is found
 *  by its nested repos' worktrees, so a copy of a folder with no repos in it isn't. */
export async function adoptWorktrees(repo: Project): Promise<void> {
  const kind = await scanFolder(repo);
  /** The `<name>` of the folder in `<repo>.worktrees/` that git's `gitPath` (of nested repo `rel`) is in, if it is. */
  const nameOf = (gitPath: string, rel: string) => {
    const parts = gitPath.replace(/\\/g, "/").replace(/\/+$/, "").split("/");
    const name = parts[parts.length - (rel ? rel.split("/").length : 0) - 1];
    return name && samePath(gitPath, rel ? join(worktreeDir(repo, name), rel) : worktreeDir(repo, name)) ? name : null;
  };
  const found = new Map<string, { gitPath: string; branch: string; repos: string[] }>();
  if (kind.git) {
    for (const w of listed[repo.id] ?? []) {
      const name = !w.main && nameOf(w.path, "");
      if (name) found.set(name, { gitPath: w.path, branch: w.branch ?? name, repos: [] });
    }
  } else {
    for (const r of kind.repos) {
      const ws = await invoke<GitWorktree[]>("git_worktrees", { host: repo.host, path: join(repo.path, r) }).catch((): GitWorktree[] => []);
      for (const w of ws) {
        const name = !w.main && nameOf(w.path, r);
        if (!name) continue;
        const f = found.get(name) ?? { gitPath: w.path.slice(0, -r.length - 1), branch: w.branch ?? name, repos: [] };
        f.repos.push(r);
        found.set(name, f);
      }
    }
  }
  for (const [name, f] of found) {
    const path = worktreeDir(repo, name);
    if (app.projects.some((p) => p.host === repo.host && (norm(p.path) === norm(path) || samePath(f.gitPath, p.path)))) continue;
    addWorktree(repo.id, { path, branch: f.branch, ...(kind.git ? {} : { copy: { repos: f.repos } }) }, false);
  }
}

/** Go to the project whose folder has `branch` checked out at `path`: a Worktree, the repo's own
 *  folder, or the copy a nested repo is in. One in `<repo>.worktrees/` that isn't listed yet is added. */
export async function openCheckout(p: Project, branch: string, path: string): Promise<void> {
  const repo = repoOf(p);
  const find = () => app.projects
    .filter((x) => x.host === p.host && (samePath(path, x.path) || (!x.path.startsWith("~") && norm(path).startsWith(`${norm(x.path)}/`))))
    .sort((a, b) => b.path.length - a.path.length)[0];
  if (!find()) await adoptWorktrees(repo).catch(() => {});
  const hit = find();
  // The repo's own folder can hold a worktree inside it: that is not the project to go to.
  if (!hit || hit.id === p.id) return flash(`${branch} is checked out in ${path}`);
  setApp("activeProject", hit.id);
}

/** The branch a checkout is on, as git last said, else the one it was made for. */
export function branchOf(p: Project): string {
  // A folder that isn't a repo has no branch; its copies do.
  if (!p.parent && (kinds[p.id]?.git === false || worktreesOf(p.id).some(isCopy))) return "base";
  const hit = listed[repoOf(p).id]?.find((w) => samePath(w.path, p.path));
  if (hit) return hit.branch ?? "detached";
  return p.branch ?? gitOf(p.id).status?.branch ?? "main";
}

/** A copy's nested repos and the branch each one is on, as folderStatus last read them. */
export function nestedBranches(p: Project): { repo: string; branch: string }[] {
  return (folderStatus[p.id] ?? []).map((r) => ({ repo: r.repo, branch: r.status?.branch ?? "detached" }));
}

/** What the sidebar row, its tooltip, the rail tile and Finish call a Worktree. `mark` is `named` for a
 *  name the user chose and `split` when a copy's repos are on different branches. */
export type Label = { text: string; mark?: "named" | "split"; tip: string[] };

/** The label rule (CONTEXT.md, Worktree): the title if one is set; a copy's repos' branch (the most
 *  of them, a tie going to a branch that isn't the copy's first); a plain worktree's branch; a copy
 *  with no repos in it, its folder. A branch shows without the repo's prefix; the tooltip has it
 *  whole. `branchOf` stays the git truth it is built on. */
export function labelOf(p: Project): Label {
  const folder = p.path.split(/[\\/]/).pop() || p.path;
  if (!p.parent) return { text: branchOf(p), tip: [branchOf(p)] };
  if (p.title) return { text: p.title, mark: "named", tip: [`${p.title}  (named)`, `folder: ${folder}`, `branch: ${branchOf(p)}`] };
  const short = (b: string) => unprefixed(repoOf(p), b);
  if (!p.copy) return { text: short(branchOf(p)), tip: [branchOf(p), `folder: ${folder}`] };
  const repos = nestedBranches(p);
  if (!repos.length) return { text: folder, tip: [folder, `folder: ${folder}`, "  no nested repos: nothing to follow"] };
  const n = new Map<string, number>();
  for (const r of repos) n.set(r.branch, (n.get(r.branch) ?? 0) + 1);
  const text = [...n].sort(([a, x], [b, y]) => y - x || Number(a === p.branch) - Number(b === p.branch))[0][0];
  const split = n.size > 1;
  return {
    text: short(text),
    mark: split ? "split" : undefined,
    tip: [text, `folder: ${folder}`, ...repos.map((r) => `  ${r.repo}: ${r.branch}`)],
  };
}

/** The short label of a Worktree's tile: its issue's number while the label still carries it, else the
 *  start of the label. A name you gave is never the issue's, so it gets its letters. */
export function tileLabel(p: Project): string {
  const text = labelOf(p).text;
  const n = p.issue?.match(/-(\d+)$/)?.[1];
  if (n && !p.title && text.includes(n)) return n.length > 3 ? n.slice(-3) : n;
  return text.split("/").pop()!.slice(0, 2) || "?";
}

/** Set a Worktree's name; empty goes back to following the branch. */
export function renameWorktree(p: Project, title: string): void {
  setApp("projects", (q) => q.id === p.id, "title", title.trim() || undefined);
}

/** Start next feature: create `branch` from each nested repo's default branch on origin, in every
 *  repo that is clean. A repo with uncommitted changes is skipped and named, never stashed. The
 *  name you gave is cleared, since the work it named is over. */
export async function startNextFeature(p: Project, branch: string): Promise<void> {
  const status = folderStatus[p.id] ?? [];
  if (!status.length) return flash("no nested repos to switch");
  const dirty = status.filter((r) => (r.status?.files.length ?? 0) > 0).map((r) => r.repo);
  const made: string[] = [];
  for (const r of status.filter((r) => !dirty.includes(r.repo))) {
    try {
      await invoke("git_switch_create", { host: p.host, path: join(p.path, r.repo), branch, base: r.status?.base || "main" });
      made.push(r.repo);
    } catch (e) {
      flash(`${r.repo}: git switch -c ${branch}: ${e}`);
    }
  }
  renameWorktree(p, "");
  await peekStatus(p, true);
  flash([`${branch} in ${made.join(", ") || "no repo"}`, dirty.length ? `${dirty.join(", ")} has uncommitted changes, so it stayed` : ""].filter(Boolean).join(" · "));
}

export { cleanPrefix, toBranch };

/** The branch for an issue, with its Slug-ID first so the git window links the two. */
export function issueBranch(slug: string, title: string): string {
  const b = toBranch(`${slug}-${title}`);
  return b.length <= 40 ? b : b.slice(0, 41).replace(/-[^-]*$/, "");
}

/** `branch` less the repo's branch prefix (or `prefix`): what its folder and sidebar label show. */
export function unprefixed(repo: Project, branch: string, prefix = repo.branchPrefix): string {
  const pre = cleanPrefix(prefix);
  return pre && branch.startsWith(pre) && branch.length > pre.length ? branch.slice(pre.length) : branch;
}

/** Where a new Worktree's folder goes: next to the repo, in `<repo>.worktrees/`, named after the
 *  branch without the repo's prefix (`waldo/fix-sync` → `fix-sync`). `prefix` is the dialog's, before
 *  it is saved. */
export function worktreeDir(repo: Project, branch: string, prefix = repo.branchPrefix): string {
  const path = repo.path.replace(/[\\/]+$/, "");
  const sep = path.includes("\\") && !path.includes("/") ? "\\" : "/";
  return `${path}.worktrees${sep}${unprefixed(repo, branch, prefix).replace(/[\\/]/g, "-")}`;
}

// ── the New Worktree dialog's state ─────────────────────────────────

/** The repo project the dialog adds to, or null when it is closed. */
export const [newWorktreeFor, setNewWorktreeFor] = createSignal<string | null>(null);
export const newWorktreeOpen = () => newWorktreeFor() !== null;

/** A branch New worktree can check out (git/mod.rs `Branch`): `remote` when only a remote has it. */
export type Branch = { name: string; remote: string | null };
/** Each repo project's branches, by its id, as of the last New worktree. Runtime only. */
export const [branches, setBranches] = createStore<Record<string, Branch[]>>({});

/** The repo project whose remotes New worktree is fetching, if any. Runtime only. */
export const [fetching, setFetching] = createSignal<string | null>(null);

const loadBranches = (repo: Project) =>
  invoke<Branch[]>("git_branches", { host: repo.host, path: repo.path }).then((b) => setBranches(repo.id, b), () => {});

/** List the branches git already knows, then fetch and list them again with what was pushed since. */
async function fetchBranches(repo: Project): Promise<void> {
  await loadBranches(repo);
  if (kinds[repo.id]?.git === false) return;
  setFetching(repo.id);
  try {
    await invoke("git_fetch", { host: repo.host, path: repo.path });
    await loadBranches(repo);
  } catch (e) {
    if (kinds[repo.id]?.git) flash(`git fetch: ${e}`);
  } finally {
    if (fetching() === repo.id) setFetching(null);
  }
}

/** Each repo project's ignored files New worktree offers to copy (git/ignored.rs), by its id; undefined
 *  while they are being listed. Runtime only. */
export const [ignored, setIgnored] = createStore<Record<string, IgnoredFile[] | undefined>>({});

/** List them again: one added or deleted since the last time shows. A folder that isn't a repo has none. */
async function loadIgnored(repo: Project): Promise<void> {
  setIgnored(repo.id, undefined);
  const files = await invoke<IgnoredFile[]>("ignored_files", { host: repo.host, path: repo.path }).catch((): IgnoredFile[] => []);
  setIgnored(repo.id, files);
}

/** The branch the dialog starts on, when it was opened for one; `existing` is checked out, not made. */
export type StartBranch = { name: string; existing: boolean };
export const [newWorktreeStart, setNewWorktreeStart] = createSignal<StartBranch | null>(null);

export function openNewWorktree(p: Project, start: StartBranch | null = null) {
  const repo = repoOf(p);
  setNewWorktreeStart(start);
  void adoptWorktrees(repo).catch(() => {});
  void loadIgnored(repo);
  void fetchBranches(repo);
  setNewWorktreeFor(repo.id);
}
export const closeNewWorktree = () => setNewWorktreeFor(null);

// ── create and remove ───────────────────────────────────────────────

/** A setup script's lines as they will run in the new checkout of `repo` on `branch`. */
export const setupFor = (repo: Project, branch: string, script: string, prefix = repo.branchPrefix) =>
  setupLines(script, { repo: repo.path, worktree: worktreeDir(repo, branch, prefix), branch });

/** Make a Worktree of `repo` on `branch` (from `base` if new) and switch to it. `copy` is the repo's
 *  ignored files (relative paths) to copy into the new checkout first. In the new checkout,
 *  `setup` gets a window of its own and the focus, which closes once it succeeds (setup.ts); each of
 *  `open` opens beside it. They start together: nothing waits for the setup to finish. `background`
 *  leaves the view where it is. `sandbox` makes it a Sandboxed Worktree (sandbox.ts): its sandbox is
 *  made in the background and its agent windows wait for it; the rest runs here as always. Returns
 *  the Worktree and its setup window. */
export async function createWorktree(repo: Project, branch: string, opts: { base: string; issue?: string; setup?: string; copy?: string[]; open: Agent[]; background?: boolean; sandbox?: boolean; /** The workspace (0-based) its setup runs on. */ setupSpace?: number }): Promise<{ project: string; setup?: string }> {
  const taken = worktreesOf(repo.id).find((w) => w.branch === branch);
  if (taken) {
    if (!opts.background) {
      setApp("activeProject", taken.id);
      flash(`${branch} already has a worktree`);
    }
    return { project: taken.id };
  }
  const dir = worktreeDir(repo, branch);
  const kind = kinds[repo.id] ?? (await scanFolder(repo));
  let copy: { repos: string[] } | undefined;
  if (kind.git) {
    await invoke("git_worktree_add", { host: repo.host, path: repo.path, dir, branch, base: opts.base });
    // Before the setup starts, which may need `.env`. The worktree is made either way.
    if (opts.copy?.length) {
      await invoke("ignored_copy", { host: repo.host, src: repo.path, dest: dir, files: opts.copy }).catch((e) => flash(`copying ignored files into ${branch}: ${e}`));
    }
  } else {
    copy = { repos: await copyFolder(repo, dir, branch, kind.repos) };
  }
  // A sandbox's git reads the worktree's pointer to the repo: a relative one reads the same in there.
  // A copy has one per nested repo.
  let sandbox: string | undefined;
  if (opts.sandbox && (!copy || copy.repos.length)) {
    for (const d of copy ? copy.repos.map((r) => join(dir, r)) : [dir]) {
      await relativeGitdir(repo.host, d).catch((e) => flash(`git in the sandbox may not work${copy ? ` in ${d}` : ""}: ${e}`));
    }
    sandbox = await newSandboxName(repo, dir);
  }
  const id = addWorktree(repo.id, { path: dir, branch, issue: opts.issue, ...(copy ? { copy } : {}), ...(sandbox ? { sandbox } : {}) }, !opts.background);
  const p = projectById(id);
  // Started now, so the download is under way while the setup runs; agent windows wait on it.
  if (p && sandbox) void ensureSandbox(p).catch((e) => flash(`sandbox for ${branch}: ${e}`));
  let setup: string | undefined;
  if (p) {
    const lines = setupFor(repo, branch, opts.setup ?? "");
    // PowerShell only for a project on this Windows machine; an ssh host runs its own login shell.
    const windows = isLocalHost(repo.host) && /Windows/i.test(navigator.userAgent);
    setup = lines.length
      ? addTab(p.id, "term", { agent: { id: "setup", name: "setup", command: setupCommand(lines, windows), icon: "wrench" }, once: true, space: opts.setupSpace })
      : undefined;
    for (const a of opts.open) launchAgent(p, a);
    if (setup && !opts.background) focusTab(p.id, setup);
  }
  flash(`${sandbox ? "sandboxed " : ""}${copy ? "copy" : "worktree"} ${branch} · ${dir}`);
  void loadWorktrees(repo);
  return { project: id, setup };
}

/** Copy `repo`'s folder to `dir` without its nested repos, then add each back as a git worktree on
 *  `branch` (from what that repo has checked out). Returns the repos that made it. */
async function copyFolder(repo: Project, dir: string, branch: string, repos: string[]): Promise<string[]> {
  await invoke("folder_copy", { host: repo.host, src: repo.path, dest: dir, skip: repos });
  const made: string[] = [];
  for (const r of repos) {
    try {
      await invoke("git_worktree_add", { host: repo.host, path: join(repo.path, r), dir: join(dir, r), branch, base: "HEAD" });
      made.push(r);
    } catch (e) {
      flash(`${r}: git worktree add: ${e}`);
    }
  }
  return made;
}

/** What finishing a copy would carry back to its folder (git/folders.rs `Changes`). */
type Changes = { changed: string[]; deleted: string[]; conflicts: string[] };

const listed8 = (files: string[]) => files.slice(0, 8).map((f) => `\n  ${f}`).join("") + (files.length > 8 ? `\n  …and ${files.length - 8} more` : "");

/** Finish a copy: copy what changed outside git back to the folder (asking about files changed on
 *  both sides), remove the nested repos' worktrees, delete the copy. */
async function finishCopy(p: Project, repo: Project): Promise<void> {
  const repos = p.copy?.repos ?? [];
  const title = labelOf(p).text;
  // Each nested repo's current branch and the copy's first one: both go, where merged.
  const now = nestedBranches(p);
  const branches = [...new Set([...now.map((r) => r.branch), p.branch ?? ""])].filter((b) => b && b !== "detached");
  const dirty: string[] = [];
  for (const r of repos) {
    const n = await invoke<{ files: unknown[] }>("git_status", { host: p.host, path: join(p.path, r) }).then((s) => s.files.length, () => 0);
    if (n) dirty.push(`${r} (${n})`);
  }
  let ch: Changes;
  try {
    ch = await invoke<Changes>("folder_changes", { host: p.host, src: repo.path, dest: p.path, skip: repos });
  } catch (e) {
    if (!await ask(`Can't tell what changed in ${p.path} (${e}). Delete the copy anyway, copying nothing back?`)) return;
    ch = { changed: [], deleted: [], conflicts: [] };
  }
  const what = [
    p.tabs.length ? `close its ${p.tabs.length} window${p.tabs.length > 1 ? "s" : ""}` : "",
    sandboxOf(p) ? `remove its sandbox and what was installed in it` : "",
    ch.changed.length ? `copy ${ch.changed.length} file${ch.changed.length > 1 ? "s" : ""} back to ${repo.name}:${listed8(ch.changed)}\n` : "",
    ch.deleted.length ? `delete ${ch.deleted.length} file${ch.deleted.length > 1 ? "s" : ""} the copy deleted:${listed8(ch.deleted)}\n` : "",
    repos.length ? `remove the worktrees of ${repos.join(", ")} and delete branches ${branches.join(", ")} where merged` : "",
    dirty.length ? `throw away uncommitted changes in ${dirty.join(", ")}` : "",
    `delete ${p.path}`,
  ].filter(Boolean).join("; ");
  const held = await holdersOf(p);
  const lines = held.end.length ? `\n\nLeft running there, ended with it:${held.end.map((l) => `\n  ${l.label} · ${l.detail}`).join("")}` : "";
  if (!await ask(`Finish ${title}? This will ${what}.${lines}`)) return;
  // Changed on both sides: no git to merge them, so one side wins.
  const theirs = ch.conflicts.length && await ask(
    `${ch.conflicts.length} file${ch.conflicts.length > 1 ? "s" : ""} changed in ${repo.name} too since the copy was made:${listed8(ch.conflicts)}\n\nOK keeps the copy's version. Cancel keeps ${repo.name}'s.`,
  ) ? ch.conflicts : [];

  if (app.activeProject === p.id) setApp("activeProject", repo.id);
  dropProject(p);
  await endHolders(p, held.end);
  // The sandbox has the copy and the repos' .git mounted: it goes before their worktrees do.
  // With the preview off it is cleaned up all the same, without a word: nothing showed it.
  if (p.sandbox) await removeSandbox(p.host, p.sandbox).catch((e) => sandboxOf(p) && flash(`couldn't remove sandbox ${p.sandbox}: ${e}. Settings › Sandbox lists it.`));
  await new Promise((r) => setTimeout(r, 300));
  const kept: string[] = [];
  for (const r of repos) {
    const path = join(repo.path, r);
    await invoke("git_worktree_remove", { host: repo.host, path, dir: join(p.path, r), force: true }).catch((e) => flash(`${r}: git worktree remove: ${e}`));
    // This repo's current branch and the copy's first one (once, when they are the same).
    const own = [...new Set([now.find((n) => n.repo === r)?.branch, p.branch])].filter((b): b is string => !!b && b !== "detached");
    for (const branch of own) {
      await invoke("git_branch_delete", { host: repo.host, path, branch, force: false }).catch(() => kept.push(`${branch} in ${r}`));
    }
  }
  try {
    await invoke("folder_finish", { host: repo.host, src: repo.path, dest: p.path, files: [...ch.changed, ...theirs], delete: ch.deleted });
  } catch (e) {
    flash(`finishing ${title}: ${e}. ${p.path} is still there.`);
    return void scanLeftovers(true);
  }
  const back = ch.changed.length + theirs.length + ch.deleted.length;
  flash([`finished ${title}`, back ? `${back} file${back > 1 ? "s" : ""} back in ${repo.name}` : "", kept.length ? `kept ${kept.join(", ")} (not merged)` : ""].filter(Boolean).join(" · "));
}

/** The folder of a removed Worktree couldn't be deleted: name what still has it open and offer to end
 *  that and try again; with nothing to name, offer to show the folder. What is left is listed as a
 *  leftover checkout either way, so it can be deleted later from the sidebar. */
async function stillHeld(p: Project, err: string): Promise<void> {
  const held = await holdersOf(p);
  const all = [...held.end.filter((l) => l.kind === "stray").map((l) => ({ name: l.label, pid: l.pid!, cmd: "" })), ...held.others];
  if (!all.length) {
    if (await ask(`Couldn't delete ${p.path}: something still has files open there. ${err}\n\nShow the folder?`)) void revealItemInDir(p.path).catch(() => {});
    return void scanLeftovers(true);
  }
  const list = all.map((h) => `\n  ${holderLine(h)}`).join("");
  if (!await ask(`Couldn't delete ${p.path}. These still have files open there:${list}\n\nEnd them and try again?`)) return void scanLeftovers(true);
  await endHolders(p, held.end, held.others);
  await new Promise((r) => setTimeout(r, 500));
  await invoke("worktree_dir_delete", { host: p.host, dir: p.path }).catch((e) => flash(`couldn't delete ${p.path}: ${e}`));
  void scanLeftovers(true);
}

/** Close a Worktree's windows, delete its folder and, if it is merged or you agree, its branch.
 *  A copy is finished instead (see finishCopy). */
export async function removeWorktree(p: Project): Promise<void> {
  const repo = projectById(p.parent ?? "");
  if (repo && p.copy) return finishCopy(p, repo);
  if (!repo) return;
  const branch = branchOf(p);
  let dirty = 0;
  let gone = false;
  try {
    dirty = (await invoke<{ files: unknown[] }>("git_status", { host: p.host, path: p.path })).files.length;
  } catch {
    gone = true; // the folder is already gone; git only needs to forget it
  }
  // What the folder's windows don't account for: programs left running in it, and others' (an editor).
  const held = gone ? { end: [], others: [] } : await holdersOf(p);
  const what = [
    p.tabs.length ? `close its ${p.tabs.length} window${p.tabs.length > 1 ? "s" : ""}` : "",
    held.end.length ? `end ${held.end.length} left running there` : "",
    sandboxOf(p) ? `remove its sandbox and what was installed in it` : "",
    `delete ${p.path}`,
    dirty ? `throw away ${dirty} uncommitted change${dirty > 1 ? "s" : ""}` : "",
  ].filter(Boolean).join(", ");
  const lines = [
    held.end.length ? `\n\nLeft running there, ended with it:${held.end.map((l) => `\n  ${l.label} · ${l.detail}`).join("")}` : "",
    held.others.length ? `\n\nAlso open there, not ended (close ${held.others.length > 1 ? "them" : "it"} first, or the folder stays):${held.others.map((h) => `\n  ${holderLine(h)}`).join("")}` : "",
  ].join("");
  if (!await ask(`Remove worktree ${branch}? This will ${what}.${lines}`)) return;

  if (app.activeProject === p.id) setApp("activeProject", repo.id);
  dropProject(p);
  await endHolders(p, held.end);
  // The sandbox has the folder mounted: it goes first, or the folder may not delete.
  // With the preview off it is cleaned up all the same, without a word: nothing showed it.
  if (p.sandbox) await removeSandbox(p.host, p.sandbox).catch((e) => sandboxOf(p) && flash(`couldn't remove sandbox ${p.sandbox}: ${e}. Settings › Sandbox lists it.`));
  // Windows will not delete a folder a closing terminal still has open.
  await new Promise((r) => setTimeout(r, 300));
  try {
    await invoke("git_worktree_remove", { host: repo.host, path: repo.path, dir: p.path, force: dirty > 0 || gone });
  } catch {
    // On Windows git stops at the first file still open and leaves the rest; deleted below.
  }
  try {
    await invoke("worktree_dir_delete", { host: repo.host, dir: p.path });
  } catch (e) {
    if (!isLocalHost(repo.host)) flash(`couldn't delete ${p.path}: ${e}`);
    else await stillHeld(p, String(e));
  }

  if (branch !== "detached") {
    try {
      await invoke("git_branch_delete", { host: repo.host, path: repo.path, branch, force: false });
    } catch {
      // Unmerged as far as git knows; a squash-merged PR looks like that too.
      const merged = gitOf(p.id).pr?.state === "MERGED";
      if (merged || await ask(`Branch ${branch} has commits that are not merged. Delete the branch too?`)) {
        await invoke("git_branch_delete", { host: repo.host, path: repo.path, branch, force: true }).catch((e) => flash(`git branch -D: ${e}`));
      }
    }
  }
  void loadWorktrees(repo);
  flash(`removed worktree ${branch}`);
}
