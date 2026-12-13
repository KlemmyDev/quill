//! Finding the family's own apps on the home network, so adding one as a
//! connector needs no address typed in. WattsMyPower (the home energy
//! dashboard) and Outpost (the offline library) both answer an open health
//! check that names the app and says where its MCP server is. Quill asks that
//! of this machine, the usual names, and every address on its own local
//! network, on the app's usual ports. Nothing secret is sent: the key is pasted
//! in afterwards.

use std::{
    net::{IpAddr, Ipv4Addr, UdpSocket},
    time::Duration,
};

use axum::{extract::State, Json};
use futures_util::{stream, StreamExt};
use serde_json::{json, Value};

use crate::{
    auth::ReadyUser,
    error::{AppError, AppResult},
    state::AppState,
    store::Role,
};

const EACH: Duration = Duration::from_millis(1500);
const AT_ONCE: usize = 128;

/// An app Quill can look for.
struct App {
    /// Its own port first, then 80 for one behind a reverse proxy.
    ports: &'static [u16],
    names: &'static [&'static str],
    /// The open health check, on the app's root.
    health: &'static str,
    recognise: fn(&str, &Value) -> Option<Value>,
}

const WATTSMYPOWER: App = App {
    ports: &[8080, 80],
    names: &["127.0.0.1", "wattsmypower.local", "wattsmypower"],
    health: "/healthz",
    recognise,
};

const OUTPOST: App = App {
    ports: &[3000, 80],
    names: &["127.0.0.1", "outpost.local", "outpost"],
    health: "/api/healthz",
    recognise: recognise_outpost,
};

pub async fn wattsmypower(s: State<AppState>, who: ReadyUser) -> AppResult<Json<Value>> {
    find(s, who, &WATTSMYPOWER).await
}

pub async fn outpost(s: State<AppState>, who: ReadyUser) -> AppResult<Json<Value>> {
    find(s, who, &OUTPOST).await
}

async fn find(State(s): State<AppState>, ReadyUser(who): ReadyUser, app: &App) -> AppResult<Json<Value>> {
    if who.user.role == Role::Kid {
        return Err(AppError::forbidden("Ask a parent to add connectors."));
    }
    let lan = own_address();
    let mut hosts: Vec<String> = app.names.iter().map(|n| n.to_string()).collect();
    if let Some(ip) = lan {
        hosts.extend(neighbours(ip).map(|n| n.to_string()));
    }
    let bases: Vec<String> = hosts
        .iter()
        .flat_map(|h| app.ports.iter().map(move |p| if *p == 80 { format!("http://{h}") } else { format!("http://{h}:{p}") }))
        .collect();
    let http = s.http.clone();
    let (health, recognise) = (app.health, app.recognise);
    let found: Vec<Value> = stream::iter(bases)
        .map(|base| {
            let http = http.clone();
            async move {
                let r = http.get(format!("{base}{health}")).timeout(EACH).send().await.ok()?;
                if !r.status().is_success() {
                    return None;
                }
                let body: Value = r.json().await.ok()?;
                recognise(&base, &body)
            }
        })
        .buffer_unordered(AT_ONCE)
        .filter_map(|v| async move { v })
        .collect()
        .await;
    let found = tidy(found);
    Ok(Json(json!({
        "found": found,
        "looked": lan.map(|ip| format!("{}.0/24", trim_last(ip))),
    })))
}

/// An MCP path on the same server, as a full address.
fn mcp_at(base: &str, health: &Value) -> Option<String> {
    health["mcp"].as_str().filter(|p| p.starts_with('/')).map(|p| format!("{base}{p}"))
}

/// What a `/healthz` answer says about the app behind `base`, if it's WattsMyPower.
pub fn recognise(base: &str, health: &Value) -> Option<Value> {
    let named = health["app"].as_str() == Some("WattsMyPower");
    // Versions before the MCP server answered `/healthz` without the app's name.
    let older = health["ok"].as_bool() == Some(true) && health.get("inverter_fresh").is_some() && health["version"].is_string();
    if !named && !older {
        return None;
    }
    let mcp = mcp_at(base, health);
    Some(json!({
        "url": base,
        "version": health["version"],
        "ready": mcp.is_some(),
        "mcp": mcp,
        "keys": format!("{base}/settings/developers?name=Quill"),
    }))
}

/// What `/api/healthz` says about the app behind `base`, if it's Outpost.
pub fn recognise_outpost(base: &str, health: &Value) -> Option<Value> {
    let named = health["app"].as_str() == Some("Outpost");
    // Versions before its MCP server answered without the app's name, but with these.
    let older = health["ok"].as_bool() == Some(true) && health.get("release").is_some() && health["commit"].is_string() && health["uptime"].is_number();
    if !named && !older {
        return None;
    }
    let mcp = mcp_at(base, health);
    Some(json!({
        "url": base,
        "version": health["version"],
        "ready": mcp.is_some(),
        "mcp": mcp,
        "keys": format!("{base}/settings#connections"),
    }))
}

