//! Art-Net 4 packets used by Helioma: ArtDmx, ArtSync, ArtPoll and ArtPollReply.
//! Matches what the SkyLight LightNode ETH expects (UDP 6454, 15-bit port-address).
//!
//! Encoders write into a caller-owned buffer so the frame loop can reuse one allocation.

use std::net::Ipv4Addr;

pub const ARTNET_PORT: u16 = 6454;
pub const ID: &[u8; 8] = b"Art-Net\0";
pub const PROTOCOL_VERSION: u16 = 14;

pub const OP_POLL: u16 = 0x2000;
pub const OP_POLL_REPLY: u16 = 0x2100;
pub const OP_DMX: u16 = 0x5000;
pub const OP_SYNC: u16 = 0x5200;
pub const OP_ADDRESS: u16 = 0x6000;

/// ArtAddress commands Helioma uses.
pub const AC_NONE: u8 = 0x00;
pub const AC_LED_NORMAL: u8 = 0x02;
pub const AC_LED_LOCATE: u8 = 0x04;
/// "No change" for NetSwitch, SubSwitch, SwIn and SwOut.
const NO_CHANGE: u8 = 0x7f;

/// Size of a full Art-Net 4 ArtPollReply.
pub const POLL_REPLY_LEN: usize = 239;
/// Older nodes stop after the MAC address; accept anything at least this long.
const POLL_REPLY_MIN_LEN: usize = 207;

fn header(op: u16, buf: &mut Vec<u8>) {
    buf.extend_from_slice(ID);
    buf.extend_from_slice(&op.to_le_bytes()); // OpCode is little-endian
    buf.extend_from_slice(&PROTOCOL_VERSION.to_be_bytes());
}

/// OpCode of a packet, if it starts with the Art-Net ID.
pub fn opcode(packet: &[u8]) -> Option<u16> {
    if packet.len() < 10 || &packet[..8] != ID {
        return None;
    }
    Some(u16::from_le_bytes([packet[8], packet[9]]))
}

/// Write an ArtDmx packet into `buf` (cleared first). `universe` is the 15-bit port-address
/// (net:subnet:universe). `data` is padded to an even length of at least 2 bytes, max 512.
pub fn write_art_dmx(buf: &mut Vec<u8>, universe: u16, sequence: u8, data: &[u8]) {
    let mut len = data.len().min(512);
    if len < 2 {
        len = 2;
    }
    if len % 2 == 1 {
        len += 1;
    }
    buf.clear();
    header(OP_DMX, buf);
    buf.push(sequence);
    buf.push(0); // physical
    buf.push((universe & 0xff) as u8); // SubUni
    buf.push(((universe >> 8) & 0x7f) as u8); // Net
    buf.extend_from_slice(&(len as u16).to_be_bytes());
    let copy = data.len().min(len);
    buf.extend_from_slice(&data[..copy]);
    buf.resize(18 + len, 0);
}

pub fn art_dmx(universe: u16, sequence: u8, data: &[u8]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(18 + 512);
    write_art_dmx(&mut buf, universe, sequence, data);
    buf
}

/// A parsed ArtDmx packet (borrowing the payload).
#[derive(Debug, PartialEq, Eq)]
pub struct Dmx<'a> {
    pub sequence: u8,
    pub universe: u16,
    pub data: &'a [u8],
}

pub fn parse_art_dmx(packet: &[u8]) -> Option<Dmx<'_>> {
    if opcode(packet)? != OP_DMX || packet.len() < 18 {
        return None;
    }
    let universe = u16::from(packet[14]) | (u16::from(packet[15] & 0x7f) << 8);
    let len = u16::from_be_bytes([packet[16], packet[17]]) as usize;
    let data = packet.get(18..18 + len)?;
    Some(Dmx {
        sequence: packet[12],
        universe,
        data,
    })
}

pub fn art_sync() -> Vec<u8> {
    let mut buf = Vec::with_capacity(14);
    header(OP_SYNC, &mut buf);
    buf.extend_from_slice(&[0, 0]); // Aux1, Aux2
    buf
}

pub fn art_poll() -> Vec<u8> {
    let mut buf = Vec::with_capacity(14);
    header(OP_POLL, &mut buf);
    buf.push(0b0000_0010); // Flags: send ArtPollReply on change
    buf.push(0); // DiagPriority
    buf
}

