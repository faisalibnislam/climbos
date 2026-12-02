//! Finding teammates' Macs on the local network (mDNS / DNS-SD) with the
//! mdns-sd crate, for the engine's LAN sync (src/engine/sync/lan.ts and
//! mdns.ts). It replaces the engine's bonjour-service
//! (docs/mac-architecture-plan.md stage 1).
//!
//! Commands from the engine (lib.rs routes them):
//! - `mdns.announce {type, name, port, txt}` announces `_<type>._tcp.local.`,
//!   replacing this app's earlier announcement; returns `{fullname}`.
//! - `mdns.stop_announce` withdraws it (goodbye packets).
//! - `mdns.browse {type}` streams `shell.event` messages to the engine:
//!   `{topic:"mdns", kind:"found", type, fullname, name, host, addresses, port, txt}`
//!   and `{topic:"mdns", kind:"lost", type, fullname}`.
//! - `mdns.stop_browse {type}`.
//!
//! The service type and TXT records are the ones bonjour-service used
//! (`_climbos._tcp`, `device`, `team`), so old and new builds find each other.
//! mdns-sd is plain Rust over UDP sockets on every platform (it shares port
//! 5353 with mDNSResponder on macOS and with the Windows mDNS service), so
//! Windows needs nothing extra beyond the firewall prompt.

use std::collections::hash_map::RandomState;
use std::collections::{HashMap, HashSet};
use std::hash::{BuildHasher, Hasher};
use std::sync::Mutex;

use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
use serde_json::{json, Value};
use tauri::AppHandle;

#[derive(Default)]
struct State {
    daemon: Option<ServiceDaemon>,
    /// This app's host name on the network, `climbos-<random>.local.`, fixed per daemon.
    host: String,
    announced: Option<String>,
    browsing: HashSet<String>,
}

static STATE: Mutex<Option<State>> = Mutex::new(None);

fn with_state<T>(f: impl FnOnce(&mut State) -> Result<T, String>) -> Result<T, String> {
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    f(guard.get_or_insert_with(State::default))
}

fn random_hex() -> String {
    format!("{:08x}", RandomState::new().build_hasher().finish() as u32)
}

impl State {
    fn daemon(&mut self) -> Result<&ServiceDaemon, String> {
        if self.daemon.is_none() {
            let d = ServiceDaemon::new().map_err(|e| format!("Couldn't start local network discovery: {e}"))?;
            self.host = format!("climbos-{}.local.", random_hex());
            self.daemon = Some(d);
        }
        Ok(self.daemon.as_ref().expect("just set"))
    }
}

/// `climbos` → `_climbos._tcp.local.`; only short lowercase names (RFC 6335 service names).
fn ty_domain(params: &Value) -> Result<(String, String), String> {
    let ty = params.get("type").and_then(Value::as_str).unwrap_or_default();
    let valid = !ty.is_empty() && ty.len() <= 15 && ty.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if !valid {
        return Err(format!("Not a service type: {ty:?}"));
    }
    Ok((ty.to_string(), format!("_{ty}._tcp.local.")))
}

pub fn announce(params: &Value) -> Result<Value, String> {
    let (_, ty) = ty_domain(params)?;
    let name = params.get("name").and_then(Value::as_str).unwrap_or_default();
    if name.is_empty() || name.len() > 63 {
        return Err("The service name must be 1 to 63 bytes.".into());
    }
    let port = params
        .get("port")
        .and_then(Value::as_u64)
        .and_then(|p| u16::try_from(p).ok())
        .filter(|p| *p != 0)
        .ok_or("No port to announce.")?;
    let txt: HashMap<String, String> = params
        .get("txt")
        .and_then(Value::as_object)
        .map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))).collect())
        .unwrap_or_default();

    with_state(|s| {
        let previous = s.announced.take();
        let host = {
            s.daemon()?;
            s.host.clone()
        };
        let daemon = s.daemon()?;
        if let Some(old) = previous {
            let _ = daemon.unregister(&old);
        }
        // No fixed addresses: mdns-sd announces the current ones on every interface and follows changes.
        let info = ServiceInfo::new(&ty, name, &host, (), port, txt)
            .map_err(|e| format!("Couldn't describe this Mac for the network: {e}"))?
            .enable_addr_auto();
        let fullname = info.get_fullname().to_string();
        daemon.register(info).map_err(|e| format!("Couldn't announce this Mac on the network: {e}"))?;
        s.announced = Some(fullname.clone());
        Ok(json!({ "fullname": fullname }))
    })
}

