//! Minimal Art-Net 4 encoder: ArtDmx, ArtSync and ArtPoll.
//! Matches what the SkyLight LightNode ETH expects (UDP 6454, 15-bit port-address).

pub const ARTNET_PORT: u16 = 6454;
const ID: &[u8; 8] = b"Art-Net\0";
const PROTOCOL_VERSION: u16 = 14;

const OP_POLL: u16 = 0x2000;
const OP_DMX: u16 = 0x5000;
const OP_SYNC: u16 = 0x5200;

fn header(op: u16, buf: &mut Vec<u8>) {
    buf.extend_from_slice(ID);
    buf.extend_from_slice(&op.to_le_bytes()); // OpCode is little-endian
    buf.extend_from_slice(&PROTOCOL_VERSION.to_be_bytes());
}

/// Build an ArtDmx packet. `universe` is the 15-bit port-address (net:subnet:universe).
/// `data` is padded to an even length of at least 2 bytes, max 512.
pub fn art_dmx(universe: u16, sequence: u8, data: &[u8]) -> Vec<u8> {
    let mut len = data.len().min(512);
    if len < 2 {
        len = 2;
    }
    if len % 2 == 1 {
        len += 1;
    }
    let mut buf = Vec::with_capacity(18 + len);
    header(OP_DMX, &mut buf);
    buf.push(sequence);
    buf.push(0); // physical
    buf.push((universe & 0xff) as u8); // SubUni
    buf.push(((universe >> 8) & 0x7f) as u8); // Net
    buf.extend_from_slice(&(len as u16).to_be_bytes());
    let copy = data.len().min(len);
    buf.extend_from_slice(&data[..copy]);
    buf.resize(18 + len, 0);
    buf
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
    fn sync_layout() {
        let p = art_sync();
        assert_eq!(p.len(), 14);
        assert_eq!(&p[8..10], &[0x00, 0x52]);
    }
}
