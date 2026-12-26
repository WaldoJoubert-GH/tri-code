//! Switching the branch checked out in a folder, from the git window's branch menu. Uncommitted
//! changes come along when git allows it; when git refuses, the files in the way are named, and the
//! user picks whether the changes are stashed or stashed and put back on the new branch.

use serde::Serialize;

use super::{blocking, exec};

#[derive(Debug, Serialize, PartialEq)]
pub struct Switched {
    /// `done`, or `blocked` (nothing changed: `files` are in the way), or switched but with the
    /// changes still in Stashes: `conflict` (put back with conflicts) or `kept` (not put back).
    pub state: &'static str,
    pub files: Vec<String>,
}

impl Switched {
    fn to(state: &'static str) -> Self {
        Switched { state, files: Vec::new() }
    }
}

/// Switch to `branch`. `remote`: only that remote has it, so make a local one tracking it. `create`:
/// it is new, from HEAD. `changes`: `stash` leaves the uncommitted ones in Stashes as `message`,
/// `take` puts them back after the switch, and anything else lets git carry them over or refuse.
#[tauri::command]
pub async fn git_switch(host: String, path: String, branch: String, remote: Option<String>, create: bool, changes: String, message: String) -> Result<Switched, String> {
    blocking(move || switch(&host, &path, &branch, remote.as_deref(), create, &changes, &message)).await
}

fn switch(host: &str, path: &str, branch: &str, remote: Option<&str>, create: bool, changes: &str, message: &str) -> Result<Switched, String> {
    let git = |args: &[&str]| exec(host, path, "git", args, None);
    let start = remote.map(|r| format!("{r}/{branch}"));
    let go = || {
        let r = match &start {
            Some(at) => git(&["switch", "-q", "-c", branch, "--track", at]),
            None if create => git(&["switch", "-q", "-c", branch]),
            None => git(&["switch", "-q", "--no-guess", branch]),
        };
        // A post-checkout hook that fails makes git exit with an error after it has switched.
        r.map(|_| ()).or_else(|e| match git(&["symbolic-ref", "--quiet", "HEAD"]) {
            Ok(head) if head.trim() == format!("refs/heads/{branch}") => Ok(()),
            _ => Err(e),
        })
    };

    if !matches!(changes, "stash" | "take") {
        let Err(e) = go() else { return Ok(Switched::to("done")) };
        let target = match &start {
            Some(at) => format!("refs/remotes/{at}"),
            None => format!("refs/heads/{branch}"),
        };
        let files = if create || in_progress(host, path) { Vec::new() } else { in_the_way(host, path, &target) };
        return if files.is_empty() { Err(e) } else { Ok(Switched { state: "blocked", files }) };
    }

    // `git stash` would quietly end a merge whose conflicts are all resolved.
    if in_progress(host, path) {
        return Err("a merge or rebase is in progress: finish or abort it first".into());
    }
    let top = || git(&["rev-parse", "--quiet", "--verify", "refs/stash"]).unwrap_or_default();
    let before = top();
    let pushed = git(&["stash", "push", "-q", "-u", "-m", message]);
    let stashed = top() != before;
    if let Err(e) = pushed {
        return Err(if stashed { format!("your changes are in Stashes, but git could not clear them away: {e}") } else { e });
    }
    if let Err(e) = go() {
        // Back as it was, on the branch it was stashed from.
        if stashed && git(&["stash", "pop", "-q", "--index"]).is_err() {
            return Err(format!("your changes are in Stashes: {e}"));
        }
        return Err(e);
    }
    // `--index` keeps what was staged staged, and gives up before touching a file when it can't.
    if changes == "stash" || !stashed || git(&["stash", "pop", "-q", "--index"]).is_ok() || top() == before {
        return Ok(Switched::to("done"));
    }
    if !conflicted(host, path) && git(&["stash", "pop", "-q"]).is_ok() {
        return Ok(Switched::to("done"));
    }
    Ok(Switched::to(if conflicted(host, path) { "conflict" } else { "kept" }))
}

fn conflicted(host: &str, path: &str) -> bool {
    exec(host, path, "git", &["ls-files", "-u"], None).is_ok_and(|o| !o.trim().is_empty())
}

/// A merge, rebase, cherry-pick or revert stopped half way.
fn in_progress(host: &str, path: &str) -> bool {
    ["MERGE_HEAD", "REBASE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"]
        .iter()
        .any(|r| exec(host, path, "git", &["rev-parse", "--quiet", "--verify", r], None).is_ok())
}

