//! GitHub, through a GitHub App of the family's own.
//!
//! An admin connects a GitHub account or organisation once. Quill makes a
//! private App there (GitHub's "manifest" flow, so there's nothing to copy
//! and paste) and keeps its key encrypted. For each job it asks GitHub for a
//! token that lasts an hour, limited to the one repository and the least it
//! needs. Tokens never reach a model, a tool or the coding container.

use std::{
    path::Path,
    sync::LazyLock,
    time::Duration,
};

use base64::{engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD}, Engine};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    builds::{self, Build},
    error::AppError,
    secret,
    state::AppState,
    store,
    util::now,
};

/// For testing against a stand-in: QUILL_GITHUB_API, QUILL_GITHUB_WEB and
/// QUILL_GITHUB_GIT replace GitHub's own addresses.
fn place(var: &str, normal: &str) -> String {
    std::env::var(var).ok().filter(|v| !v.is_empty()).unwrap_or_else(|| normal.into())
}
fn api() -> String {
    place("QUILL_GITHUB_API", "https://api.github.com")
}
pub fn web() -> String {
    place("QUILL_GITHUB_WEB", "https://github.com")
}
fn remote(repo: &str) -> String {
    format!("{}/{repo}.git", place("QUILL_GITHUB_GIT", "https://github.com"))
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct App {
    pub id: i64,
    pub slug: String,
    pub name: String,
    pem: String,
    /// The account or organisation it belongs to.
    pub owner: String,
    pub org: bool,
    /// Set once it's installed there.
    pub installation: Option<i64>,
}

const KEY: &str = "github_apps";

pub async fn apps(s: &AppState) -> Vec<App> {
    let sealed = store::get_setting(&s.db, KEY).await.ok().flatten();
    sealed.and_then(|v| secret::open(&v)).and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default()
}

async fn keep(s: &AppState, apps: &[App]) -> Result<(), AppError> {
    store::set_setting(&s.db, KEY, &secret::seal(&serde_json::to_string(apps).unwrap_or_default())).await?;
    Ok(())
}

pub async fn remove(s: &AppState, id: i64) -> Result<(), AppError> {
    let left: Vec<App> = apps(s).await.into_iter().filter(|a| a.id != id).collect();
    keep(s, &left).await
}

/// What GitHub is asked to make. `origin` is Quill's address in the admin's browser.
pub fn manifest(origin: &str, name: &str) -> Value {
    json!({
        "name": name,
        "url": origin,
        "description": "Lets your family's Quill save websites and send code changes for review.",
        "redirect_url": format!("{origin}/api/github/callback"),
        "setup_url": format!("{origin}/settings/github"),
        "public": false,
        // Administration is what GitHub needs to make a repository. Quill
        // only ever asks for it in the token that does that.
        "default_permissions": { "contents": "write", "pull_requests": "write", "administration": "write", "metadata": "read" },
        "default_events": [],
    })
}

/// The one-time code GitHub sent back, swapped for the App and its key.
pub async fn finish(s: &AppState, code: &str) -> Result<App, String> {
    if code.is_empty() || !code.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err("GitHub's answer didn't make sense. Try again.".into());
    }
    let v = send(req(s, Method::POST, &format!("/app-manifests/{code}/conversions"), None)).await?;
    let app = App {
        id: v["id"].as_i64().ok_or("GitHub didn't say which app it made.")?,
        slug: v["slug"].as_str().unwrap_or("").into(),
        name: v["name"].as_str().unwrap_or("Quill").into(),
        pem: v["pem"].as_str().ok_or("GitHub didn't send the app's key.")?.into(),
        owner: v["owner"]["login"].as_str().unwrap_or("").into(),
        org: v["owner"]["type"] == "Organization",
        installation: None,
    };
    jwt(&app)?;
    let mut all = apps(s).await;
    all.retain(|a| a.owner != app.owner);
    all.push(app.clone());
    keep(s, &all).await.map_err(|e| e.to_string())?;
    Ok(app)
}

