//! Copying files and folders between this machine and an ssh Environment, for the Editor Window's
//! tree (Download…, Upload Files…, Upload Folder…).
//!
//! Each transfer is one ssh call: a file's bytes through `cat`, a folder as a tar stream. Both ends
//! write beside the target under a temporary name and rename once everything arrived, so a dropped
//! connection or a cancel never leaves half a file where a whole one was.

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::ipc::Channel;

use crate::shared::spawn::{expand_home, remote_path, sq};
use crate::shared::{envssh, remote};

/// What a cancelled transfer fails with (transfers.ts `CANCELLED`).
const CANCELLED: &str = "cancelled";
/// What a transfer fails with when something is at the target and `clobber` is off.
const EXISTS: &str = "already exists";
/// Last in an uploaded folder's tar: without it the remote end throws away what it unpacked. A tar
/// cut off between two files unpacks without an error.
const COMPLETE: &str = ".tri-code-upload-complete";
/// How often progress is sent to the window.
const EVERY: Duration = Duration::from_millis(100);

/// How far a transfer is. `total` of a folder is the sum of its files.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Progress {
    pub done: u64,
    pub total: u64,
}

/// What a finished transfer has to say.
#[derive(Debug, PartialEq, Serialize)]
pub struct Finished {
    /// Links, and files whose names this machine can't hold, left out of a folder.
    pub skipped: u32,
}

/// A file or folder on this machine picked or dropped for upload.
#[derive(Debug, Serialize)]
pub struct LocalItem {
    pub path: String,
    pub name: String,
    pub dir: bool,
    /// Bytes for a file; 0 for a folder.
    pub size: u64,
}

// ---- running transfers, so one can be cancelled ------------------------------------------------

#[derive(Default)]
struct Job {
    cancelled: AtomicBool,
    /// The ssh running for it. Killing it unblocks whichever read or write is waiting on it.
    child: Mutex<Option<Child>>,
}

static JOBS: LazyLock<Mutex<HashMap<String, Arc<Job>>>> = LazyLock::new(Default::default);

impl Job {
    fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        if let Some(c) = self.child.lock().unwrap().as_mut() {
            let _ = c.kill();
        }
    }

    fn check(&self) -> Result<(), String> {
        if self.cancelled.load(Ordering::SeqCst) { Err(CANCELLED.into()) } else { Ok(()) }
    }
}

/// Run `f` as transfer `id` on a blocking thread.
async fn job<T: Send + 'static>(id: String, f: impl FnOnce(&Arc<Job>) -> Result<T, String> + Send + 'static) -> Result<T, String> {
    let job = Arc::new(Job::default());
    JOBS.lock().unwrap().insert(id.clone(), job.clone());
    let out = tauri::async_runtime::spawn_blocking(move || {
        let out = f(&job);
        // Killing ssh fails the copy with an error of its own; say what really happened.
        job.check().and(out)
    })
    .await
    .map_err(|e| e.to_string());
    JOBS.lock().unwrap().remove(&id);
    out?
}

#[tauri::command]
pub fn transfer_cancel(id: String) {
    if let Some(job) = JOBS.lock().unwrap().get(&id).cloned() {
        job.cancel();
    }
}

/// What the picked or dropped paths are. One that can't be read is left out.
#[tauri::command]
pub async fn transfer_items(paths: Vec<String>) -> Result<Vec<LocalItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        paths
            .into_iter()
            .filter_map(|path| {
                let meta = std::fs::metadata(&path).ok()?;
                let name = Path::new(&path).file_name()?.to_str()?.to_string();
                Some(LocalItem { name, dir: meta.is_dir(), size: if meta.is_dir() { 0 } else { meta.len() }, path })
            })
            .collect()
    })
    .await
    .map_err(|e| e.to_string())
}

