//! The WhatsApp accounts linked here, what the user calls them, and the PIN that hides their
//! messages: `whatsapp/accounts.json` in the app's local data.
//!
//! The PIN is a gate inside tri-code, like an Environment's: while it is locked, the commands in
//! mod.rs give out no text, photo or file of an account that hides its messages. It doesn't encrypt
//! `chats.db`. It starts locked at every launch.

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

use crate::shared::envssh::{digest, new_salt, valid_pin};

/// The account from before there could be several. Its files are in `whatsapp/` itself; the others
/// have a folder of their own in it.
pub const FIRST: &str = "main";

/// Wrong PINs in a row before a wait, and the wait.
const TRIES: u32 = 5;
const COOL: Duration = Duration::from_secs(30);

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub name: String,
    /// A lucide icon's name.
    pub icon: String,
    /// One of the theme's colours by name ("moss"), or `#rrggbb`.
    pub color: String,
    /// Its messages need the PIN.
    #[serde(default)]
    pub hide: bool,
    /// It has been linked. One that never was is dropped at the next launch.
    #[serde(default)]
    pub linked: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Pin {
    salt: String,
    hash: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct Kept {
    accounts: Vec<Account>,
    #[serde(default)]
    pin: Option<Pin>,
    /// Minutes without use after which the window locks the messages again.
    #[serde(default = "relock")]
    relock: u32,
    /// People see when the user is online and typing, and the user sees it of them.
    #[serde(default = "online")]
    online: bool,
}

fn online() -> bool {
    true
}

fn relock() -> u32 {
    5
}

pub struct Book {
    file: PathBuf,
    kept: Kept,
    /// The PIN was given since the last lock.
    open: bool,
    wrong: u32,
    cool: Option<Instant>,
}

impl Book {
    /// `dir` is `whatsapp/`.
    pub fn load(dir: &Path) -> Result<Self, String> {
        let file = dir.join("accounts.json");
        let kept = match std::fs::read(&file) {
            // Not started over when it can't be read: that would forget the PIN and show everything.
            Ok(b) => serde_json::from_slice(&b).map_err(|e| format!("couldn't read {}: {e}", file.display()))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let first = Account {
                    id: FIRST.into(),
                    name: "Personal".into(),
                    icon: "message-circle".into(),
                    color: "moss".into(),
                    hide: false,
                    linked: dir.join("session.db").exists(),
                };
                Kept { accounts: vec![first], pin: None, relock: relock(), online: online() }
            }
            Err(e) => return Err(format!("couldn't read {}: {e}", file.display())),
        };
        Ok(Self { file, kept, open: false, wrong: 0, cool: None })
    }

    /// Change what is kept, or nothing when it can't be written.
    fn change<T>(&mut self, f: impl FnOnce(&mut Kept) -> Result<T, String>) -> Result<T, String> {
        let mut next = self.kept.clone();
        let v = f(&mut next)?;
        if !next.accounts.iter().any(|a| a.hide) {
            next.pin = None;
        }
        let part = self.file.with_extension("json.part");
        std::fs::write(&part, serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?)
            .and_then(|()| std::fs::rename(&part, &self.file))
            .map_err(|e| format!("couldn't keep the accounts: {e}"))?;
        self.kept = next;
        Ok(v)
    }

    pub fn accounts(&self) -> &[Account] {
        &self.kept.accounts
    }

    pub fn get(&self, id: &str) -> Option<&Account> {
        self.kept.accounts.iter().find(|a| a.id == id)
    }

    /// Drop accounts whose linking was never finished, unless no other is linked.
    pub fn prune(&mut self) -> Result<Vec<String>, String> {
        if !self.kept.accounts.iter().any(|a| a.linked) || self.kept.accounts.iter().all(|a| a.linked) {
            return Ok(vec![]);
        }
        self.change(|k| {
            let gone = k.accounts.iter().filter(|a| !a.linked).map(|a| a.id.clone()).collect();
            k.accounts.retain(|a| a.linked);
            Ok(gone)
        })
    }

    pub fn add(&mut self, name: &str, icon: &str, color: &str) -> Result<String, String> {
        let mut bytes = [0u8; 6];
        getrandom::getrandom(&mut bytes).map_err(|e| e.to_string())?;
        let id: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
        let account = Account { id: id.clone(), name: named(name)?, icon: icon.into(), color: color.into(), hide: false, linked: false };
        self.change(|k| {
            k.accounts.push(account);
            Ok(())
        })?;
        Ok(id)
    }

    pub fn set(&mut self, id: &str, name: &str, icon: &str, color: &str, hide: bool) -> Result<(), String> {
        let was = self.get(id).ok_or("that account is gone")?.hide;
        if hide && self.kept.pin.is_none() {
            return Err("choose a PIN first".into());
        }
        if was && !hide && !self.open {
            return Err("enter your PIN first".into());
        }
        let name = named(name)?;
        self.edit(id, |a| {
            a.name = name;
            a.icon = icon.into();
            a.color = color.into();
            a.hide = hide;
        })
    }

    pub fn linked(&mut self, id: &str) -> Result<(), String> {
        if self.get(id).is_none_or(|a| a.linked) {
            return Ok(());
        }
        self.edit(id, |a| a.linked = true)
    }

    fn edit(&mut self, id: &str, f: impl FnOnce(&mut Account)) -> Result<(), String> {
        self.change(|k| {
            f(k.accounts.iter_mut().find(|a| a.id == id).ok_or("that account is gone")?);
            Ok(())
        })
    }

    /// Its chats are deleted. The last one stays, unlinked, for the window to link again.
    pub fn remove(&mut self, id: &str) -> Result<(), String> {
        self.change(|k| {
            if let [only] = &mut k.accounts[..] {
                (only.linked, only.hide) = (false, false);
            } else {
                k.accounts.retain(|a| a.id != id);
            }
            Ok(())
        })
    }

    // ── the PIN ─────────────────────────────────────────────────────

    pub fn has_pin(&self) -> bool {
        self.kept.pin.is_some()
    }

    pub fn locked(&self) -> bool {
        self.has_pin() && !self.open
    }

    /// Whether its messages mustn't be shown now.
    pub fn hidden(&self, id: &str) -> bool {
        self.locked() && self.hides(id)
    }

    /// Whether they need the PIN at all. An alert goes by this: it shows over whatever is on screen.
    pub fn hides(&self, id: &str) -> bool {
        // An account that isn't known gives nothing away.
        self.get(id).is_none_or(|a| a.hide)
    }

    pub fn relock(&self) -> u32 {
        self.kept.relock
    }

    pub fn set_relock(&mut self, minutes: u32) -> Result<(), String> {
        if self.locked() {
            return Err("enter your PIN first".into());
        }
        self.change(|k| {
            k.relock = minutes.clamp(1, 24 * 60);
            Ok(())
        })
    }

    pub fn online(&self) -> bool {
        self.kept.online
    }

    pub fn set_online(&mut self, on: bool) -> Result<(), String> {
        self.change(|k| {
            k.online = on;
            Ok(())
        })
    }

    pub fn lock(&mut self) {
        self.open = false;
    }

    /// Count a try at the PIN and say what to check it against. Counted before the check, so many
    /// at once don't get round the wait.
    pub fn begin(&mut self) -> Result<Check, String> {
        let pin = self.kept.pin.as_ref().ok_or("no PIN is set")?;
        if let Some(left) = self.cool.and_then(|c| c.checked_duration_since(Instant::now())).filter(|d| !d.is_zero()) {
            return Err(format!("Too many tries. Wait {} s", left.as_secs() + 1));
        }
        self.wrong += 1;
        if self.wrong >= TRIES {
            self.wrong = 0;
            self.cool = Some(Instant::now() + COOL);
        }
        Ok(Check { salt: pin.salt.clone(), hash: pin.hash.clone() })
    }

    /// The PIN was right.
    pub fn unlock(&mut self) {
        (self.open, self.wrong, self.cool) = (true, 0, None);
    }

    /// Set the first PIN, or change it after the current one was given. `hide` is the account it is
    /// for: without an account that hides its messages there is no PIN.
    pub fn set_pin(&mut self, fresh: Fresh, hide: Option<&str>) -> Result<(), String> {
        if self.locked() {
            return Err("enter your PIN first".into());
        }
        self.change(|k| {
            if let Some(id) = hide {
                k.accounts.iter_mut().find(|a| a.id == id).ok_or("that account is gone")?.hide = true;
            }
            k.pin = Some(Pin { salt: fresh.salt, hash: fresh.hash });
            Ok(())
        })?;
        self.unlock();
        Ok(())
    }
}