fn jwt(app: &App) -> Result<String, String> {
    let bad = "The GitHub app's key can't be read. Connect GitHub again.";
    let der: String = app.pem.lines().filter(|l| !l.starts_with("-----")).map(str::trim).collect();
    let der = STANDARD.decode(der).map_err(|_| bad)?;
    let key = ring::signature::RsaKeyPair::from_der(&der).or_else(|_| ring::signature::RsaKeyPair::from_pkcs8(&der)).map_err(|_| bad)?;
    let t = now();
    let part = |v: Value| URL_SAFE_NO_PAD.encode(v.to_string());
    let body = format!("{}.{}", part(json!({ "alg": "RS256", "typ": "JWT" })), part(json!({ "iat": t - 60, "exp": t + 480, "iss": app.id.to_string() })));
    let mut sig = vec![0; key.public().modulus_len()];
    key.sign(&ring::signature::RSA_PKCS1_SHA256, &ring::rand::SystemRandom::new(), body.as_bytes(), &mut sig).map_err(|_| bad)?;
    Ok(format!("{body}.{}", URL_SAFE_NO_PAD.encode(sig)))
}

fn req(s: &AppState, method: Method, path: &str, token: Option<&str>) -> reqwest::RequestBuilder {
    let r = s
        .http
        .request(method, format!("{}{path}", api()))
        .timeout(Duration::from_secs(30))
        .header("accept", "application/vnd.github+json")
        .header("user-agent", "quill-home")
        .header("x-github-api-version", "2022-11-28");
    match token {
        Some(t) => r.bearer_auth(t),
        None => r,
    }
}

async fn send(r: reqwest::RequestBuilder) -> Result<Value, String> {
    let resp = r.send().await.map_err(|_| "Couldn't reach GitHub.".to_string())?;
    let status = resp.status();
    let v: Value = resp.json().await.unwrap_or(Value::Null);
    if status.is_success() {
        return Ok(v);
    }
    let detail = v["errors"].as_array().into_iter().flatten().filter_map(|e| e["message"].as_str()).collect::<Vec<_>>().join(" ");
    Err(format!("GitHub said: {} {detail} ({})", v["message"].as_str().unwrap_or("no"), status.as_u16()).replace("  ", " "))
}

/// Look up where each App is installed (after the admin comes back from GitHub).
pub async fn refresh(s: &AppState) -> Vec<App> {
    let mut all = apps(s).await;
    let mut changed = false;
    for a in all.iter_mut() {
        let Ok(token) = jwt(a) else { continue };
        let Ok(v) = send(req(s, Method::GET, "/app/installations", Some(&token))).await else { continue };
        let found = v.as_array().into_iter().flatten().find(|i| i["account"]["login"].as_str().is_some_and(|l| l.eq_ignore_ascii_case(&a.owner))).and_then(|i| i["id"].as_i64());
        changed |= found != a.installation;
        a.installation = found;
    }
    if changed {
        let _ = keep(s, &all).await;
    }
    all
}

/// An hour's token with only these permissions, for one repository if named.
async fn token(s: &AppState, a: &App, repo: Option<&str>, permissions: Value) -> Result<String, String> {
    let id = a.installation.ok_or_else(|| format!("{} isn't installed on {} yet. Finish that in Settings, GitHub and coding.", a.name, a.owner))?;
    let mut body = json!({ "permissions": permissions });
    if let Some(r) = repo {
        body["repositories"] = json!([r.rsplit('/').next().unwrap_or(r)]);
    }
    let v = send(req(s, Method::POST, &format!("/app/installations/{id}/access_tokens"), Some(&jwt(a)?)).json(&body)).await?;
    v["token"].as_str().map(String::from).ok_or_else(|| "GitHub didn't give a token.".into())
}

async fn app_for(s: &AppState, repo: &str) -> Result<App, String> {
    let owner = repo.split('/').next().unwrap_or("");
    apps(s).await.into_iter().find(|a| a.owner.eq_ignore_ascii_case(owner)).ok_or_else(|| format!("GitHub isn't connected for {owner}."))
}

