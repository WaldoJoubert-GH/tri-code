//! The Mail Window: Mail Accounts signed in with Microsoft, read through Microsoft Graph.
//!
//! Signing in is the authorization code flow with PKCE in the system browser, answered on a loopback
//! port, so there is no client secret. Refresh tokens stay in the OS credential store and access
//! tokens in this process; the frontend is never given either. Each account has its own tokens, so
//! one that expires leaves the others working. Read-only: the only mail permission asked for is Mail.Read.

use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};
use tauri_plugin_opener::OpenerExt;

/// tri-code's own app registration, given at build time. Without one, a sign-in needs a client ID.
const CLIENT_ID: Option<&str> = option_env!("TRI_CODE_MAIL_CLIENT_ID");
const LOGIN: &str = "https://login.microsoftonline.com";
const GRAPH: &str = "https://graph.microsoft.com/v1.0";
const SCOPES: &str = "offline_access User.Read Mail.Read";
/// How long a sign-in waits for the browser.
const SIGN_IN_WAIT: Duration = Duration::from_secs(10 * 60);
/// Windows keeps at most 2560 bytes per credential and a work account's refresh token can be longer.
const CHUNK: usize = 2000;
const MAX_CHUNKS: usize = 16;
const MAX_BODY: u64 = 16 * 1024 * 1024;

// ── errors ───────────────────────────────────────────────────────────

/// Why a call failed, in a form the window can act on.
#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Kind {
    /// The company has to approve the app: offer the approval link.
    NeedsAdmin,
    /// The account has to sign in again.
    SignedOut,
    Cancelled,
    NoClientId,
    Other,
}

#[derive(Serialize, Debug)]
pub struct MailError {
    kind: Kind,
    message: String,
}

type Res<T> = Result<T, MailError>;

fn fail(kind: Kind, message: impl Into<String>) -> MailError {
    MailError { kind, message: message.into() }
}

fn other(e: impl ToString) -> MailError {
    fail(Kind::Other, e.to_string())
}

/// What an OAuth error means. AADSTS65001 / 90094 / 90095 / 900941: consent is missing or only an admin
/// can give it.
fn oauth_error(error: &str, description: &str) -> MailError {
    let admin = ["AADSTS65001", "AADSTS90094", "AADSTS90095", "AADSTS900941"].iter().any(|c| description.contains(c));
    let kind = match error {
        _ if admin => Kind::NeedsAdmin,
        "invalid_grant" | "interaction_required" => Kind::SignedOut,
        "access_denied" => Kind::Cancelled,
        _ => Kind::Other,
    };
    // The rest is trace and correlation ids.
    let line = description.lines().next().unwrap_or("").split(" Trace ID:").next().unwrap_or("").trim();
    fail(kind, if line.is_empty() { error } else { line })
}

// ── accounts ─────────────────────────────────────────────────────────

/// A signed-in mailbox. Kept in mail.json without its tokens.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    pub id: String,
    pub provider: Provider,
    /// The user's name for it: "Personal", "Work".
    pub name: String,
    pub address: String,
    pub client_id: String,
    pub tenant: String,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Provider {
    Microsoft,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Held over each read-change-write of mail.json.
static FILE: Mutex<()> = Mutex::new(());

fn accounts_file(app: &AppHandle) -> Res<PathBuf> {
    let dir = app.path().app_data_dir().map_err(other)?;
    std::fs::create_dir_all(&dir).map_err(other)?;
    Ok(dir.join("mail.json"))
}

fn load(app: &AppHandle) -> Res<Vec<Account>> {
    match std::fs::read_to_string(accounts_file(app)?) {
        Ok(s) => serde_json::from_str(&s).map_err(|e| other(format!("mail.json can't be read: {e}"))),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(other(e)),
    }
}

/// Written aside then renamed, so never torn.
fn save(app: &AppHandle, accounts: &[Account]) -> Res<()> {
    let path = accounts_file(app)?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(accounts).map_err(other)?).map_err(other)?;
    std::fs::rename(&tmp, &path).map_err(other)
}

fn account(app: &AppHandle, id: &str) -> Res<Account> {
    load(app)?.into_iter().find(|a| a.id == id).ok_or_else(|| other("no such mail account"))
}

