//! The LightNode's own web API (JSON over HTTP): settings that live on the node, not in the project.
//!
//! Only used when someone opens a node in Mapping or changes its setting there. Nothing in the
//! output path waits for it.

use crate::model::Node;
use serde::{Deserialize, Serialize};
use std::time::Duration;

/// What the firmware accepts.
pub const SPEED_RANGE: std::ops::RangeInclusive<u16> = 1..=250;

/// How often the node re-clocks its LEDs by itself ("Update speed" on its web page). Not
/// Helioma's frame rate.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct NodeSpeed {
    pub hz: u16,
    /// The most this node can do with its strip length (universes per output).
    pub max_hz: u16,
    /// The node's DIP switches say Sync mode: it also refreshes at each ArtSync.
    pub sync_mode: bool,
}

#[derive(Deserialize)]
struct Status {
    node: StatusNode,
    out: StatusOut,
}

#[derive(Deserialize)]
struct StatusNode {
    #[serde(default)]
    safe: bool,
}

#[derive(Deserialize)]
struct StatusOut {
    mode: u8,
    hz: u16,
    #[serde(rename = "maxHz")]
    max_hz: u16,
}

#[derive(Deserialize)]
struct NodeError {
    error: String,
}

/// LightNodes always serve port 80. Only the fake node uses another Art-Net port, and it serves
/// its web API on that same port number.
fn url(node: &Node, path: &str) -> String {
    let port = if node.port == helioma_artnet::ARTNET_PORT {
        80
    } else {
        node.port
    };
    format!("http://{}{path}", std::net::SocketAddr::new(node.ip, port))
}

/// Nodes are on the local network, so never go through the PC's proxy.
fn client() -> reqwest::Result<reqwest::Client> {
    reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(4))
        .build()
}

fn unreachable(node: &Node, e: &reqwest::Error) -> String {
    if e.is_timeout() || e.is_connect() {
        format!("the node's web page at {} does not answer", node.ip)
    } else {
        format!("unexpected answer from the node at {}", node.ip)
    }
}

async fn send(node: &Node, req: reqwest::RequestBuilder) -> Result<reqwest::Response, String> {
    let r = req.send().await.map_err(|e| unreachable(node, &e))?;
    let status = r.status();
    if status.is_success() {
        return Ok(r);
    }
    if status == reqwest::StatusCode::NOT_FOUND {
        return Err("this node's firmware does not offer its settings to Helioma".into());
    }
    Err(match r.json::<NodeError>().await {
        Ok(e) => format!("the node refused: {}", e.error),
        Err(_) => format!("the node answered with error {}", status.as_u16()),
    })
}

async fn status(client: &reqwest::Client, node: &Node) -> Result<Status, String> {
    send(node, client.get(url(node, "/api/status")))
        .await?
        .json()
        .await
        .map_err(|e| unreachable(node, &e))
}

pub async fn speed(node: &Node) -> Result<NodeSpeed, String> {
    let s = status(&client().map_err(|e| e.to_string())?, node).await?;
    Ok(NodeSpeed {
        hz: s.out.hz,
        max_hz: s.out.max_hz,
        sync_mode: s.out.mode == 1,
    })
}

/// Set the node's update speed and read it back. The node applies it at once, without a restart,
/// and keeps it after a power cut. Its other settings are not sent, so they stay as they are.
pub async fn set_speed(node: &Node, hz: u16) -> Result<NodeSpeed, String> {
    if !SPEED_RANGE.contains(&hz) {
        return Err(format!(
            "update speed must be {} to {} Hz",
            SPEED_RANGE.start(),
            SPEED_RANGE.end()
        ));
    }
    let client = client().map_err(|e| e.to_string())?;
    // In Safe mode the node runs on defaults, and any save would replace its stored settings
    // (its address included) with those defaults.
    if status(&client, node).await?.node.safe {
        return Err(
            "the node is in Safe mode, where saving would erase its stored settings".into(),
        );
    }
    let body = serde_json::json!({ "updateSpeed": hz });
    send(node, client.post(url(node, "/api/config")).json(&body)).await?;
    let now = speed(node).await?;
    if now.hz != hz {
        return Err(format!("the node still reports {} Hz", now.hz));
    }
    Ok(now)
}
