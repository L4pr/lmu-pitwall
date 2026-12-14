//! Files with logins in them (Spotify, Discord), encrypted with Windows'
//! own data protection (DPAPI): only this Windows user on this PC can read
//! them back. A copied file or a backup is useless anywhere else.
//!
//! Files written before encryption (plain JSON) are still read, and are
//! encrypted on the spot.

use std::io;
use std::path::Path;

/// Starts every encrypted file, so plain old files are told apart.
const MAGIC: &[u8] = b"LMUPITWALL-DPAPI-1\n";
/// Extra key material: other programs running as you can't simply ask
/// Windows to decrypt the file without knowing it.
#[cfg_attr(not(windows), allow(dead_code))]
const ENTROPY: &[u8] = b"LMU Pitwall login store";

/// Read and decrypt. None when the file is missing or can't be decrypted
/// (another Windows user or PC): then you log in again.
pub fn read(path: &Path) -> Option<Vec<u8>> {
    let data = std::fs::read(path).ok()?;
    match data.strip_prefix(MAGIC) {
        Some(blob) => match dpapi::unprotect(blob) {
            Ok(plain) => Some(plain),
            Err(e) => {
                tracing::warn!("Couldn't decrypt {}: {e}", path.display());
                None
            }
        },
        None => {
            // Plain file from before encryption: encrypt it now.
            if let Err(e) = write(path, &data) {
                tracing::warn!("Couldn't encrypt {}: {e}", path.display());
            }
            Some(data)
        }
    }
}

/// Encrypt and write (through a temporary file, so a crash never leaves half a file).
pub fn write(path: &Path, plain: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut out = MAGIC.to_vec();
    out.extend_from_slice(&dpapi::protect(plain)?);
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, out)?;
    std::fs::rename(&tmp, path)
}

#[cfg(windows)]
mod dpapi {
    use std::io;
    use std::ptr;

    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    use super::ENTROPY;

    fn blob(data: &[u8]) -> CRYPT_INTEGER_BLOB {
        CRYPT_INTEGER_BLOB { cbData: data.len() as u32, pbData: data.as_ptr() as *mut u8 }
    }

    /// Copy Windows' output and free it.
    unsafe fn take(out: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        let v = std::slice::from_raw_parts(out.pbData, out.cbData as usize).to_vec();
        LocalFree(out.pbData as _);
        v
    }

    pub fn protect(plain: &[u8]) -> io::Result<Vec<u8>> {
        let input = blob(plain);
        let entropy = blob(ENTROPY);
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: ptr::null_mut() };
        // SAFETY: the input blobs point at live slices for the call; Windows
        // allocates `out`, which `take` copies and frees.
        let ok = unsafe {
            CryptProtectData(&input, ptr::null(), &entropy, ptr::null(), ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { take(out) })
    }

    pub fn unprotect(sealed: &[u8]) -> io::Result<Vec<u8>> {
        let input = blob(sealed);
        let entropy = blob(ENTROPY);
        let mut out = CRYPT_INTEGER_BLOB { cbData: 0, pbData: ptr::null_mut() };
        // SAFETY: as in `protect`.
        let ok = unsafe {
            CryptUnprotectData(&input, ptr::null_mut(), &entropy, ptr::null(), ptr::null(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(unsafe { take(out) })
    }
}

/// Elsewhere (development only) the files stay plain.
#[cfg(not(windows))]
mod dpapi {
    use std::io;

    pub fn protect(plain: &[u8]) -> io::Result<Vec<u8>> {
        Ok(plain.to_vec())
    }

    pub fn unprotect(sealed: &[u8]) -> io::Result<Vec<u8>> {
        Ok(sealed.to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("pitwall-secret-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join(name)
    }

    #[test]
    fn round_trip_and_not_readable_as_text() {
        let path = temp("a.json");
        let secret = br#"{"refresh_token":"very-secret-value"}"#;
        write(&path, secret).unwrap();
        let on_disk = std::fs::read(&path).unwrap();
        assert!(on_disk.starts_with(MAGIC));
        #[cfg(windows)]
        assert!(!on_disk.windows(17).any(|w| w == b"very-secret-value"));
        assert_eq!(read(&path).unwrap(), secret);
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn old_plain_files_are_read_and_encrypted() {
        let path = temp("b.json");
        std::fs::write(&path, b"{\"user\":\"x\"}").unwrap();
        assert_eq!(read(&path).unwrap(), b"{\"user\":\"x\"}");
        assert!(std::fs::read(&path).unwrap().starts_with(MAGIC));
        assert_eq!(read(&path).unwrap(), b"{\"user\":\"x\"}");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn missing_or_broken_files_give_nothing() {
        assert!(read(&temp("missing.json")).is_none());
        let path = temp("c.json");
        let mut broken = MAGIC.to_vec();
        broken.extend_from_slice(b"not a real sealed blob");
        std::fs::write(&path, broken).unwrap();
        #[cfg(windows)]
        assert!(read(&path).is_none());
        let _ = std::fs::remove_file(&path);
    }
}