/// Copy the file or folder `path` on `host` to `to` on this machine. A folder in a git repo comes
/// without what git ignores, unless `everything` (or it is itself ignored).
#[tauri::command]
#[allow(clippy::too_many_arguments)] // the frontend's call, by name
pub async fn transfer_download(
    id: String, host: String, path: String, dir: bool, to: String, clobber: bool, everything: bool, on_progress: Channel<Progress>,
) -> Result<Finished, String> {
    job(id, move |job| {
        let to = PathBuf::from(expand_home(&to));
        if !clobber && to.exists() {
            return Err(format!("{} {EXISTS}", to.display()));
        }
        let meter = Meter::new(move |p| drop(on_progress.send(p)));
        if dir { download_dir(job, &host, &path, &to, everything, meter) } else { download_file(job, &host, &path, &to, meter) }
    })
    .await
}

/// Copy the file or folder `from` on this machine to `path` on `host`. A folder already there is
/// merged into: files of the same name are replaced and the rest stay.
#[tauri::command]
pub async fn transfer_upload(id: String, host: String, from: String, path: String, clobber: bool, on_progress: Channel<Progress>) -> Result<Finished, String> {
    job(id, move |job| {
        let from = PathBuf::from(expand_home(&from));
        let meter = Meter::new(move |p| drop(on_progress.send(p)));
        if from.is_dir() { upload_dir(job, &host, &from, &path, clobber, meter) } else { upload_file(job, &host, &from, &path, clobber, meter) }
    })
    .await
}

// ---- progress ----------------------------------------------------------------------------------

/// Counts bytes and reports them, at most every `EVERY`.
struct Meter {
    at: Progress,
    last: Instant,
    send: Box<dyn Fn(Progress) + Send>,
}

impl Meter {
    fn new(send: impl Fn(Progress) + Send + 'static) -> Self {
        Self { at: Progress { done: 0, total: 0 }, last: Instant::now(), send: Box::new(send) }
    }

    fn total(&mut self, total: u64) {
        self.at.total = total;
        (self.send)(self.at);
    }

    fn add(&mut self, n: usize) {
        self.at.done += n as u64;
        if self.last.elapsed() >= EVERY {
            self.last = Instant::now();
            (self.send)(self.at);
        }
    }
}

/// A reader whose bytes count on the meter, and which fails once the transfer is cancelled: killing
/// ssh isn't enough while something else still holds the other end of its pipe.
struct Metered<'a, R> {
    inner: R,
    meter: &'a mut Meter,
    job: &'a Job,
}

impl<R: Read> Read for Metered<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        self.job.check().map_err(io::Error::other)?;
        let n = self.inner.read(buf)?;
        self.meter.add(n);
        Ok(n)
    }
}

// ---- ssh ---------------------------------------------------------------------------------------

/// A running ssh: its pipes, and how it ended.
struct Ssh {
    job: Arc<Job>,
    host: String,
    stderr: Option<std::thread::JoinHandle<String>>,
}

fn start(job: &Arc<Job>, host: &str, inner: &str, input: bool) -> Result<(Ssh, Option<std::process::ChildStdin>, std::process::ChildStdout), String> {
    envssh::check(host)?;
    let mut cmd = remote::command_kept_alive(host, &format!("sh -c {}", sq(inner)));
    cmd.stdin(if input { Stdio::piped() } else { Stdio::null() }).stdout(Stdio::piped()).stderr(Stdio::piped());
    // Held across the spawn, so a cancel either finds the child or is seen by the check.
    let mut slot = job.child.lock().unwrap();
    job.check()?;
    let mut child = cmd.spawn().map_err(|e| format!("ssh: {e}"))?;
    let (stdin, stdout, mut err) = (child.stdin.take(), child.stdout.take().expect("piped"), child.stderr.take().expect("piped"));
    let stderr = std::thread::spawn(move || {
        let mut s = Vec::new();
        let _ = err.read_to_end(&mut s);
        String::from_utf8_lossy(&s).trim().to_string()
    });
    *slot = Some(child);
    drop(slot);
    Ok((Ssh { job: job.clone(), host: host.into(), stderr: Some(stderr) }, stdin, stdout))
}