/// Where new sites are saved: an organisation if there is one.
fn home(apps: &[App]) -> Option<&App> {
    let ready = || apps.iter().filter(|a| a.installation.is_some());
    ready().find(|a| a.org).or_else(|| ready().next())
}

#[derive(Serialize)]
pub struct Repo {
    pub name: String,
    pub private: bool,
    pub branch: String,
}

/// The repositories an admin let the Apps see.
pub async fn repos(s: &AppState) -> Result<Vec<Repo>, String> {
    let mut out = vec![];
    for a in apps(s).await.iter().filter(|a| a.installation.is_some()) {
        let t = token(s, a, None, json!({ "metadata": "read" })).await?;
        for page in 1..=5 {
            let v = send(req(s, Method::GET, &format!("/installation/repositories?per_page=100&page={page}"), Some(&t))).await?;
            let list = v["repositories"].as_array().cloned().unwrap_or_default();
            out.extend(list.iter().filter(|r| r["archived"] != json!(true)).map(|r| Repo {
                name: r["full_name"].as_str().unwrap_or("").into(),
                private: r["private"].as_bool().unwrap_or(true),
                branch: r["default_branch"].as_str().unwrap_or("main").into(),
            }));
            if list.len() < 100 {
                break;
            }
        }
    }
    out.sort_by_key(|r| r.name.to_lowercase());
    Ok(out)
}

/// A repository name from what someone called their site.
fn slug(name: &str) -> String {
    let s: String = name.to_lowercase().chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect();
    let s = s.split('-').filter(|p| !p.is_empty()).collect::<Vec<_>>().join("-");
    let s: String = s.chars().take(40).collect();
    let s = s.trim_matches('-');
    if s.is_empty() { "my-site".into() } else { s.into() }
}

async fn create_repo(s: &AppState, a: &App, name: &str) -> Result<String, String> {
    let t = token(s, a, None, json!({ "administration": "write" })).await?;
    let path = if a.org { format!("/orgs/{}/repos", a.owner) } else { "/user/repos".into() };
    let base = slug(name);
    let mut last = String::new();
    for n in 1..=9 {
        let name = if n == 1 { base.clone() } else { format!("{base}-{n}") };
        match send(req(s, Method::POST, &path, Some(&t)).json(&json!({ "name": name, "private": true, "description": "Made with Quill" }))).await {
            Ok(v) => return v["full_name"].as_str().map(String::from).ok_or_else(|| "GitHub didn't name the new repository.".into()),
            Err(e) if e.contains("already exists") => last = e,
            Err(e) => return Err(e),
        }
    }
    Err(last)
}

/// git with a token, handed over in the environment so it's never in a
/// command line, a file or the repository's settings.
async fn git(dir: &Path, token: &str, args: &[&str]) -> Result<String, String> {
    let out = tokio::process::Command::new("git")
        .arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_CONFIG_COUNT", "3")
        .env("GIT_CONFIG_KEY_0", format!("http.{}/.extraheader", place("QUILL_GITHUB_GIT", "https://github.com")))
        .env("GIT_CONFIG_VALUE_0", format!("Authorization: Basic {}", STANDARD.encode(format!("x-access-token:{token}"))))
        .env("GIT_CONFIG_KEY_1", "credential.helper")
        .env("GIT_CONFIG_VALUE_1", "")
        .env("GIT_CONFIG_KEY_2", "core.hooksPath")
        .env("GIT_CONFIG_VALUE_2", "/dev/null")
        .kill_on_drop(true)
        .output();
    let out = tokio::time::timeout(Duration::from_secs(170), out).await.map_err(|_| "GitHub took too long.")?.map_err(|e| e.to_string())?;
    if out.status.success() {
        return Ok(String::from_utf8_lossy(&out.stdout).into_owned());
    }
    let e = String::from_utf8_lossy(&out.stderr).trim().to_string();
    tracing::warn!("git {}: {e}", args.first().unwrap_or(&""));
    Err(if e.contains("workflow") {
        "GitHub refused it because it changes files under .github/workflows. Change those yourself.".into()
    } else if e.contains("rejected") || e.contains("non-fast-forward") {
        "GitHub has newer changes that Quill doesn't. Nothing was overwritten.".into()
    } else {
        "GitHub didn't accept it. Check that Quill's app can use this repository.".into()
    })
}