pub fn stop_announce() -> Result<Value, String> {
    with_state(|s| {
        if let (Some(name), Some(d)) = (s.announced.take(), s.daemon.as_ref()) {
            let _ = d.unregister(&name);
        }
        Ok(Value::Null)
    })
}

/// Starts browsing; events go to the engine through `emit` until `stop_browse` or `reset`.
pub fn browse(app: &AppHandle, params: &Value, emit: fn(&AppHandle, Value)) -> Result<Value, String> {
    let app = app.clone();
    browse_with(params, std::sync::Arc::new(move |v| emit(&app, v)))
}

/// Starts browsing with events to a Rust function (the Rust LAN sync, src/sync/lan.rs).
pub fn browse_with(params: &Value, emit: std::sync::Arc<dyn Fn(Value) + Send + Sync>) -> Result<Value, String> {
    let (ty, domain) = ty_domain(params)?;
    let receiver = with_state(|s| {
        if s.browsing.contains(&domain) {
            return Ok(None);
        }
        let rx = s.daemon()?.browse(&domain).map_err(|e| format!("Couldn't look for other Macs: {e}"))?;
        s.browsing.insert(domain.clone());
        Ok(Some(rx))
    })?;
    let Some(receiver) = receiver else { return Ok(Value::Null) };
    std::thread::Builder::new()
        .name(format!("mdns-browse-{ty}"))
        .spawn(move || {
            // Ends when browsing stops (SearchStopped) or the daemon shuts down (the channel closes).
            while let Ok(event) = receiver.recv() {
                match event {
                    ServiceEvent::ServiceResolved(info) => {
                        let mut addresses: Vec<String> = info.get_addresses().iter().map(|a| a.to_string()).collect();
                        // IPv4 first: that's what the engine connects to.
                        addresses.sort_by_key(|a| a.contains(':'));
                        let txt: serde_json::Map<String, Value> = info
                            .get_properties()
                            .iter()
                            .map(|p| (p.key().to_string(), Value::String(p.val_str().to_string())))
                            .collect();
                        let fullname = info.get_fullname().to_string();
                        emit(
                            json!({
                                "topic": "mdns",
                                "kind": "found",
                                "type": ty,
                                "name": mdns_sd::instance_name_unescaped(&fullname),
                                "fullname": fullname,
                                "host": info.get_hostname(),
                                "addresses": addresses,
                                "port": info.get_port(),
                                "txt": txt,
                            }),
                        );
                    }
                    ServiceEvent::ServiceRemoved(_, fullname) => {
                        emit(json!({ "topic": "mdns", "kind": "lost", "type": ty, "fullname": fullname }));
                    }
                    ServiceEvent::SearchStopped(_) => break,
                    _ => {}
                }
            }
        })
        .map_err(|e| format!("Couldn't look for other Macs: {e}"))?;
    Ok(Value::Null)
}

pub fn stop_browse(params: &Value) -> Result<Value, String> {
    let (_, domain) = ty_domain(params)?;
    with_state(|s| {
        if s.browsing.remove(&domain) {
            if let Some(d) = s.daemon.as_ref() {
                let _ = d.stop_browse(&domain);
            }
        }
        Ok(Value::Null)
    })
}

/// The engine stopped: withdraw its announcement and stop browsing (a restarted engine starts over).
pub fn reset() {
    let mut guard = STATE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(mut s) = guard.take() {
        if let Some(d) = s.daemon.take() {
            if let Some(name) = s.announced.take() {
                // Wait briefly so the goodbye packets go out before the daemon stops.
                if let Ok(rx) = d.unregister(&name) {
                    let _ = rx.recv_timeout(std::time::Duration::from_millis(500));
                }
            }
            let _ = d.shutdown();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn service_types() {
        assert_eq!(ty_domain(&json!({ "type": "climbos" })).unwrap().1, "_climbos._tcp.local.");
        for bad in [json!({}), json!({ "type": "" }), json!({ "type": "Climbos" }), json!({ "type": "_climbos._tcp" }), json!({ "type": "a-very-long-service-name" })] {
            assert!(ty_domain(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn announce_checks_its_input() {
        assert!(announce(&json!({ "type": "climbos", "name": "", "port": 1 })).is_err());
        assert!(announce(&json!({ "type": "climbos", "name": "x", "port": 0 })).is_err());
        assert!(announce(&json!({ "type": "climbos", "name": "x", "port": 70000 })).is_err());
    }
}
