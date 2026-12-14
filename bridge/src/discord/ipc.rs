//! Discord's local RPC connection: a named pipe (`\\.\pipe\discord-ipc-N`)
//! carrying frames of `[opcode u32 LE][length u32 LE][JSON]`.

use std::fs::{File, OpenOptions};
use std::io::{self, Read, Write};

use serde_json::{json, Value};

pub const OP_HANDSHAKE: u32 = 0;
pub const OP_FRAME: u32 = 1;
pub const OP_CLOSE: u32 = 2;
pub const OP_PING: u32 = 3;
pub const OP_PONG: u32 = 4;

/// Frames bigger than this aren't Discord's: the pipe is out of step.
const MAX_FRAME: u32 = 8 * 1024 * 1024;

pub fn encode(op: u32, body: &Value) -> Vec<u8> {
    let json = body.to_string();
    let mut out = Vec::with_capacity(8 + json.len());
    out.extend_from_slice(&op.to_le_bytes());
    out.extend_from_slice(&(json.len() as u32).to_le_bytes());
    out.extend_from_slice(json.as_bytes());
    out
}

pub fn read_frame(r: &mut impl Read) -> io::Result<(u32, Value)> {
    let mut head = [0u8; 8];
    r.read_exact(&mut head)?;
    let op = u32::from_le_bytes([head[0], head[1], head[2], head[3]]);
    let len = u32::from_le_bytes([head[4], head[5], head[6], head[7]]);
    if len > MAX_FRAME {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "Discord frame too large"));
    }
    let mut body = vec![0u8; len as usize];
    r.read_exact(&mut body)?;
    let v = serde_json::from_slice(&body).map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    Ok((op, v))
}

#[derive(Debug)]
pub enum RpcError {
    /// The pipe broke or Discord closed it.
    Io,
    /// Discord answered with an error.
    Discord { message: String },
}

impl From<io::Error> for RpcError {
    fn from(_: io::Error) -> Self {
        RpcError::Io
    }
}

pub struct Conn {
    pipe: File,
    nonce: u64,
}

impl Conn {
    /// Connect to the Discord app and say hello as `client_id`. Discord
    /// answers with a READY event (its data is returned).
    pub fn open(client_id: &str) -> io::Result<(Conn, Value)> {
        let mut last = io::Error::new(io::ErrorKind::NotFound, "Discord isn't running");
        for n in 0..10 {
            match OpenOptions::new().read(true).write(true).open(format!(r"\\.\pipe\discord-ipc-{n}")) {
                Ok(pipe) => {
                    let mut conn = Conn { pipe, nonce: 0 };
                    conn.pipe.write_all(&encode(OP_HANDSHAKE, &json!({ "v": 1, "client_id": client_id })))?;
                    let ready = conn.read_until(|v| v.get("evt").and_then(Value::as_str) == Some("READY"))?;
                    return Ok((conn, ready.get("data").cloned().unwrap_or(Value::Null)));
                }
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    /// Send a command and wait for its answer's `data`.
    pub fn request(&mut self, cmd: &str, args: Value) -> Result<Value, RpcError> {
        self.nonce += 1;
        let nonce = format!("pitwall-{}", self.nonce);
        self.pipe.write_all(&encode(OP_FRAME, &json!({ "cmd": cmd, "args": args, "nonce": nonce })))?;
        let answer = self.read_until(|v| v.get("nonce").and_then(Value::as_str) == Some(nonce.as_str()))?;
        if answer.get("evt").and_then(Value::as_str) == Some("ERROR") {
            let data = answer.get("data").cloned().unwrap_or(Value::Null);
            return Err(RpcError::Discord {
                message: data.get("message").and_then(Value::as_str).unwrap_or("error").to_string(),
            });
        }
        Ok(answer.get("data").cloned().unwrap_or(Value::Null))
    }

    /// Read frames, answering pings, until one matches.
    fn read_until(&mut self, want: impl Fn(&Value) -> bool) -> io::Result<Value> {
        loop {
            let (op, v) = read_frame(&mut self.pipe)?;
            match op {
                OP_PING => self.pipe.write_all(&encode(OP_PONG, &v))?,
                OP_CLOSE => {
                    let msg = v.get("message").and_then(Value::as_str).unwrap_or("Discord closed the connection");
                    return Err(io::Error::new(io::ErrorKind::ConnectionAborted, msg.to_string()));
                }
                OP_FRAME if want(&v) => return Ok(v),
                _ => {}
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip() {
        let body = json!({ "cmd": "GET_VOICE_SETTINGS", "args": {}, "nonce": "1" });
        let bytes = encode(OP_FRAME, &body);
        assert_eq!(&bytes[0..4], &1u32.to_le_bytes());
        assert_eq!(u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize, bytes.len() - 8);
        let (op, v) = read_frame(&mut &bytes[..]).unwrap();
        assert_eq!(op, OP_FRAME);
        assert_eq!(v, body);
    }

    #[test]
    fn short_or_huge_frames_are_errors() {
        assert!(read_frame(&mut &[1u8, 0, 0][..]).is_err());
        let mut huge = 1u32.to_le_bytes().to_vec();
        huge.extend_from_slice(&u32::MAX.to_le_bytes());
        assert!(read_frame(&mut &huge[..]).is_err());
    }
}