/// Build an ArtAddress packet. Empty names and `AC_NONE` change nothing; universes are never changed.
pub fn art_address(short_name: &str, long_name: &str, command: u8) -> Vec<u8> {
    let mut buf = Vec::with_capacity(107);
    header(OP_ADDRESS, &mut buf);
    buf.push(NO_CHANGE); // NetSwitch
    buf.push(1); // BindIndex: the root device
    buf.resize(107, 0);
    let short = short_name.as_bytes();
    let n = short.len().min(17);
    buf[14..14 + n].copy_from_slice(&short[..n]);
    let long = long_name.as_bytes();
    let n = long.len().min(63);
    buf[32..32 + n].copy_from_slice(&long[..n]);
    buf[96..100].fill(NO_CHANGE); // SwIn
    buf[100..104].fill(NO_CHANGE); // SwOut
    buf[104] = NO_CHANGE; // SubSwitch
    buf[105] = 0xff; // AcnPriority: no change
    buf[106] = command;
    buf
}

/// Parsed ArtAddress (only the parts the fake node acts on).
#[derive(Debug, PartialEq, Eq)]
pub struct Address {
    pub short_name: String,
    pub long_name: String,
    pub command: u8,
}

pub fn parse_art_address(packet: &[u8]) -> Option<Address> {
    if opcode(packet)? != OP_ADDRESS || packet.len() < 107 {
        return None;
    }
    Some(Address {
        short_name: read_str(&packet[14..32]),
        long_name: read_str(&packet[32..96]),
        command: packet[106],
    })
}

/// The fields of an ArtPollReply that Helioma uses.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PollReply {
    pub ip: Ipv4Addr,
    pub firmware: u16,
    pub short_name: String,
    pub long_name: String,
    /// The node's status text, e.g. "#0001 [0042] OK".
    pub node_report: String,
    pub mac: [u8; 6],
    /// 1-based index when a node sends one reply per group of ports (LightNode: one per universe).
    pub bind_index: u8,
    /// The node's status LEDs are flashing (Status1 bits 7-6 = 01, set by `AC_LED_LOCATE`).
    pub locating: bool,
    /// Port-addresses of the output ports listed in this reply.
    pub output_universes: Vec<u16>,
}

fn read_str(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).trim().to_string()
}

pub fn parse_poll_reply(packet: &[u8]) -> Option<PollReply> {
    if opcode(packet)? != OP_POLL_REPLY || packet.len() < POLL_REPLY_MIN_LEN {
        return None;
    }
    let p = packet;
    let net = u16::from(p[18] & 0x7f);
    let sub = u16::from(p[19] & 0x0f);
    let num_ports = (u16::from_be_bytes([p[172], p[173]]) as usize).min(4);
    let output_universes = (0..num_ports)
        .filter(|&i| p[174 + i] & 0x80 != 0) // PortTypes bit 7: can output from Art-Net
        .map(|i| (net << 8) | (sub << 4) | u16::from(p[190 + i] & 0x0f))
        .collect();
    let mut mac = [0; 6];
    mac.copy_from_slice(&p[201..207]);
    Some(PollReply {
        ip: Ipv4Addr::new(p[10], p[11], p[12], p[13]),
        firmware: u16::from_be_bytes([p[16], p[17]]),
        short_name: read_str(&p[26..44]),
        long_name: read_str(&p[44..108]),
        node_report: read_str(&p[108..172]),
        mac,
        bind_index: p.get(211).copied().unwrap_or(1).max(1),
        locating: p[23] >> 6 == 0b01,
        output_universes,
    })
}