/// One app often answers under several addresses (a name, its IP,
/// 127.0.0.1 when it shares Quill's machine). Names first, then IPs, and
/// loopback only if nothing else answered; an IP is dropped when a name with
/// the same version already stands for it.
pub fn tidy(mut found: Vec<Value>) -> Vec<Value> {
    let rank = |f: &Value| {
        let host = f["url"].as_str().unwrap_or("").trim_start_matches("http://").split(':').next().unwrap_or("").to_string();
        if host == "127.0.0.1" {
            2
        } else if host.parse::<Ipv4Addr>().is_ok() {
            1
        } else {
            0
        }
    };
    found.sort_by(|a, b| rank(a).cmp(&rank(b)).then_with(|| a["url"].as_str().cmp(&b["url"].as_str())));
    let mut kept: Vec<Value> = Vec::new();
    for f in found {
        let r = rank(&f);
        let same = kept.iter().any(|k| r > 0 && rank(k) == 0 && k["version"] == f["version"]);
        if same || (r == 2 && !kept.is_empty()) {
            continue;
        }
        kept.push(f);
    }
    kept
}

/// This machine's address on the home network: the one it would use to go
/// out (a UDP "connect" sends nothing). Only private IPv4 networks count.
fn own_address() -> Option<Ipv4Addr> {
    let sock = UdpSocket::bind("0.0.0.0:0").ok()?;
    sock.connect("1.1.1.1:80").ok()?;
    match sock.local_addr().ok()?.ip() {
        IpAddr::V4(ip) if ip.is_private() => Some(ip),
        _ => None,
    }
}

/// Every address on a /24 home network, this machine's own included, since
/// the app may well run on the same box as Quill.
fn neighbours(me: Ipv4Addr) -> impl Iterator<Item = Ipv4Addr> {
    let [a, b, c, _] = me.octets();
    (1..=254u8).map(move |d| Ipv4Addr::new(a, b, c, d))
}

fn trim_last(ip: Ipv4Addr) -> String {
    let [a, b, c, _] = ip.octets();
    format!("{a}.{b}.{c}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn knows_wattsmypower_when_it_sees_it() {
        let h = json!({"ok": true, "app": "WattsMyPower", "inverter_fresh": true, "error": null, "version": "2026.12.6", "mcp": "/api/v1/mcp"});
        let f = recognise("http://192.168.1.20:8080", &h).unwrap();
        assert_eq!(f["mcp"], "http://192.168.1.20:8080/api/v1/mcp");
        assert_eq!(f["ready"], true);
        assert_eq!(f["keys"], "http://192.168.1.20:8080/settings/developers?name=Quill");
    }

    #[test]
    fn an_older_wattsmypower_needs_updating_first() {
        let h = json!({"ok": true, "inverter_fresh": false, "error": null, "version": "2026.11.2"});
        let f = recognise("http://nas:8080", &h).unwrap();
        assert_eq!(f["ready"], false);
        assert!(f["mcp"].is_null());
    }

    #[test]
    fn other_apps_are_left_alone() {
        assert!(recognise("http://x", &json!({"status": "ok"})).is_none());
        assert!(recognise("http://x", &json!({"ok": true, "app": "Something"})).is_none());
        // An MCP path that isn't a path on the same server is ignored.
        let f = recognise("http://x", &json!({"app": "WattsMyPower", "version": "1", "mcp": "http://evil/mcp"})).unwrap();
        assert_eq!(f["ready"], false);
    }

    #[test]
    fn knows_outpost_when_it_sees_it() {
        let h = json!({"ok": true, "app": "Outpost", "mcp": "/api/mcp", "version": "2026.12.13", "release": "alpha", "commit": "abc", "uptime": 5});
        let f = recognise_outpost("http://192.168.1.50:3000", &h).unwrap();
        assert_eq!(f["mcp"], "http://192.168.1.50:3000/api/mcp");
        assert_eq!(f["ready"], true);
        assert_eq!(f["keys"], "http://192.168.1.50:3000/settings#connections");
        // An Outpost from before it had an MCP server.
        let old = json!({"ok": true, "version": "2026.11.27", "release": "alpha", "commit": "abc", "uptime": 5});
        assert_eq!(recognise_outpost("http://outpost.local:3000", &old).unwrap()["ready"], false);
        // WattsMyPower isn't Outpost, and the other way round.
        assert!(recognise_outpost("http://x", &json!({"ok": true, "app": "WattsMyPower", "version": "1"})).is_none());
        assert!(recognise("http://x", &h).is_none());
    }

    #[test]
    fn one_box_under_several_addresses_is_listed_once() {
        let at = |u: &str, v: &str| json!({"url": u, "version": v});
        let out = tidy(vec![at("http://127.0.0.1:8080", "1"), at("http://192.168.1.20:8080", "1"), at("http://wattsmypower.local:8080", "1")]);
        assert_eq!(out, vec![at("http://wattsmypower.local:8080", "1")]);
        // Two different installs both stay.
        let out = tidy(vec![at("http://192.168.1.20:8080", "1"), at("http://192.168.1.30:8080", "2")]);
        assert_eq!(out.len(), 2);
        // Only on this machine: loopback is kept.
        assert_eq!(tidy(vec![at("http://127.0.0.1:8080", "1")]).len(), 1);
    }

    #[test]
    fn scans_its_whole_network() {
        let all: Vec<_> = neighbours(Ipv4Addr::new(192, 168, 1, 7)).collect();
        assert_eq!(all.len(), 254);
        assert!(all.contains(&Ipv4Addr::new(192, 168, 1, 7)), "its own address too");
        assert_eq!(all[0], Ipv4Addr::new(192, 168, 1, 1));
    }
}