/// A tenant as it goes in a sign-in address: `common`, a tenant ID or a domain.
fn valid_tenant(t: &str) -> bool {
    !t.is_empty() && t.len() <= 253 && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '.')
}

fn valid_client(id: &str) -> bool {
    id.len() == 36 && id.chars().enumerate().all(|(i, c)| if [8, 13, 18, 23].contains(&i) { c == '-' } else { c.is_ascii_hexdigit() })
}

/// The app registration to use: the one given, else tri-code's own.
fn registration(client_id: Option<String>, tenant: Option<String>) -> Res<(String, String)> {
    let given = |s: Option<String>| s.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let client = given(client_id)
        .or(CLIENT_ID.map(String::from))
        .ok_or_else(|| fail(Kind::NoClientId, "This build has no Microsoft client ID of its own. Enter one to sign in."))?;
    if !valid_client(&client) {
        return Err(other("That isn't a client ID: it looks like 11111111-2222-3333-4444-555555555555."));
    }
    let tenant = given(tenant).unwrap_or_else(|| "common".into());
    if !valid_tenant(&tenant) {
        return Err(other("That isn't a tenant: use its ID or its domain."));
    }
    Ok((client, tenant))
}

// ── the credential store ─────────────────────────────────────────────

/// Entry `n` of an account's refresh token. Named by the app's identifier, so a test build has its own.
fn entry(app: &AppHandle, id: &str, n: usize) -> Res<keyring::Entry> {
    keyring::Entry::new(&format!("{}.mail", app.config().identifier), &format!("{id}.{n}")).map_err(other)
}

fn store_token(app: &AppHandle, id: &str, token: &str) -> Res<()> {
    let chunks: Vec<&[u8]> = token.as_bytes().chunks(CHUNK).collect();
    if chunks.is_empty() || chunks.len() > MAX_CHUNKS {
        return Err(other("the sign-in token has an unexpected size"));
    }
    for (n, c) in chunks.iter().enumerate() {
        entry(app, id, n)?.set_secret(c).map_err(other)?;
    }
    // What a longer token before this one left.
    erase_token(app, id, chunks.len())
}

fn read_token(app: &AppHandle, id: &str) -> Res<Option<String>> {
    let mut out = vec![];
    for n in 0..MAX_CHUNKS {
        match entry(app, id, n)?.get_secret() {
            Ok(b) => out.extend(b),
            Err(keyring::Error::NoEntry) => break,
            Err(e) => return Err(other(e)),
        }
    }
    if out.is_empty() { Ok(None) } else { String::from_utf8(out).map(Some).map_err(other) }
}

fn erase_token(app: &AppHandle, id: &str, from: usize) -> Res<()> {
    for n in from..MAX_CHUNKS {
        match entry(app, id, n)?.delete_credential() {
            Ok(()) => {}
            Err(keyring::Error::NoEntry) => break,
            Err(e) => return Err(other(e)),
        }
    }
    Ok(())
}

// ── tokens ───────────────────────────────────────────────────────────

struct Access {
    token: String,
    until: Instant,
}

/// One slot per account: its lock is held over a refresh, so two calls don't both spend the refresh
/// token, and a slow account doesn't hold up another.
type Slot = Arc<Mutex<Option<Access>>>;
static ACCESS: LazyLock<Mutex<HashMap<String, Slot>>> = LazyLock::new(Default::default);

fn slot(id: &str) -> Slot {
    lock(&ACCESS).entry(id.to_string()).or_default().clone()
}

#[derive(Deserialize)]
struct Tokens {
    access_token: String,
    refresh_token: Option<String>,
    #[serde(default)]
    expires_in: u64,
}

impl Tokens {
    fn access(&self) -> Access {
        // A minute early, so it doesn't run out on the way.
        Access { token: self.access_token.clone(), until: Instant::now() + Duration::from_secs(self.expires_in.saturating_sub(60)) }
    }
}

fn agent() -> ureq::Agent {
    let config = ureq::config::Config::builder().timeout_global(Some(Duration::from_secs(30))).http_status_as_error(false).build();
    ureq::Agent::new_with_config(config)
}