impl Ssh {
    /// Wait for it to end; its error when it failed. The lock is let go between looks, for a cancel.
    fn finish(mut self) -> Result<(), String> {
        let status = loop {
            if let Some(c) = self.job.child.lock().unwrap().as_mut() {
                if let Some(s) = c.try_wait().map_err(|e| e.to_string())? {
                    break s;
                }
            }
            std::thread::sleep(Duration::from_millis(15));
        };
        *self.job.child.lock().unwrap() = None;
        let err = self.stderr.take().and_then(|t| t.join().ok()).unwrap_or_default();
        if status.success() {
            return Ok(());
        }
        Err(match (status.code(), err.is_empty()) {
            // ssh's own failure, as opposed to the script's.
            (Some(255) | None, _) => format!("lost the connection to {}{}", self.host, if err.is_empty() { String::new() } else { format!(": {err}") }),
            (_, true) => format!("{}: the copy failed", self.host),
            (_, false) => err,
        })
    }
}

impl Drop for Ssh {
    /// Left early (the disk is full, say): end ssh rather than leave it waiting on a pipe.
    fn drop(&mut self) {
        if let Some(mut c) = self.job.child.lock().unwrap().take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

// ---- temporary names ---------------------------------------------------------------------------

/// Where a download is written until it is whole: beside its target, gone again unless `keep`.
struct Part {
    path: PathBuf,
    kept: bool,
}

impl Part {
    fn beside(to: &Path) -> Result<Self, String> {
        static N: AtomicU64 = AtomicU64::new(0);
        let name = to.file_name().ok_or("no name to save as")?.to_string_lossy();
        let n = N.fetch_add(1, Ordering::Relaxed);
        Ok(Self { path: to.with_file_name(format!(".{name}.{}-{n}.part", std::process::id())), kept: false })
    }
}

impl Drop for Part {
    fn drop(&mut self) {
        if !self.kept {
            let _ = std::fs::remove_file(&self.path);
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}

// ---- download ----------------------------------------------------------------------------------

/// The size on the first line, then that many bytes: a log growing meanwhile is cut there.
fn cat_script(path: &str) -> String {
    format!(
        "p={}; [ -f \"$p\" ] || {{ echo {} >&2; exit 2; }}; [ -r \"$p\" ] || {{ echo {} >&2; exit 2; }}; \
         n=$(($(wc -c < \"$p\"))); echo $n; [ $n -eq 0 ] || head -c $n \"$p\"",
        remote_path(path),
        sq(&format!("{path}: no such file")),
        sq(&format!("{path}: permission denied")),
    )
}

fn first_line(out: &mut impl BufRead) -> Option<u64> {
    let mut line = String::new();
    out.read_line(&mut line).ok()?;
    line.trim().parse().ok()
}

fn download_file(job: &Arc<Job>, host: &str, path: &str, to: &Path, mut meter: Meter) -> Result<Finished, String> {
    let (ssh, _, out) = start(job, host, &cat_script(path), false)?;
    let mut out = BufReader::with_capacity(1 << 17, out);
    let Some(total) = first_line(&mut out) else {
        return Err(ssh.finish().err().unwrap_or_else(|| "unexpected output from ssh".into()));
    };
    meter.total(total);
    let mut part = Part::beside(to)?;
    let mut file = File::create(&part.path).map_err(|e| format!("{}: {e}", to.display()))?;
    let n = io::copy(&mut Metered { inner: out, meter: &mut meter, job }, &mut file).map_err(|e| format!("{}: {e}", to.display()))?;
    drop(file);
    ssh.finish()?;
    if n != total {
        return Err(format!("lost the connection to {host}: {n} of {total} bytes arrived"));
    }
    job.check()?;
    std::fs::rename(&part.path, to).map_err(|e| format!("{}: {e}", to.display()))?;
    part.kept = true;
    Ok(Finished { skipped: 0 })
}

/// The size on the first line, then a tar of the folder's contents.
///
/// In a git repo git lists what to send. A tracked file deleted on disk is listed too, so each
/// name is looked at first. GNU tar ends with 1 when a file changed while it was read, which is no
/// reason to throw the download away.
fn tar_script(path: &str, everything: bool) -> String {
    let sum = "awk '{s+=$5} END {printf \"%.0f\\n\", s}'";
    let tar = "COPYFILE_DISABLE=1 tar";
    let end = "s=$?; [ $s -eq 1 ] && tar --version 2>/dev/null | grep -q GNU && s=0; exit $s";
    let git = if everything { "false" } else { "[ \"$(git rev-parse --is-inside-work-tree 2>/dev/null)\" = true ] && ! git check-ignore -q . 2>/dev/null" };
    format!(
        "cd {} || exit 2; \
         if {git}; then \
           l() {{ git ls-files -z -co --exclude-standard | xargs -0 sh -c 'for f do if [ -e \"$f\" ] || [ -L \"$f\" ]; then printf \"%s\\0\" \"$f\"; fi; done' sh; }}; \
           l | xargs -0 sh -c '[ $# -eq 0 ] || ls -lnd -- \"$@\"' sh 2>/dev/null | {sum}; \
           l | {tar} -cf - --null -T -; {end}; \
         else \
           find . -type f -exec ls -lnd {{}} + 2>/dev/null | {sum}; \
           {tar} -cf - .; {end}; \
         fi",
        remote_path(path),
    )
}

fn download_dir(job: &Arc<Job>, host: &str, path: &str, to: &Path, everything: bool, mut meter: Meter) -> Result<Finished, String> {
    let (ssh, _, out) = start(job, host, &tar_script(path, everything), false)?;
    let mut out = BufReader::with_capacity(1 << 17, out);
    let Some(total) = first_line(&mut out) else {
        return Err(ssh.finish().err().unwrap_or_else(|| "unexpected output from ssh".into()));
    };
    meter.total(total);
    let mut part = Part::beside(to)?;
    std::fs::create_dir_all(&part.path).map_err(|e| format!("{}: {e}", to.display()))?;
    let unpacked = unpack(job, &mut out, &part.path, &mut meter);
    let skipped = match unpacked {
        Ok(n) => {
            // tar pads its end; read it so the other side isn't writing into a closed pipe.
            let _ = io::copy(&mut out, &mut io::sink());
            ssh.finish()?;
            n
        }
        // A cut stream is ssh's failure to explain; a full disk is ours.
        Err(e) if e.cut => return Err(ssh.finish().err().unwrap_or(e.msg)),
        Err(e) => return Err(e.msg),
    };
    job.check()?;
    settle_dir(&part.path, to).map_err(|e| format!("{}: {e}", to.display()))?;
    part.kept = !part.path.exists();
    Ok(Finished { skipped })
}

struct UnpackError {
    msg: String,
    /// The stream ended or broke, rather than this machine failing to write.
    cut: bool,
}

/// Write a tar's files and folders under `dir`. Links are left out (Windows needs a privilege to
/// make one, and one could point outside), and so is a name this machine can't hold.
fn unpack(job: &Job, from: impl Read, dir: &Path, meter: &mut Meter) -> Result<u32, UnpackError> {
    let cut = |e: io::Error| UnpackError { msg: e.to_string(), cut: true };
    let ours = |p: &Path, e: io::Error| UnpackError { msg: format!("{}: {e}", p.display()), cut: false };
    let mut tar = tar::Archive::new(from);
    let mut skipped = 0;
    for entry in tar.entries().map_err(cut)? {
        let mut entry = entry.map_err(cut)?;
        job.check().map_err(|msg| UnpackError { msg, cut: false })?;
        let kind = entry.header().entry_type();
        let Some(at) = entry.path().ok().and_then(|p| safe_join(dir, &p)) else {
            skipped += 1;
            continue;
        };
        if kind.is_dir() {
            std::fs::create_dir_all(&at).map_err(|e| ours(&at, e))?;
        } else if kind.is_file() || kind.is_contiguous() || kind.is_gnu_sparse() {
            if let Some(d) = at.parent() {
                std::fs::create_dir_all(d).map_err(|e| ours(d, e))?;
            }
            let mut file = BufWriter::with_capacity(1 << 17, File::create(&at).map_err(|e| ours(&at, e))?);
            let mut buf = [0u8; 1 << 16];
            loop {
                let n = entry.read(&mut buf).map_err(cut)?;
                if n == 0 {
                    break;
                }
                file.write_all(&buf[..n]).map_err(|e| ours(&at, e))?;
                meter.add(n);
            }
            file.flush().map_err(|e| ours(&at, e))?;
            #[cfg(unix)]
            if let Ok(mode) = entry.header().mode() {
                use std::os::unix::fs::PermissionsExt;
                let _ = std::fs::set_permissions(&at, std::fs::Permissions::from_mode(mode & 0o777));
            }
        } else {
            skipped += 1;
        }
    }
    Ok(skipped)
}

/// `rel` under `dir`, or None when it would leave it or has a name this system can't hold.
fn safe_join(dir: &Path, rel: &Path) -> Option<PathBuf> {
    let mut out = dir.to_path_buf();
    for part in rel.components() {
        match part {
            std::path::Component::Normal(n) => {
                if cfg!(windows) && !windows_name(n.to_str()?) {
                    return None;
                }
                out.push(n);
            }
            std::path::Component::CurDir => {}
            _ => return None,
        }
    }
    Some(out)
}

/// Whether Windows can hold a file called `n`. `a:b` would write a hidden stream of `a`, and `nul`
/// or `com1.txt` would open a device.
fn windows_name(n: &str) -> bool {
    let stem = n.split('.').next().unwrap_or("").trim_end().to_ascii_lowercase();
    let port = |p: &str| stem.strip_prefix(p).is_some_and(|d| d.len() == 1 && d.as_bytes()[0].is_ascii_digit());
    !n.contains(|c: char| c < ' ' || "<>:\"|?*\\/".contains(c)) && !n.ends_with(['.', ' ']) && !matches!(stem.as_str(), "con" | "prn" | "aux" | "nul") && !port("com") && !port("lpt")
}

/// Move the unpacked folder to `to`; into the folder already there, file by file.
fn settle_dir(part: &Path, to: &Path) -> io::Result<()> {
    if !to.exists() {
        return std::fs::rename(part, to);
    }
    std::fs::create_dir_all(to)?;
    for e in std::fs::read_dir(part)? {
        let e = e?;
        let at = to.join(e.file_name());
        if e.file_type()?.is_dir() {
            settle_dir(&e.path(), &at)?;
        } else {
            std::fs::rename(e.path(), &at)?;
        }
    }
    std::fs::remove_dir_all(part)
}

// ---- upload ------------------------------------------------------------------------------------

fn refuse(path: &str, clobber: bool) -> String {
    if clobber {
        return String::new();
    }
    // stdin is drained, so ssh is not left writing into a closed pipe.
    format!("if [ -e \"$p\" ] || [ -L \"$p\" ]; then cat > /dev/null; echo {} >&2; exit 3; fi; ", sq(&format!("{path} {EXISTS}")))
}

/// Take `size` bytes from stdin. A replaced file keeps its permissions, and a link stays one: the
/// file it points to is replaced.
fn put_script(path: &str, size: u64, clobber: bool) -> String {
    format!(
        "p={}; {}[ -d \"$p\" ] && {{ cat > /dev/null; echo {} >&2; exit 3; }}; \
         [ -L \"$p\" ] && p=$(readlink -f \"$p\"); \
         t=\"$(dirname \"$p\")/.tri-code-$$.part\"; trap 'rm -f \"$t\"' EXIT; trap 'exit 1' HUP INT TERM; \
         if [ -f \"$p\" ]; then cp -p \"$p\" \"$t\" || exit 4; fi; \
         cat > \"$t\" || exit 4; \
         [ $(wc -c < \"$t\") -eq {size} ] || {{ echo 'the upload was cut off' >&2; exit 5; }}; \
         mv -f \"$t\" \"$p\"",
        remote_path(path),
        refuse(path, clobber),
        sq(&format!("{path} is a folder")),
    )
}

fn upload_file(job: &Arc<Job>, host: &str, from: &Path, path: &str, clobber: bool, mut meter: Meter) -> Result<Finished, String> {
    let ours = |e: io::Error| format!("{}: {e}", from.display());
    let file = File::open(from).map_err(ours)?;
    let size = file.metadata().map_err(ours)?.len();
    meter.total(size);
    let (ssh, stdin, _out) = start(job, host, &put_script(path, size, clobber), true)?;
    let mut stdin = stdin.expect("piped");
    // A write that fails means the other end went away: its own error says why.
    let sent = io::copy(&mut Metered { inner: file.take(size), meter: &mut meter, job }, &mut BufWriter::with_capacity(1 << 17, &mut stdin));
    drop(stdin);
    ssh.finish()?;
    sent.map_err(ours)?;
    Ok(Finished { skipped: 0 })
}

/// Unpack a tar from stdin beside the target, then move it there, or into the folder there.
fn untar_script(path: &str, clobber: bool) -> String {
    format!(
        "p={}; {}if [ -e \"$p\" ] && [ ! -d \"$p\" ]; then cat > /dev/null; echo {} >&2; exit 3; fi; \
         t=\"$(dirname \"$p\")/.tri-code-$$.part\"; trap 'rm -rf \"$t\"' EXIT; trap 'exit 1' HUP INT TERM; \
         mkdir \"$t\" && tar -xof - -C \"$t\" || exit 4; \
         [ -f \"$t/{COMPLETE}\" ] || {{ echo 'the upload was cut off' >&2; exit 5; }}; rm -f \"$t/{COMPLETE}\"; \
         if [ -d \"$p\" ]; then cp -R \"$t/.\" \"$p/\"; else mv \"$t\" \"$p\"; fi",
        remote_path(path),
        refuse(path, clobber),
        sq(&format!("{path} is a file")),
    )
}

/// Everything under `root` to put in the tar: folders and files, links left out.
fn walk(job: &Job, root: &Path) -> Result<(Vec<(PathBuf, bool)>, u64, u32), String> {
    let (mut out, mut size, mut skipped) = (Vec::new(), 0, 0);
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        job.check()?;
        for e in std::fs::read_dir(&dir).map_err(|e| format!("{}: {e}", dir.display()))? {
            let e = e.map_err(|e| format!("{}: {e}", dir.display()))?;
            let (at, kind) = (e.path(), e.file_type().map_err(|e| e.to_string())?);
            if kind.is_dir() {
                out.push((at.clone(), true));
                stack.push(at);
            } else if kind.is_file() {
                size += e.metadata().map_or(0, |m| m.len());
                out.push((at, false));
            } else {
                skipped += 1;
            }
        }
    }
    Ok((out, size, skipped))
}

fn write_tar(job: &Job, root: &Path, items: &[(PathBuf, bool)], to: impl Write, meter: &mut Meter) -> io::Result<()> {
    let mut tar = tar::Builder::new(to);
    for (at, dir) in items {
        let rel = at.strip_prefix(root).map_err(io::Error::other)?;
        if *dir {
            tar.append_dir(rel, at)?;
            continue;
        }
        let file = File::open(at).map_err(|e| io::Error::new(e.kind(), format!("{}: {e}", at.display())))?;
        let meta = file.metadata()?;
        let mut head = tar::Header::new_gnu();
        head.set_metadata(&meta);
        // Exactly the size in the header, or every file after it would be read out of place.
        let body = file.take(meta.len()).chain(io::repeat(0)).take(meta.len());
        tar.append_data(&mut head, rel, Metered { inner: body, meter, job })?;
    }
    let mut head = tar::Header::new_gnu();
    head.set_size(0);
    head.set_mode(0o600);
    tar.append_data(&mut head, COMPLETE, io::empty())?;
    tar.into_inner()?.flush()
}

fn upload_dir(job: &Arc<Job>, host: &str, from: &Path, path: &str, clobber: bool, mut meter: Meter) -> Result<Finished, String> {
    let (items, size, skipped) = walk(job, from)?;
    meter.total(size);
    let (ssh, stdin, _out) = start(job, host, &untar_script(path, clobber), true)?;
    let mut stdin = stdin.expect("piped");
    let sent = write_tar(job, from, &items, BufWriter::with_capacity(1 << 17, &mut stdin), &mut meter);
    drop(stdin);
    match (sent, ssh.finish()) {
        // A file here that can't be read stops the tar; the other end only knows it was cut off.
        (Err(e), _) if e.kind() != io::ErrorKind::BrokenPipe && e.raw_os_error().is_none() => Err(e.to_string()),
        (_, Err(e)) => Err(e),
        (Err(e), Ok(())) => Err(e.to_string()),
        (Ok(()), Ok(())) => Ok(Finished { skipped }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("tri-transfer-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&p);
        std::fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn names_windows_cannot_hold_are_known() {
        for bad in ["a:b", "nul", "COM1.txt", "what?", "dot.", "space ", "a\\b"] {
            assert!(!windows_name(bad), "{bad}");
        }
        for good in ["a.ts", ".env", "console.log", "com10", "nullable.rs", "naïve.md"] {
            assert!(windows_name(good), "{good}");
        }
    }

    #[test]
    fn a_tar_entry_cannot_leave_the_folder() {
        let d = Path::new("root");
        assert_eq!(safe_join(d, Path::new("./a/b.txt")), Some(d.join("a").join("b.txt")));
        assert_eq!(safe_join(d, Path::new("../x")), None);
        assert_eq!(safe_join(d, Path::new("/etc/passwd")), None);
        assert_eq!(safe_join(d, Path::new("a/../../x")), None);
    }

    #[test]
    fn a_folder_survives_the_tar_both_ways() {
        let root = tmp("round");
        let from = root.join("from");
        std::fs::create_dir_all(from.join("a/empty")).unwrap();
        std::fs::write(from.join("a/b.txt"), "hello").unwrap();
        std::fs::write(from.join(format!("{}.txt", "long".repeat(40))), "x").unwrap();
        let job = Job::default();
        let (items, size, skipped) = walk(&job, &from).unwrap();
        assert_eq!((size, skipped), (6, 0));
        let mut bytes = Vec::new();
        write_tar(&job, &from, &items, &mut bytes, &mut Meter::new(|_| {})).unwrap();
        let to = root.join("to");
        std::fs::create_dir_all(&to).unwrap();
        let mut meter = Meter::new(|_| {});
        assert_eq!(unpack(&job, &bytes[..], &to, &mut meter).map_err(|e| e.msg).unwrap(), 0);
        assert_eq!(meter.at.done, 6);
        assert_eq!(std::fs::read_to_string(to.join("a/b.txt")).unwrap(), "hello");
        assert!(to.join("a/empty").is_dir() && to.join(COMPLETE).exists());
        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn a_download_merges_into_the_folder_there() {
        let root = tmp("merge");
        let (part, to) = (root.join("part"), root.join("to"));
        std::fs::create_dir_all(part.join("d")).unwrap();
        std::fs::create_dir_all(to.join("d")).unwrap();
        std::fs::write(part.join("d/new"), "2").unwrap();
        std::fs::write(part.join("d/same"), "2").unwrap();
        std::fs::write(to.join("d/same"), "1").unwrap();
        std::fs::write(to.join("d/mine"), "1").unwrap();
        settle_dir(&part, &to).unwrap();
        let read = |f: &str| std::fs::read_to_string(to.join("d").join(f)).unwrap();
        assert_eq!([read("new"), read("same"), read("mine")], ["2", "2", "1"]);
        assert!(!part.exists());
        std::fs::remove_dir_all(&root).ok();
    }
}
