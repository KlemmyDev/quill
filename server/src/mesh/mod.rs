//! MeshChats: family members message Quill over a MeshCore LoRa mesh.
//!
//! `radio` talks to the companion radio on USB serial, `service` decides what
//! each DM gets (linking, answers), and `shape` fits answers into one message.

pub mod radio;
pub mod service;
pub mod shape;

use std::path::PathBuf;

pub use service::LinkCodes;

use crate::state::AppState;

/// Starts the radio thread and the service that answers it.
pub fn start(s: AppState, device: PathBuf) {
    let (inbox_tx, inbox) = tokio::sync::mpsc::unbounded_channel();
    let outbox = radio::spawn(device, move |dm| {
        let _ = inbox_tx.send(dm);
    });
    tokio::spawn(service::run(s, inbox, outbox));
}