/// Build an ArtPollReply for one output port with the given port-address.
/// Used by the fake node; real nodes build their own.
pub fn poll_reply(
    ip: Ipv4Addr,
    short_name: &str,
    long_name: &str,
    universe: u16,
    bind_index: u8,
    locating: bool,
) -> Vec<u8> {
    let mut buf = Vec::with_capacity(POLL_REPLY_LEN);
    buf.extend_from_slice(ID);
    buf.extend_from_slice(&OP_POLL_REPLY.to_le_bytes());
    buf.resize(POLL_REPLY_LEN, 0);
    buf[10..14].copy_from_slice(&ip.octets());
    buf[14..16].copy_from_slice(&ARTNET_PORT.to_le_bytes());
    buf[16..18].copy_from_slice(&1u16.to_be_bytes()); // firmware version
    buf[18] = ((universe >> 8) & 0x7f) as u8;
    buf[19] = ((universe >> 4) & 0x0f) as u8;
    buf[23] = if locating { 0b01 << 6 } else { 0b11 << 6 }; // Status1: indicator state
    let short = short_name.as_bytes();
    buf[26..26 + short.len().min(17)].copy_from_slice(&short[..short.len().min(17)]);
    let long = long_name.as_bytes();
    buf[44..44 + long.len().min(63)].copy_from_slice(&long[..long.len().min(63)]);
    let report = b"#0001 [0000] OK";
    buf[108..108 + report.len()].copy_from_slice(report);
    buf[172..174].copy_from_slice(&1u16.to_be_bytes()); // NumPorts
    buf[174] = 0x80; // PortTypes[0]: output, DMX512
    buf[182] = 0x80; // GoodOutputA[0]: data being transmitted
    buf[190] = (universe & 0x0f) as u8; // SwOut[0]
    buf[200] = 0x00; // Style: StNode
    buf[207..211].copy_from_slice(&ip.octets()); // BindIp
    buf[211] = bind_index;
    buf
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dmx_layout() {
        let p = art_dmx(0x0123, 7, &[1, 2, 3]);
        assert_eq!(&p[0..8], b"Art-Net\0");
        assert_eq!(&p[8..10], &[0x00, 0x50]);
        assert_eq!(&p[10..12], &[0, 14]);
        assert_eq!(p[12], 7);
        assert_eq!(p[14], 0x23);
        assert_eq!(p[15], 0x01);
        assert_eq!(&p[16..18], &[0, 4]); // padded to even
        assert_eq!(&p[18..], &[1, 2, 3, 0]);
    }

    #[test]
    fn dmx_round_trip() {
        let p = art_dmx(0x1234, 9, &[5; 510]);
        let d = parse_art_dmx(&p).unwrap();
        assert_eq!(d.universe, 0x1234);
        assert_eq!(d.sequence, 9);
        assert_eq!(d.data.len(), 510);
    }

    #[test]
    fn write_reuses_buffer() {
        let mut buf = Vec::with_capacity(530);
        write_art_dmx(&mut buf, 1, 1, &[0; 512]);
        let cap = buf.capacity();
        write_art_dmx(&mut buf, 2, 2, &[0; 512]);
        assert_eq!(buf.capacity(), cap);
        assert_eq!(buf.len(), 530);
    }

    #[test]
    fn sync_and_poll_layout() {
        let p = art_sync();
        assert_eq!(p.len(), 14);
        assert_eq!(opcode(&p), Some(OP_SYNC));
        assert_eq!(opcode(&art_poll()), Some(OP_POLL));
        assert_eq!(opcode(b"nope"), None);
    }

    #[test]
    fn poll_reply_round_trip() {
        let ip = Ipv4Addr::new(2, 0, 0, 101);
        let p = poll_reply(ip, "SkyLED 1", "SkyLight LightNode ETH", 0x0213, 4, true);
        assert_eq!(p.len(), POLL_REPLY_LEN);
        let r = parse_poll_reply(&p).unwrap();
        assert_eq!(r.ip, ip);
        assert_eq!(r.short_name, "SkyLED 1");
        assert_eq!(r.long_name, "SkyLight LightNode ETH");
        assert_eq!(r.bind_index, 4);
        assert!(r.locating);
        assert_eq!(r.output_universes, vec![0x0213]);
    }

    #[test]
    fn address_round_trip_changes_no_universes() {
        let p = art_address("Kitchen", "Kitchen ceiling node", AC_LED_LOCATE);
        assert_eq!(p.len(), 107);
        assert_eq!(p[12], 0x7f);
        assert_eq!(&p[100..105], &[0x7f; 5]);
        let a = parse_art_address(&p).unwrap();
        assert_eq!(a.short_name, "Kitchen");
        assert_eq!(a.long_name, "Kitchen ceiling node");
        assert_eq!(a.command, AC_LED_LOCATE);
    }

    #[test]
    fn short_poll_reply_is_rejected() {
        let p = poll_reply(Ipv4Addr::LOCALHOST, "a", "b", 0, 1, false);
        assert!(parse_poll_reply(&p[..200]).is_none());
        assert!(parse_poll_reply(&p[..207]).is_some());
    }
}