fn body(r: ureq::http::Response<ureq::Body>) -> Res<Value> {
    let bytes = r.into_body().with_config().limit(MAX_BODY).read_to_vec().map_err(other)?;
    serde_json::from_slice(&bytes).map_err(|e| other(format!("Microsoft's answer can't be read: {e}")))
}

fn text(v: &Value, key: &str) -> String {
    v[key].as_str().unwrap_or("").to_string()
}

fn ask_tokens(tenant: &str, form: &[(&str, &str)]) -> Res<Tokens> {
    let r = agent().post(format!("{LOGIN}/{tenant}/oauth2/v2.0/token")).send_form(form.iter().copied()).map_err(other)?;
    let ok = r.status().is_success();
    let v = body(r)?;
    if !ok {
        return Err(oauth_error(&text(&v, "error"), &text(&v, "error_description")));
    }
    serde_json::from_value(v).map_err(other)
}

/// An access token for the account, refreshed when it has run out. `not` is one Graph just refused.
fn access_token(app: &AppHandle, a: &Account, not: Option<&str>) -> Res<String> {
    let slot = slot(&a.id);
    let mut held = lock(&slot);
    if let Some(t) = held.as_ref().filter(|t| t.until > Instant::now() && Some(t.token.as_str()) != not) {
        return Ok(t.token.clone());
    }
    let refresh = read_token(app, &a.id)?.ok_or_else(|| fail(Kind::SignedOut, "Sign in again to read this account."))?;
    let form = [("client_id", a.client_id.as_str()), ("grant_type", "refresh_token"), ("refresh_token", &refresh), ("scope", SCOPES)];
    let t = ask_tokens(&a.tenant, &form)?;
    if let Some(r) = &t.refresh_token {
        store_token(app, &a.id, r)?;
    }
    let access = t.access();
    let token = access.token.clone();
    *held = Some(access);
    Ok(token)
}

// ── Graph ────────────────────────────────────────────────────────────

fn encode(s: &str) -> String {
    s.bytes().map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") }).collect()
}

/// GET from Graph, and only Graph: the token goes with the request.
fn graph_get(token: &str, url: &str) -> Res<ureq::http::Response<ureq::Body>> {
    if !url.starts_with(&format!("{GRAPH}/")) {
        return Err(other("not a Microsoft Graph address"));
    }
    agent()
        .get(url)
        .header("Authorization", format!("Bearer {token}"))
        // Ids that stay the same when a message moves to another folder.
        .header("Prefer", "IdType=\"ImmutableId\"")
        .call()
        .map_err(other)
}

fn graph_body(r: ureq::http::Response<ureq::Body>) -> Res<Value> {
    let status = r.status().as_u16();
    if status < 400 {
        return body(r);
    }
    let said = body(r).map(|v| text(&v["error"], "message")).unwrap_or_default();
    let or = |s: &str| if said.is_empty() { s.to_string() } else { said.clone() };
    Err(match status {
        401 => fail(Kind::SignedOut, "Sign in again to read this account."),
        429 => other("Microsoft is limiting requests for this account. Try again in a minute."),
        _ => other(or(&format!("Microsoft Graph answered {status}"))),
    })
}