/// Saves happen one after another, so a site never gets two repositories.
static SAVING: LazyLock<tokio::sync::Mutex<()>> = LazyLock::new(Default::default);

/// Save a site to its own private repository, making that first if needed.
/// Does nothing when GitHub isn't connected.
pub async fn save_site(s: AppState, username: String, id: String) {
    let _one = SAVING.lock().await;
    let all = apps(&s).await;
    let Some(home) = home(&all) else { return };
    let Ok(b) = builds::any(&s.db, &id).await else { return };
    let saved = async {
        let repo = match &b.repo {
            Some(r) => r.clone(),
            None => {
                let r = create_repo(&s, home, &b.name).await?;
                sqlx::query("UPDATE builds SET repo = ? WHERE id = ?").bind(&r).bind(&b.id).execute(&s.db).await.map_err(|e| e.to_string())?;
                r
            }
        };
        let a = app_for(&s, &repo).await?;
        let t = token(&s, &a, Some(&repo), json!({ "contents": "write" })).await?;
        let dir = builds::site_dir(&s.cfg.data_dir, &username, &b.id);
        git(&dir, &t, &["push", "--quiet", &remote(&repo), "HEAD:refs/heads/main"]).await
    }
    .await;
    let q = match saved {
        Ok(_) => sqlx::query("UPDATE builds SET saved_at = ?, save_error = NULL WHERE id = ?").bind(now()).bind(&b.id),
        Err(e) => sqlx::query("UPDATE builds SET save_error = ? WHERE id = ?").bind(e).bind(&b.id),
    };
    let _ = q.execute(&s.db).await;
}

fn mirror(s: &AppState, username: &str, b: &Build) -> std::path::PathBuf {
    builds::root(&s.cfg.data_dir, username, &b.id).join("mirror.git")
}

/// Fetch an app's main branch (and work already sent) into Quill's own copy.
/// Nothing in it is ever checked out or run here.
pub async fn fetch(s: &AppState, username: &str, b: &Build) -> Result<(), String> {
    let repo = b.repo.as_deref().ok_or("This project has no repository.")?;
    let work = b.work_branch.as_deref().ok_or("This project has no branch.")?;
    let a = app_for(s, repo).await?;
    let t = token(s, &a, Some(repo), json!({ "contents": "read" })).await?;
    let dir = mirror(s, username, b);
    if !dir.join("HEAD").exists() {
        tokio::fs::create_dir_all(&dir).await.map_err(|e| e.to_string())?;
        crate::code::git(&dir, &["init", "--quiet", "--bare"]).await?;
    }
    let url = remote(repo);
    git(&dir, &t, &["fetch", "--quiet", "--no-tags", &url, &format!("+refs/heads/{0}:refs/heads/{0}", b.branch)]).await?;
    if b.pr_number.is_some() {
        // Gone after a merge, which is fine.
        let _ = git(&dir, &t, &["fetch", "--quiet", "--no-tags", &url, &format!("+refs/heads/{work}:refs/heads/{work}")]).await;
    }
    Ok(())
}

/// The code as a git bundle, for the coding container.
pub async fn bundle(s: &AppState, username: &str, b: &Build) -> Result<Vec<u8>, String> {
    let dir = mirror(s, username, b);
    if !dir.join("HEAD").exists() {
        fetch(s, username, b).await?;
    }
    let f = std::env::temp_dir().join(format!("quill-{}.bundle", crate::util::new_id()));
    let made = crate::code::git(&dir, &["bundle", "create", &f.to_string_lossy(), "--branches"]).await;
    let bytes = tokio::fs::read(&f).await;
    let _ = tokio::fs::remove_file(&f).await;
    made?;
    bytes.map_err(|e| e.to_string())
}