/// The uncommitted files that differ between HEAD and `target`: what git refuses to overwrite.
fn in_the_way(host: &str, path: &str, target: &str) -> Vec<String> {
    let read = |args: &[&str]| exec(host, path, "git", args, None).unwrap_or_default();
    let differ = read(&["diff", "--name-only", "--no-renames", "-z", "HEAD", target]);
    let differ: std::collections::HashSet<&str> = differ.split('\0').filter(|p| !p.is_empty()).collect();
    let mut files = changed(&read(&["--no-optional-locks", "status", "--porcelain", "-z", "--untracked-files=all"]));
    files.retain(|f| differ.contains(f.as_str()));
    files
}

/// The paths in `git status --porcelain -z`, a rename's old one too.
fn changed(out: &str) -> Vec<String> {
    let mut it = out.split('\0');
    let mut files = Vec::new();
    while let Some(rec) = it.next() {
        let (Some(xy), Some(path)) = (rec.get(..2), rec.get(3..)) else { continue };
        files.push(path.to_string());
        if xy.contains(['R', 'C']) {
            files.extend(it.next().map(String::from));
        }
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::{Path, PathBuf};

    /// A repo on `main` with a.txt and b.txt; `other` changes a.txt and adds new.txt.
    fn repo(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("tri-switch-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        run(&dir, &["init", "-q", "-b", "main"]);
        for (k, v) in [("user.email", "t@example.com"), ("user.name", "T"), ("core.autocrlf", "false"), ("commit.gpgsign", "false")] {
            run(&dir, &["config", k, v]);
        }
        write(&dir, "a.txt", "one\n");
        write(&dir, "b.txt", "one\n");
        run(&dir, &["add", "-A"]);
        run(&dir, &["commit", "-q", "-m", "first"]);
        run(&dir, &["switch", "-q", "-c", "other"]);
        write(&dir, "a.txt", "theirs\n");
        write(&dir, "new.txt", "theirs\n");
        run(&dir, &["add", "-A"]);
        run(&dir, &["commit", "-q", "-m", "second"]);
        run(&dir, &["switch", "-q", "main"]);
        dir
    }
    fn run(dir: &Path, args: &[&str]) -> String {
        exec("local", dir.to_str().unwrap(), "git", args, None).unwrap()
    }
    fn write(dir: &Path, file: &str, text: &str) {
        std::fs::write(dir.join(file), text).unwrap();
    }
    fn read(dir: &Path, file: &str) -> String {
        std::fs::read_to_string(dir.join(file)).unwrap()
    }
    fn to(dir: &Path, branch: &str, changes: &str) -> Result<Switched, String> {
        switch("local", dir.to_str().unwrap(), branch, None, false, changes, "main: switching to other")
    }
    fn on(dir: &Path) -> String {
        run(dir, &["branch", "--show-current"]).trim().to_string()
    }
    fn stashes(dir: &Path) -> usize {
        run(dir, &["stash", "list"]).lines().count()
    }

    #[test]
    fn changes_git_can_carry_come_along() {
        let d = repo("carry");
        write(&d, "b.txt", "mine\n");
        write(&d, "notes.txt", "mine\n");
        assert_eq!(to(&d, "other", "plain"), Ok(Switched::to("done")));
        assert_eq!((on(&d).as_str(), read(&d, "b.txt").as_str(), read(&d, "notes.txt").as_str()), ("other", "mine\n", "mine\n"));
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn a_refusal_names_the_files_and_changes_nothing() {
        let d = repo("blocked");
        write(&d, "a.txt", "mine\n");
        write(&d, "b.txt", "mine\n");
        write(&d, "new.txt", "mine\n");
        assert_eq!(to(&d, "other", "plain"), Ok(Switched { state: "blocked", files: vec!["a.txt".into(), "new.txt".into()] }));
        assert_eq!((on(&d).as_str(), read(&d, "a.txt").as_str(), read(&d, "new.txt").as_str(), stashes(&d)), ("main", "mine\n", "mine\n", 0));
        assert!(to(&d, "nope", "plain").is_err());
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn stash_leaves_every_change_behind() {
        let d = repo("stash");
        write(&d, "a.txt", "mine\n");
        write(&d, "notes.txt", "mine\n");
        assert_eq!(to(&d, "other", "stash"), Ok(Switched::to("done")));
        assert_eq!((on(&d).as_str(), read(&d, "a.txt").as_str(), stashes(&d)), ("other", "theirs\n", 1));
        assert!(!d.join("notes.txt").exists());
        assert!(run(&d, &["stash", "list"]).contains("main: switching to other"));
        // Nothing to stash: an older stash is left alone.
        assert_eq!(to(&d, "main", "take"), Ok(Switched::to("done")));
        assert_eq!((on(&d).as_str(), stashes(&d)), ("main", 1));
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn take_puts_the_changes_back_staged_as_they_were() {
        let d = repo("take");
        write(&d, "b.txt", "mine\n");
        run(&d, &["add", "b.txt"]);
        write(&d, "notes.txt", "mine\n");
        assert_eq!(to(&d, "other", "take"), Ok(Switched::to("done")));
        assert_eq!((on(&d).as_str(), stashes(&d)), ("other", 0));
        assert_eq!(run(&d, &["status", "--porcelain"]), "M  b.txt\n?? notes.txt\n");
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn take_keeps_the_stash_when_the_changes_conflict_or_cannot_go_back() {
        for staged in [false, true] {
            let d = repo(if staged { "conflict-staged" } else { "conflict" });
            write(&d, "a.txt", "mine\n");
            if staged {
                run(&d, &["add", "a.txt"]);
            }
            assert_eq!(to(&d, "other", "take"), Ok(Switched::to("conflict")));
            assert_eq!((on(&d).as_str(), stashes(&d)), ("other", 1));
            assert!(read(&d, "a.txt").contains("<<<<<<<"));
            std::fs::remove_dir_all(&d).ok();
        }
        let d = repo("kept");
        write(&d, "new.txt", "mine\n");
        assert_eq!(to(&d, "other", "take"), Ok(Switched::to("kept")));
        assert_eq!((on(&d).as_str(), read(&d, "new.txt").as_str(), stashes(&d)), ("other", "theirs\n", 1));
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn a_switch_that_fails_after_stashing_puts_the_changes_back() {
        let d = repo("restore");
        write(&d, "a.txt", "mine\n");
        run(&d, &["add", "a.txt"]);
        write(&d, "notes.txt", "mine\n");
        for how in ["stash", "take"] {
            assert!(to(&d, "nope", how).is_err());
            assert_eq!(run(&d, &["status", "--porcelain"]), "M  a.txt\n?? notes.txt\n");
            assert_eq!((on(&d).as_str(), stashes(&d)), ("main", 0));
        }
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn a_resolved_merge_is_never_stashed_away() {
        let d = repo("merge");
        write(&d, "a.txt", "ours\n");
        run(&d, &["commit", "-q", "-am", "ours"]);
        assert!(exec("local", d.to_str().unwrap(), "git", &["merge", "-q", "other"], None).is_err());
        write(&d, "a.txt", "both\n");
        run(&d, &["add", "a.txt"]);
        for how in ["plain", "stash", "take"] {
            assert!(to(&d, "other", how).is_err());
            assert_eq!((on(&d).as_str(), stashes(&d)), ("main", 0));
            assert!(in_progress("local", d.to_str().unwrap()));
        }
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn a_new_branch_takes_the_changes_and_a_remote_one_is_tracked() {
        let d = repo("create");
        let c = d.join("clone");
        run(&d, &["clone", "-q", "-c", "core.autocrlf=false", ".", "clone"]);
        let p = c.to_str().unwrap();
        write(&c, "a.txt", "mine\n");
        assert_eq!(switch("local", p, "other", Some("origin"), false, "plain", ""), Ok(Switched { state: "blocked", files: vec!["a.txt".into()] }));
        assert_eq!(switch("local", p, "feat/x", None, true, "plain", ""), Ok(Switched::to("done")));
        assert_eq!((on(&c).as_str(), read(&c, "a.txt").as_str()), ("feat/x", "mine\n"));
        assert!(switch("local", p, "bad..name", None, true, "plain", "").is_err());
        run(&c, &["checkout", "-q", "a.txt"]);
        assert_eq!(switch("local", p, "other", Some("origin"), false, "plain", ""), Ok(Switched::to("done")));
        assert_eq!(run(&c, &["rev-parse", "--abbrev-ref", "@{upstream}"]).trim(), "origin/other");
        std::fs::remove_dir_all(&d).ok();
    }

    #[test]
    fn status_paths_include_a_renames_old_name() {
        assert_eq!(changed("R  new.txt\0old.txt\0?? a b.txt\0 M c.txt\0"), ["new.txt", "old.txt", "a b.txt", "c.txt"]);
    }
}