/// What a typed PIN is checked against. Slow, so it is done without holding the book.
pub struct Check {
    salt: String,
    hash: String,
}

impl Check {
    pub fn passes(&self, pin: &str) -> bool {
        digest(&self.salt, pin) == self.hash
    }
}

/// A new PIN, hashed.
pub struct Fresh {
    salt: String,
    hash: String,
}

impl Fresh {
    pub fn new(pin: &str) -> Result<Self, String> {
        if !valid_pin(pin) {
            return Err("PIN must be 4–8 digits".into());
        }
        let salt = new_salt();
        Ok(Self { hash: digest(&salt, pin), salt })
    }
}

fn named(name: &str) -> Result<String, String> {
    let name: String = name.trim().chars().take(40).collect();
    if name.is_empty() { Err("give the account a name".into()) } else { Ok(name) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("tri-code-wa-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn the_account_from_before_is_the_first() {
        let d = dir("first");
        assert!(!Book::load(&d).unwrap().accounts()[0].linked);
        std::fs::write(d.join("session.db"), "").unwrap();
        let b = Book::load(&d).unwrap();
        assert_eq!((b.accounts().len(), b.accounts()[0].id.as_str(), b.accounts()[0].linked), (1, FIRST, true));
    }

    #[test]
    fn accounts_are_kept_and_unfinished_ones_dropped() {
        let d = dir("kept");
        let mut b = Book::load(&d).unwrap();
        b.linked(FIRST).unwrap();
        let work = b.add(" Work ", "briefcase", "#112233").unwrap();
        b.linked(&work).unwrap();
        b.add("Half done", "x", "moss").unwrap();
        assert!(b.add("  ", "x", "moss").is_err());
        let mut b = Book::load(&d).unwrap();
        assert_eq!(b.prune().unwrap().len(), 1);
        assert_eq!(b.accounts().iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["Personal", "Work"]);
        b.remove(FIRST).unwrap();
        assert_eq!(b.accounts().len(), 1);
        b.remove(&work).unwrap();
        assert!(!b.get(&work).unwrap().linked, "the last one stays, unlinked");
    }

    #[test]
    fn messages_stay_hidden_until_the_right_pin() {
        let d = dir("pin");
        let mut b = Book::load(&d).unwrap();
        b.linked(FIRST).unwrap();
        let work = b.add("Work", "briefcase", "ocean").unwrap();
        b.linked(&work).unwrap();
        assert!(b.set(FIRST, "Me", "house", "moss", true).is_err(), "needs a PIN first");
        assert!(Fresh::new("12a4").is_err() && Fresh::new("123").is_err());
        b.set_pin(Fresh::new("1234").unwrap(), Some(FIRST)).unwrap();
        assert!(!b.hidden(FIRST) && b.hides(FIRST), "open right after it is set");

        // A new launch.
        let mut b = Book::load(&d).unwrap();
        assert!(b.hidden(FIRST) && !b.hidden(&work) && b.hides("unknown"));
        assert!(b.set(FIRST, "Personal", "house", "moss", false).is_err());
        assert!(b.set_pin(Fresh::new("9999").unwrap(), None).is_err());
        assert!(b.set_relock(60).is_err());
        // Its name can change without the PIN.
        b.set(FIRST, "Private", "house", "moss", true).unwrap();
        assert!(!b.begin().unwrap().passes("9999"));
        assert!(b.begin().unwrap().passes("1234"));
        b.unlock();
        assert!(!b.hidden(FIRST));
        b.lock();
        assert!(b.hidden(FIRST));
        b.unlock();
        b.set(FIRST, "Private", "house", "moss", false).unwrap();
        assert!(!b.has_pin(), "nothing hidden, no PIN");
    }

    #[test]
    fn wrong_pins_bring_a_wait() {
        let mut b = Book::load(&dir("wait")).unwrap();
        b.set_pin(Fresh::new("1234").unwrap(), Some(FIRST)).unwrap();
        b.lock();
        for _ in 0..TRIES {
            assert!(b.begin().is_ok());
        }
        assert!(b.begin().is_err());
        b.cool = Some(Instant::now());
        assert!(b.begin().is_ok());
    }
}
