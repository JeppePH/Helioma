//! Network cards and the Art-Net socket.

use serde::Serialize;
use socket2::{Domain, Protocol, Socket, Type};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};
use tokio::net::UdpSocket;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct Interface {
    pub name: String,
    pub ip: Ipv4Addr,
    pub netmask: Ipv4Addr,
    pub broadcast: Ipv4Addr,
    pub loopback: bool,
}

/// IPv4 network cards on this machine.
pub fn interfaces() -> Vec<Interface> {
    let Ok(list) = if_addrs::get_if_addrs() else {
        return vec![];
    };
    list.into_iter()
        .filter_map(|i| match i.addr {
            if_addrs::IfAddr::V4(v4) => Some(Interface {
                loopback: v4.ip.is_loopback(),
                broadcast: v4
                    .broadcast
                    .unwrap_or_else(|| directed_broadcast(v4.ip, v4.netmask)),
                name: i.name,
                ip: v4.ip,
                netmask: v4.netmask,
            }),
            _ => None,
        })
        .collect()
}

pub fn directed_broadcast(ip: Ipv4Addr, mask: Ipv4Addr) -> Ipv4Addr {
    Ipv4Addr::from(u32::from(ip) | !u32::from(mask))
}

/// Where ArtPoll is broadcast: the chosen card's directed broadcast, or the limited broadcast
/// when no card is chosen (the OS then picks the card, which may be the wrong one).
pub fn poll_broadcast(interface: Option<Ipv4Addr>) -> Ipv4Addr {
    interface
        .and_then(|ip| interfaces().into_iter().find(|i| i.ip == ip))
        .map(|i| i.broadcast)
        .unwrap_or(Ipv4Addr::BROADCAST)
}

/// Where ArtPoll is broadcast. With a card chosen: that card's directed broadcast. With "all
/// cards": the directed broadcast of every non-loopback card, plus the limited broadcast, because
/// Windows sends 255.255.255.255 out of one card only.
pub fn poll_broadcasts(interface: Option<Ipv4Addr>) -> Vec<Ipv4Addr> {
    broadcasts_for(interface, &interfaces())
}

fn broadcasts_for(interface: Option<Ipv4Addr>, cards: &[Interface]) -> Vec<Ipv4Addr> {
    if let Some(ip) = interface {
        if let Some(c) = cards.iter().find(|c| c.ip == ip) {
            return vec![c.broadcast];
        }
    }
    let mut out: Vec<Ipv4Addr> = cards
        .iter()
        .filter(|c| !c.loopback)
        .map(|c| c.broadcast)
        .collect();
    out.push(Ipv4Addr::BROADCAST);
    out.dedup();
    out
}

/// Result of binding the Art-Net socket.
pub struct Bound {
    pub socket: UdpSocket,
    pub local: SocketAddr,
    /// Set when port 6454 was taken and an ephemeral port is used instead.
    pub warning: Option<String>,
}

/// Bind on the chosen card (or all cards) at the Art-Net port, so ArtPollReplies sent to 6454 arrive.
/// Falls back to an ephemeral port if 6454 is taken; output still works then.
pub fn bind(interface: Option<Ipv4Addr>, port: u16) -> std::io::Result<Bound> {
    let ip = interface.unwrap_or(Ipv4Addr::UNSPECIFIED);
    match bind_one(ip, port) {
        Ok(socket) => {
            let local = socket.local_addr()?;
            Ok(Bound {
                socket,
                local,
                warning: None,
            })
        }
        Err(e) => {
            let socket = bind_one(ip, 0)?;
            let local = socket.local_addr()?;
            Ok(Bound {
                socket,
                local,
                warning: Some(format!(
                    "port {port} on {ip} is in use ({e}); sending from {local}, node replies may be missed"
                )),
            })
        }
    }
}

fn bind_one(ip: Ipv4Addr, port: u16) -> std::io::Result<UdpSocket> {
    let s = Socket::new(Domain::IPV4, Type::DGRAM, Some(Protocol::UDP))?;
    // Lets a fake node on 127.0.0.x share the port with the engine on one machine.
    s.set_reuse_address(true)?;
    s.set_broadcast(true)?;
    s.set_nonblocking(true)?;
    // Room for a full frame to many universes before the OS refuses a send.
    let _ = s.set_send_buffer_size(4 << 20);
    s.bind(&SocketAddrV4::new(ip, port).into())?;
    UdpSocket::from_std(s.into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broadcast_of_lightnode_network() {
        let b = directed_broadcast(Ipv4Addr::new(2, 0, 0, 1), Ipv4Addr::new(255, 0, 0, 0));
        assert_eq!(b, Ipv4Addr::new(2, 255, 255, 255));
    }

    fn card(ip: [u8; 4], mask: [u8; 4], loopback: bool) -> Interface {
        let (ip, netmask) = (Ipv4Addr::from(ip), Ipv4Addr::from(mask));
        Interface {
            name: "x".into(),
            ip,
            netmask,
            broadcast: directed_broadcast(ip, netmask),
            loopback,
        }
    }

    #[test]
    fn polls_every_card_when_none_is_chosen() {
        let cards = [
            card([127, 0, 0, 1], [255, 0, 0, 0], true),
            card([192, 168, 1, 10], [255, 255, 255, 0], false),
            card([2, 0, 0, 1], [255, 0, 0, 0], false),
        ];
        assert_eq!(
            broadcasts_for(None, &cards),
            vec![
                Ipv4Addr::new(192, 168, 1, 255),
                Ipv4Addr::new(2, 255, 255, 255),
                Ipv4Addr::BROADCAST
            ]
        );
        assert_eq!(
            broadcasts_for(Some(Ipv4Addr::new(2, 0, 0, 1)), &cards),
            vec![Ipv4Addr::new(2, 255, 255, 255)]
        );
    }

    // Windows lets SO_REUSEADDR take over a bound port, so this only holds on Unix.
    #[cfg(unix)]
    #[tokio::test]
    async fn falls_back_when_port_is_taken() {
        // Hold a port without SO_REUSEADDR so binding it again fails.
        let blocker = std::net::UdpSocket::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let taken = blocker.local_addr().unwrap().port();
        let b = bind(Some(Ipv4Addr::LOCALHOST), taken).unwrap();
        assert!(b.warning.is_some());
        assert_ne!(b.local.port(), taken);
    }
}
