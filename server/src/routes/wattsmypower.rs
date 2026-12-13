//! Finding WattsMyPower (the home energy dashboard) on the home network, so
//! adding it as a connector needs no address typed in. WattsMyPower's open
//! `/healthz` says `"app": "WattsMyPower"` and where its MCP server is; Quill
//! asks that of this machine, the usual names, and every address on its own
//! local network, on WattsMyPower's usual ports. Nothing secret is sent: the
//! key is pasted in afterwards.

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

/// WattsMyPower's own port, and 80 for one behind a reverse proxy.
const PORTS: [u16; 2] = [8080, 80];
const NAMES: [&str; 3] = ["127.0.0.1", "wattsmypower.local", "wattsmypower"];
const EACH: Duration = Duration::from_millis(1500);
const AT_ONCE: usize = 128;

pub async fn find(State(s): State<AppState>, ReadyUser(who): ReadyUser) -> AppResult<Json<Value>> {
    if who.user.role == Role::Kid {
        return Err(AppError::forbidden("Ask a parent to add connectors."));
    }
    let lan = own_address();
    let mut hosts: Vec<String> = NAMES.iter().map(|n| n.to_string()).collect();
    if let Some(ip) = lan {
        hosts.extend(neighbours(ip).map(|n| n.to_string()));
    }
    let bases: Vec<String> = hosts
        .iter()
        .flat_map(|h| PORTS.iter().map(move |p| if *p == 80 { format!("http://{h}") } else { format!("http://{h}:{p}") }))
        .collect();
    let http = s.http.clone();
    let found: Vec<Value> = stream::iter(bases)
        .map(|base| {
            let http = http.clone();
            async move {
                let r = http.get(format!("{base}/healthz")).timeout(EACH).send().await.ok()?;
                if !r.status().is_success() {
                    return None;
                }
                let health: Value = r.json().await.ok()?;
                recognise(&base, &health)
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

/// What a `/healthz` answer says about the app behind `base`, if it's WattsMyPower.
pub fn recognise(base: &str, health: &Value) -> Option<Value> {
    let named = health["app"].as_str() == Some("WattsMyPower");
    // Versions before the MCP server answered `/healthz` without the app's name.
    let older = health["ok"].as_bool() == Some(true) && health.get("inverter_fresh").is_some() && health["version"].is_string();
    if !named && !older {
        return None;
    }
    let mcp = health["mcp"].as_str().filter(|p| p.starts_with('/'));
    Some(json!({
        "url": base,
        "version": health["version"],
        "mcp": mcp.map(|p| format!("{base}{p}")),
        "ready": mcp.is_some(),
        "keys": format!("{base}/settings/developers?name=Quill"),
    }))
}

/// One WattsMyPower often answers under several addresses (a name, its IP,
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
/// WattsMyPower may well run on the same box as Quill.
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
