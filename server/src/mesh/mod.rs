//! MeshChats: family members message Quill over a MeshCore LoRa mesh.
//!
//! `radio` talks to the companion radio on USB serial, `courier` sends one
//! message and waits for its ACK, `service` decides what each DM gets
//! (linking, answers, MORE), and `shape` fits answers into radio messages.

pub mod courier;
pub mod radio;
pub mod service;
pub mod settings;
pub mod shape;

use std::path::PathBuf;

pub use service::LinkCodes;

use crate::state::AppState;

/// Starts the radio thread and the service that answers it.
pub fn start(s: AppState, device: PathBuf) {
    let (inbox_tx, inbox) = tokio::sync::mpsc::unbounded_channel();
    let outbox = radio::spawn(device, move |ev| {
        let _ = inbox_tx.send(ev);
    });
    let courier = std::sync::Arc::new(courier::Courier::new(outbox));
    tokio::spawn(service::run(s, inbox, courier));
}