fn graph(app: &AppHandle, id: &str, url: &str) -> Res<Value> {
    let a = account(app, id)?;
    let token = access_token(app, &a, None)?;
    let r = graph_get(&token, url)?;
    if r.status().as_u16() != 401 {
        return graph_body(r);
    }
    // Refused before its time (a password change, a revoked session): one try with a new token.
    graph_body(graph_get(&access_token(app, &a, Some(&token))?, url)?)
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Person {
    name: String,
    address: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Folder {
    id: String,
    name: String,
    unread: u64,
    total: u64,
}

/// A message as the list shows it. `account` goes with every one, so "All inboxes" can say whose it is.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Message {
    account: String,
    id: String,
    subject: String,
    from: Person,
    /// ISO 8601, UTC.
    received: String,
    preview: String,
    read: bool,
    attachments: bool,
    important: bool,
    /// Its page in Outlook on the web.
    link: String,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    messages: Vec<Message>,
    /// Pass back to `mail_list` for the messages after these.
    next: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Opened {
    #[serde(flatten)]
    message: Message,
    to: Vec<Person>,
    cc: Vec<Person>,
    /// The sender's HTML as it came: the frontend must clean it before showing it.
    html: Option<String>,
    text: Option<String>,
}

fn person(v: &Value) -> Person {
    Person { name: text(&v["emailAddress"], "name"), address: text(&v["emailAddress"], "address") }
}

fn people(v: &Value) -> Vec<Person> {
    v.as_array().map(|a| a.iter().map(person).collect()).unwrap_or_default()
}

fn message(account: &str, v: &Value) -> Message {
    Message {
        account: account.into(),
        id: text(v, "id"),
        subject: text(v, "subject"),
        from: person(&v["from"]),
        received: text(v, "receivedDateTime"),
        preview: text(v, "bodyPreview"),
        read: v["isRead"].as_bool().unwrap_or(true),
        attachments: v["hasAttachments"].as_bool().unwrap_or(false),
        important: v["importance"] == "high",
        link: text(v, "webLink"),
    }
}

fn page(account: &str, v: &Value) -> Page {
    Page {
        messages: v["value"].as_array().map(|a| a.iter().map(|m| message(account, m)).collect()).unwrap_or_default(),
        next: v["@odata.nextLink"].as_str().map(String::from),
    }
}

fn opened(account: &str, v: &Value) -> Opened {
    let content = Some(text(&v["body"], "content"));
    let is_html = v["body"]["contentType"].as_str().is_some_and(|t| t.eq_ignore_ascii_case("html"));
    let (html, text) = if is_html { (content, None) } else { (None, content) };
    Opened { message: message(account, v), to: people(&v["toRecipients"]), cc: people(&v["ccRecipients"]), html, text }
}

const FIELDS: &str = "id,subject,from,receivedDateTime,bodyPreview,isRead,hasAttachments,importance,webLink";

// ── signing in ───────────────────────────────────────────────────────

/// Raised by each sign-in and each cancel; a sign-in that is no longer the latest stops waiting.
static SIGN_IN: AtomicU64 = AtomicU64::new(0);

fn random() -> Res<String> {
    let mut b = [0u8; 32];
    getrandom::getrandom(&mut b).map_err(other)?;
    Ok(URL_SAFE_NO_PAD.encode(b))
}

fn challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

fn sign_in_url(client: &str, tenant: &str, redirect: &str, state: &str, challenge: &str) -> String {
    let q = [
        ("client_id", client),
        ("response_type", "code"),
        ("redirect_uri", redirect),
        ("response_mode", "query"),
        ("scope", SCOPES),
        ("state", state),
        ("code_challenge", challenge),
        ("code_challenge_method", "S256"),
        // Always ask which account: the browser is often signed in to another one.
        ("prompt", "select_account"),
    ];
    let q: Vec<String> = q.iter().map(|(k, v)| format!("{k}={}", encode(v))).collect();
    format!("{LOGIN}/{tenant}/oauth2/v2.0/authorize?{}", q.join("&"))
}

/// The query of a request's first line, decoded.
fn query(request: &str) -> HashMap<String, String> {
    let target = request.split_whitespace().nth(1).unwrap_or("");
    let q = target.split_once('?').map_or("", |(_, q)| q);
    tauri::Url::parse(&format!("http://localhost/?{q}")).map(|u| u.query_pairs().into_owned().collect()).unwrap_or_default()
}

/// The browser's answer in a request, or None when it is something else (a favicon, another page's try).
fn answer(request: &str, state: &str) -> Option<Res<String>> {
    let q = query(request);
    if q.get("state").map(String::as_str) != Some(state) {
        return None;
    }
    let get = |k: &str| q.get(k).cloned().unwrap_or_default();
    match q.get("code") {
        Some(code) => Some(Ok(code.clone())),
        None => Some(Err(oauth_error(&get("error"), &get("error_description")))),
    }
}

/// Read a request's first line; the rest is not needed.
fn first_line(s: &mut TcpStream) -> Option<String> {
    s.set_nonblocking(false).ok()?;
    s.set_read_timeout(Some(Duration::from_secs(2))).ok()?;
    let (mut got, mut buf) = (vec![], [0u8; 4096]);
    while !got.contains(&b'\n') && got.len() < 32 * 1024 {
        match s.read(&mut buf) {
            Ok(0) | Err(_) => break,
            Ok(n) => got.extend_from_slice(&buf[..n]),
        }
    }
    String::from_utf8_lossy(&got).lines().next().map(String::from)
}

fn reply(s: &mut TcpStream, status: &str, words: &str) {
    let page = format!("<!doctype html><meta charset=utf-8><title>tri-code</title><body style=\"font:16px system-ui;margin:20vh auto;max-width:28rem;text-align:center\"><p>{words}</p>");
    let _ = write!(s, "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{page}", page.len());
}

fn wait_for_code(listener: &TcpListener, state: &str, turn: u64) -> Res<String> {
    listener.set_nonblocking(true).map_err(other)?;
    let until = Instant::now() + SIGN_IN_WAIT;
    while Instant::now() < until {
        if SIGN_IN.load(Ordering::SeqCst) != turn {
            return Err(fail(Kind::Cancelled, "Sign-in cancelled."));
        }
        let Ok((mut s, _)) = listener.accept() else {
            std::thread::sleep(Duration::from_millis(100));
            continue;
        };
        match first_line(&mut s).and_then(|l| answer(&l, state)) {
            Some(Ok(code)) => {
                reply(&mut s, "200 OK", "Signed in. You can close this tab and go back to tri-code.");
                return Ok(code);
            }
            Some(Err(e)) => {
                reply(&mut s, "200 OK", "The sign-in didn't finish. Go back to tri-code to see why.");
                return Err(e);
            }
            None => reply(&mut s, "404 Not Found", "Nothing here."),
        }
    }
    Err(fail(Kind::Cancelled, "The sign-in took too long. Try again."))
}

fn sign_in(app: &AppHandle, name: &str, client: String, tenant: String) -> Res<Account> {
    let turn = SIGN_IN.fetch_add(1, Ordering::SeqCst) + 1;
    let listener = TcpListener::bind(("127.0.0.1", 0)).map_err(other)?;
    // Registered as http://localhost; Microsoft accepts any port on it.
    let redirect = format!("http://localhost:{}", listener.local_addr().map_err(other)?.port());
    let (state, verifier) = (random()?, random()?);
    let url = sign_in_url(&client, &tenant, &redirect, &state, &challenge(&verifier));
    app.opener().open_url(url, None::<&str>).map_err(other)?;
    let code = wait_for_code(&listener, &state, turn)?;
    let form = [
        ("client_id", client.as_str()),
        ("grant_type", "authorization_code"),
        ("code", &code),
        ("redirect_uri", &redirect),
        ("code_verifier", &verifier),
        ("scope", SCOPES),
    ];
    let t = ask_tokens(&tenant, &form)?;
    let refresh = t.refresh_token.as_deref().ok_or_else(|| other("Microsoft gave no refresh token"))?;
    let me = graph_body(graph_get(&t.access_token, &format!("{GRAPH}/me?$select=id,mail,userPrincipalName"))?)?;
    let id = text(&me, "id");
    if id.is_empty() {
        return Err(other("Microsoft didn't say which account signed in"));
    }
    let address = [text(&me, "mail"), text(&me, "userPrincipalName")].into_iter().find(|s| !s.is_empty()).unwrap_or_default();

    let _file = lock(&FILE);
    let mut all = load(app)?;
    let old = all.iter().position(|a| a.id == id);
    let name = match (name.trim(), old) {
        ("", Some(i)) => all[i].name.clone(),
        ("", None) => address.clone(),
        (n, _) => n.to_string(),
    };
    let a = Account { id: id.clone(), provider: Provider::Microsoft, name, address, client_id: client, tenant };
    let slot = slot(&id);
    let mut held = lock(&slot);
    store_token(app, &id, refresh)?;
    *held = Some(t.access());
    match old {
        Some(i) => all[i] = a.clone(),
        None => all.push(a.clone()),
    }
    save(app, &all)?;
    Ok(a)
}

// ── commands ─────────────────────────────────────────────────────────

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Res<T> + Send + 'static) -> Res<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(other)?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Setup {
    accounts: Vec<Account>,
    /// Whether this build can sign in without being given a client ID.
    own_client: bool,
}

#[tauri::command]
pub async fn mail_accounts(app: AppHandle) -> Res<Setup> {
    blocking(move || Ok(Setup { accounts: load(&app)?, own_client: CLIENT_ID.is_some() })).await
}

/// Sign in to an account in the system browser and keep it. Signing in to one already kept renews it.
#[tauri::command]
pub async fn mail_sign_in(app: AppHandle, name: String, client_id: Option<String>, tenant: Option<String>) -> Res<Account> {
    let (client, tenant) = registration(client_id, tenant)?;
    blocking(move || sign_in(&app, &name, client, tenant)).await
}

/// Stop waiting for the browser. Microsoft's "Need admin approval" page never comes back here, so
/// this is also how that ends.
#[tauri::command]
pub fn mail_sign_in_cancel() {
    SIGN_IN.fetch_add(1, Ordering::SeqCst);
}

/// The page where a company's admin approves the app for everyone there.
#[tauri::command]
pub fn mail_admin_link(client_id: Option<String>, tenant: Option<String>) -> Res<String> {
    let (client, tenant) = registration(client_id, tenant)?;
    // `common` also means personal accounts, which have no admin.
    let tenant = if tenant == "common" { "organizations" } else { &tenant };
    let scope = "https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Read";
    Ok(format!("{LOGIN}/{tenant}/v2.0/adminconsent?client_id={client}&scope={}&redirect_uri={}", encode(scope), encode("http://localhost")))
}

#[tauri::command]
pub async fn mail_rename(app: AppHandle, id: String, name: String) -> Res<()> {
    blocking(move || {
        let _file = lock(&FILE);
        let mut all = load(&app)?;
        let a = all.iter_mut().find(|a| a.id == id).ok_or_else(|| other("no such mail account"))?;
        if !name.trim().is_empty() {
            a.name = name.trim().to_string();
        }
        save(&app, &all)
    })
    .await
}

/// Forget an account and its tokens on this machine.
#[tauri::command]
pub async fn mail_remove(app: AppHandle, id: String) -> Res<()> {
    blocking(move || {
        let _file = lock(&FILE);
        let slot = slot(&id);
        let mut held = lock(&slot);
        erase_token(&app, &id, 0)?;
        *held = None;
        let mut all = load(&app)?;
        all.retain(|a| a.id != id);
        save(&app, &all)
    })
    .await
}

#[tauri::command]
pub async fn mail_folders(app: AppHandle, id: String) -> Res<Vec<Folder>> {
    blocking(move || {
        let v = graph(&app, &id, &format!("{GRAPH}/me/mailFolders?$top=100&$select=id,displayName,unreadItemCount,totalItemCount"))?;
        let folder = |f: &Value| Folder {
            id: text(f, "id"),
            name: text(f, "displayName"),
            unread: f["unreadItemCount"].as_u64().unwrap_or(0),
            total: f["totalItemCount"].as_u64().unwrap_or(0),
        };
        Ok(v["value"].as_array().map(|a| a.iter().map(folder).collect()).unwrap_or_default())
    })
    .await
}

/// A folder's messages, newest first. `folder` is an id or a well-known name ("inbox").
#[tauri::command]
pub async fn mail_list(app: AppHandle, id: String, folder: String, next: Option<String>) -> Res<Page> {
    blocking(move || {
        let url = next.unwrap_or_else(|| {
            format!("{GRAPH}/me/mailFolders/{}/messages?$top=50&$orderby=receivedDateTime%20desc&$select={FIELDS}", encode(&folder))
        });
        Ok(page(&id, &graph(&app, &id, &url)?))
    })
    .await
}

/// One message with its text. Doesn't mark it read: Mail.Read can't.
#[tauri::command]
pub async fn mail_read(app: AppHandle, id: String, message: String) -> Res<Opened> {
    blocking(move || {
        let url = format!("{GRAPH}/me/messages/{}?$select={FIELDS},body,toRecipients,ccRecipients", encode(&message));
        Ok(opened(&id, &graph(&app, &id, &url)?))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const CLIENT: &str = "11111111-2222-3333-4444-555555555555";

    #[test]
    fn pkce_challenge_is_rfc_7636s() {
        assert_eq!(challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }

    #[test]
    fn sign_in_asks_for_reading_only() {
        let u = sign_in_url(CLIENT, "common", "http://localhost:5000", "st", "ch");
        assert!(u.starts_with("https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=1111"));
        assert!(u.contains("scope=offline_access%20User.Read%20Mail.Read&"));
        assert!(u.contains("redirect_uri=http%3A%2F%2Flocalhost%3A5000&"));
        assert!(u.contains("code_challenge_method=S256"));
    }

    #[test]
    fn only_the_answer_with_our_state_counts() {
        assert_eq!(answer("GET /?code=a%2Fb&state=st HTTP/1.1", "st").unwrap().unwrap(), "a/b");
        assert!(answer("GET /?code=a&state=other HTTP/1.1", "st").is_none());
        assert!(answer("GET /favicon.ico HTTP/1.1", "st").is_none());
        let e = answer("GET /?error=access_denied&error_description=AADSTS65004%3A+User+declined&state=st HTTP/1.1", "st").unwrap().unwrap_err();
        assert_eq!(e.kind, Kind::Cancelled);
    }

    #[test]
    fn oauth_errors_say_what_to_do() {
        let e = oauth_error("access_denied", "AADSTS90094: Admin consent is required. Trace ID: abc\r\nTimestamp: x");
        assert_eq!((e.kind, e.message.as_str()), (Kind::NeedsAdmin, "AADSTS90094: Admin consent is required."));
        assert_eq!(oauth_error("invalid_grant", "AADSTS70008: expired").kind, Kind::SignedOut);
        let e = oauth_error("server_error", "");
        assert_eq!((e.kind, e.message.as_str()), (Kind::Other, "server_error"));
    }

    #[test]
    fn registrations_are_checked() {
        let given = |c: &str, t: &str| registration(Some(c.into()), Some(t.into()));
        assert_eq!(given(CLIENT, " ").unwrap(), (CLIENT.to_string(), "common".to_string()));
        assert!(given(CLIENT, "contoso.onmicrosoft.com").is_ok());
        assert!(given(CLIENT, "../evil").is_err());
        assert!(given("nope", "common").is_err());
    }

    #[test]
    fn the_admin_link_is_for_companies() {
        let link = mail_admin_link(Some(CLIENT.into()), None).unwrap();
        assert!(link.starts_with("https://login.microsoftonline.com/organizations/v2.0/adminconsent?client_id=1111"));
        assert!(mail_admin_link(Some(CLIENT.into()), Some("contoso.com".into())).unwrap().contains("/contoso.com/"));
    }

    #[test]
    fn tokens_only_go_to_graph() {
        assert!(graph_get("t", "https://graph.microsoft.com.evil.example/v1.0/me").is_err());
        assert!(graph_get("t", "https://evil.example/").is_err());
    }

    #[test]
    fn messages_keep_their_account() {
        let v = serde_json::json!({
            "value": [{
                "id": "m1", "subject": "Invoice", "receivedDateTime": "2026-12-28T08:00:00Z", "bodyPreview": "Hi",
                "isRead": false, "hasAttachments": true, "importance": "high", "webLink": "https://outlook.live.com/x",
                "from": { "emailAddress": { "name": "Sam", "address": "sam@example.com" } }
            }, { "id": "m2" }],
            "@odata.nextLink": "https://graph.microsoft.com/v1.0/next"
        });
        let p = page("acc", &v);
        let m = &p.messages[0];
        assert_eq!((m.account.as_str(), m.from.address.as_str(), m.read, m.important), ("acc", "sam@example.com", false, true));
        assert_eq!(p.messages[1].subject, "");
        assert!(p.next.is_some());
    }

    #[test]
    fn a_body_is_html_or_text() {
        let html = opened("a", &serde_json::json!({ "body": { "contentType": "html", "content": "<p>x</p>" } }));
        assert_eq!((html.html.as_deref(), html.text), (Some("<p>x</p>"), None));
        let plain = opened("a", &serde_json::json!({ "body": { "contentType": "text", "content": "x" } }));
        assert_eq!((plain.html, plain.text.as_deref()), (None, Some("x")));
    }
}
