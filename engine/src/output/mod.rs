pub mod artnet;

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use tokio::net::UdpSocket;

/// Sends universes to nodes by unicast, then one ArtSync per node.
pub struct ArtNetSender {
    socket: UdpSocket,
    sequence: u8,
}

impl ArtNetSender {
    pub async fn bind() -> anyhow::Result<Self> {
        let socket = UdpSocket::bind("0.0.0.0:0").await?;
        socket.set_broadcast(true)?;
        Ok(Self { socket, sequence: 0 })
    }

    /// `frames`: node IP -> list of (universe, 512-byte DMX data).
    pub async fn send_frame(
        &mut self,
        frames: &HashMap<IpAddr, Vec<(u16, Vec<u8>)>>,
    ) -> anyhow::Result<()> {
        self.sequence = self.sequence.wrapping_add(1).max(1);
        for (ip, universes) in frames {
            let addr = SocketAddr::new(*ip, artnet::ARTNET_PORT);
            for (u, data) in universes {
                self.socket
                    .send_to(&artnet::art_dmx(*u, self.sequence, data), addr)
                    .await?;
            }
            self.socket.send_to(&artnet::art_sync(), addr).await?;
        }
        Ok(())
    }
}