/// Push finished work to its own branch and open a pull request (or add to
/// the one that's open). Gives the pull request's number.
pub async fn send_for_review(s: &AppState, username: &str, b: &Build, title: &str, body: &str, bundle: &[u8]) -> Result<i64, String> {
    let repo = b.repo.as_deref().ok_or("This project has no repository.")?;
    let work = b.work_branch.as_deref().filter(|w| w.starts_with("quill/") && *w != b.branch).ok_or("This project has no branch of its own.")?;
    let a = app_for(s, repo).await?;
    let dir = mirror(s, username, b);
    let f = std::env::temp_dir().join(format!("quill-{}.bundle", crate::util::new_id()));
    tokio::fs::write(&f, bundle).await.map_err(|e| e.to_string())?;
    // Only this one branch is taken from it, and every object is checked.
    let took = crate::code::git(&dir, &["-c", "fetch.fsckObjects=true", "fetch", "--quiet", "--no-tags", &f.to_string_lossy(), &format!("+refs/heads/{work}:refs/heads/{work}")]).await;
    let _ = tokio::fs::remove_file(&f).await;
    took.map_err(|e| {
        tracing::warn!("reading finished work: {e}");
        "Quill couldn't read the finished work.".to_string()
    })?;
    let t = token(s, &a, Some(repo), json!({ "contents": "write", "pull_requests": "write" })).await?;
    git(&dir, &t, &["push", "--quiet", &remote(repo), &format!("refs/heads/{work}:refs/heads/{work}")]).await?;
    if let Some(n) = b.pr_number {
        return Ok(n);
    }
    let v = send(req(s, Method::POST, &format!("/repos/{repo}/pulls"), Some(&t)).json(&json!({ "title": title, "body": body, "head": work, "base": b.branch }))).await?;
    v["number"].as_i64().ok_or_else(|| "GitHub didn't give the pull request a number.".into())
}

/// open | merged | closed
pub async fn review_state(s: &AppState, b: &Build) -> Result<&'static str, String> {
    let (Some(repo), Some(n)) = (b.repo.as_deref(), b.pr_number) else { return Err("There's no pull request.".into()) };
    let a = app_for(s, repo).await?;
    let t = token(s, &a, Some(repo), json!({ "pull_requests": "read" })).await?;
    let v = send(req(s, Method::GET, &format!("/repos/{repo}/pulls/{n}"), Some(&t))).await?;
    Ok(if v["merged"] == json!(true) { "merged" } else if v["state"] == "closed" { "closed" } else { "open" })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repository_names() {
        assert_eq!(slug("Mum's Cake Shop!"), "mum-s-cake-shop");
        assert_eq!(slug("  ../../etc  "), "etc");
        assert_eq!(slug("🦄"), "my-site");
        assert!(slug(&"long name ".repeat(20)).len() <= 40);
    }

    #[test]
    fn sites_go_to_an_organisation_first() {
        let app = |owner: &str, org, installation| App { id: 1, slug: "q".into(), name: "Q".into(), pem: String::new(), owner: owner.into(), org, installation };
        let all = [app("me", false, Some(1)), app("notyet", true, None), app("family", true, Some(2))];
        assert_eq!(home(&all).unwrap().owner, "family");
        assert_eq!(home(&all[..2]).unwrap().owner, "me");
        assert!(home(&all[1..2]).is_none());
    }

    #[test]
    fn the_app_never_asks_for_more_than_it_needs() {
        let m = manifest("https://quill.home", "Quill");
        let p = m["default_permissions"].as_object().unwrap();
        assert_eq!(p.len(), 4);
        assert!(!p.contains_key("workflows"));
        assert_eq!(m["public"], false);
    }
}
