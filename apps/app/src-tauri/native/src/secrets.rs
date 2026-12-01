//! Secrets in the operating system's own credential store: the login Keychain on a Mac, the
//! Credential Manager on Windows. The device credential of a paired POS lives here and nowhere
//! else: not in the app's settings, not in its SQLite file, not in a log.
//!
//! What the store gives: the value is encrypted with the user's login, on disk, by the system,
//! and other users of the computer cannot read it. What it does not give: a program running as
//! the same user can ask for it too. That is the limit of every desktop, and the doc says so
//! (docs/tamal/08-pairing-and-login.md, section 3).
//!
//! Two layers. [`Backend`] is one named value in a store; [`SystemStore`] is the real one,
//! through the `keyring` crate. [`Secrets`] sits on top and splits a long value into pieces,
//! because Windows refuses a credential over 2,560 bytes and a token must never be the thing
//! that does not fit at the moment a device is being paired.

use std::collections::HashMap;
use std::sync::Mutex;

/// One named value in a store. A value that is not there is `Ok(None)`, never an error: the
/// caller must be able to tell "this device was never paired" from "the store did not answer".
pub trait Backend {
    fn get(&self, name: &str) -> Result<Option<String>, String>;
    fn set(&self, name: &str, value: &str) -> Result<(), String>;
    fn remove(&self, name: &str) -> Result<(), String>;
}

/// The operating system's store. `service` groups the app's values (its bundle identifier).
pub struct SystemStore {
    service: String,
}

impl SystemStore {
    pub fn new(service: &str) -> Self {
        Self {
            service: service.to_string(),
        }
    }

    fn entry(&self, name: &str) -> Result<keyring::Entry, String> {
        keyring::Entry::new(&self.service, name).map_err(describe)
    }
}

/// The error without the value: `keyring` never puts a secret in its messages, and neither
/// does this file.
fn describe(error: keyring::Error) -> String {
    format!("credential store: {error}")
}

impl Backend for SystemStore {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        match self.entry(name)?.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(error) => Err(describe(error)),
        }
    }

    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        self.entry(name)?.set_password(value).map_err(describe)
    }

    fn remove(&self, name: &str) -> Result<(), String> {
        match self.entry(name)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(error) => Err(describe(error)),
        }
    }
}

/// A store in memory, for the tests of the layer above.
#[derive(Default)]
pub struct MemoryStore {
    values: Mutex<HashMap<String, String>>,
}

impl Backend for MemoryStore {
    fn get(&self, name: &str) -> Result<Option<String>, String> {
        Ok(self.values.lock().map_err(|e| e.to_string())?.get(name).cloned())
    }

    fn set(&self, name: &str, value: &str) -> Result<(), String> {
        self.values
            .lock()
            .map_err(|e| e.to_string())?
            .insert(name.to_string(), value.to_string());
        Ok(())
    }

    fn remove(&self, name: &str) -> Result<(), String> {
        self.values.lock().map_err(|e| e.to_string())?.remove(name);
        Ok(())
    }
}

/// Characters per piece. Windows keeps a credential as UTF-16 and allows 2,560 bytes: 1,280
/// units. A character is at most two units, so 600 characters always fit.
const PIECE_CHARS: usize = 600;
/// A value in pieces is stored as this mark and the number of pieces; the pieces are
/// `name.0`, `name.1`... The mark starts with a control character no real value begins with.
const PIECES_MARK: &str = "\u{1}pieces:";
/// Far more than any token needs; a count beyond it is a damaged entry, not a value.
const MAX_PIECES: usize = 64;

fn piece_name(name: &str, index: usize) -> String {
    format!("{name}.{index}")
}

fn pieces_of(stored: &str) -> Option<usize> {
    stored.strip_prefix(PIECES_MARK)?.parse().ok()
}

/// The app's secrets: any length, one writer at a time.
pub struct Secrets<B: Backend> {
    backend: B,
    /// A write is several calls to the store; two of them must not interleave.
    turn: Mutex<()>,
}

impl<B: Backend> Secrets<B> {
    pub fn new(backend: B) -> Self {
        Self {
            backend,
            turn: Mutex::new(()),
        }
    }

    fn check(name: &str) -> Result<(), String> {
        let plain = !name.is_empty()
            && name.len() <= 64
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
        if plain {
            Ok(())
        } else {
            Err("the name of a secret is letters, digits, '_' and '-'".to_string())
        }
    }

    pub fn get(&self, name: &str) -> Result<Option<String>, String> {
        Self::check(name)?;
        let _turn = self.turn.lock().map_err(|e| e.to_string())?;
        let Some(head) = self.backend.get(name)? else {
            return Ok(None);
        };
        let Some(count) = pieces_of(&head) else {
            return Ok(Some(head));
        };
        if count == 0 || count > MAX_PIECES {
            return Err("credential store: a stored value is damaged".to_string());
        }
        let mut value = String::new();
        for index in 0..count {
            match self.backend.get(&piece_name(name, index))? {
                Some(piece) => value.push_str(&piece),
                // Half a value is not a value, and it is not "never saved" either.
                None => return Err("credential store: a stored value is incomplete".to_string()),
            }
        }
        Ok(Some(value))
    }

    pub fn set(&self, name: &str, value: &str) -> Result<(), String> {
        Self::check(name)?;
        if value.starts_with(PIECES_MARK) {
            return Err("credential store: this value cannot be stored".to_string());
        }
        let _turn = self.turn.lock().map_err(|e| e.to_string())?;
        let before = self.backend.get(name)?.as_deref().and_then(pieces_of).unwrap_or(0);

        let chars: Vec<char> = value.chars().collect();
        if chars.len() <= PIECE_CHARS {
            self.backend.set(name, value)?;
            self.drop_pieces(name, 0, before);
            return Ok(());
        }
        let pieces: Vec<String> = chars
            .chunks(PIECE_CHARS)
            .map(|chunk| chunk.iter().collect())
            .collect();
        if pieces.len() > MAX_PIECES {
            return Err("credential store: the value is too long".to_string());
        }
        // The pieces first and the head last: a write that is cut leaves the old value (or
        // "incomplete", which is reported), never a new head over old pieces.
        for (index, piece) in pieces.iter().enumerate() {
            self.backend.set(&piece_name(name, index), piece)?;
        }
        self.backend.set(name, &format!("{PIECES_MARK}{}", pieces.len()))?;
        self.drop_pieces(name, pieces.len(), before);
        Ok(())
    }

    pub fn remove(&self, name: &str) -> Result<(), String> {
        Self::check(name)?;
        let _turn = self.turn.lock().map_err(|e| e.to_string())?;
        let before = self.backend.get(name)?.as_deref().and_then(pieces_of).unwrap_or(0);
        self.backend.remove(name)?;
        self.drop_pieces(name, 0, before);
        Ok(())
    }

    /// Pieces a shorter value no longer uses. Leftovers are harmless, so a failure is not one.
    fn drop_pieces(&self, name: &str, from: usize, to: usize) {
        for index in from..to.min(MAX_PIECES) {
            let _ = self.backend.remove(&piece_name(name, index));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn long_value(chars: usize) -> String {
        // Accents and an emoji: more than one byte, and more than one UTF-16 unit.
        "ñá🌮x".chars().cycle().take(chars).collect()
    }

    fn exercise<B: Backend>(secrets: &Secrets<B>, name: &str) {
        assert_eq!(secrets.get(name).unwrap(), None, "nothing saved is None, not an error");

        secrets.set(name, "{\"token\":\"short\"}").unwrap();
        assert_eq!(secrets.get(name).unwrap().as_deref(), Some("{\"token\":\"short\"}"));

        // Longer than one Windows credential can hold.
        let long = long_value(3000);
        secrets.set(name, &long).unwrap();
        assert_eq!(secrets.get(name).unwrap().as_deref(), Some(long.as_str()));

        // A shorter value replaces it whole, and the pieces it no longer needs are gone.
        let shorter = long_value(700);
        secrets.set(name, &shorter).unwrap();
        assert_eq!(secrets.get(name).unwrap().as_deref(), Some(shorter.as_str()));
        secrets.set(name, "plain again").unwrap();
        assert_eq!(secrets.get(name).unwrap().as_deref(), Some("plain again"));

        secrets.remove(name).unwrap();
        assert_eq!(secrets.get(name).unwrap(), None);
        secrets.remove(name).unwrap(); // removing what is not there is not an error
    }

    #[test]
    fn stores_any_length_and_replaces_it_whole() {
        let secrets = Secrets::new(MemoryStore::default());
        exercise(&secrets, "deviceCredential");
        let left = secrets.backend.values.lock().unwrap();
        assert!(left.is_empty(), "nothing is left behind: {:?}", left.keys());
    }

    #[test]
    fn a_long_value_never_puts_more_than_one_credential_can_hold_in_a_piece() {
        let secrets = Secrets::new(MemoryStore::default());
        secrets.set("k", &long_value(5000)).unwrap();
        let stored = secrets.backend.values.lock().unwrap();
        for (name, piece) in stored.iter() {
            let units = piece.encode_utf16().count();
            assert!(units * 2 <= 2560, "{name} is {units} UTF-16 units");
        }
    }

    #[test]
    fn half_a_value_is_an_error_and_not_a_missing_value() {
        let secrets = Secrets::new(MemoryStore::default());
        secrets.set("k", &long_value(2000)).unwrap();
        secrets.backend.remove("k.1").unwrap();
        assert!(secrets.get("k").is_err());
    }

    #[test]
    fn names_are_plain_words() {
        let secrets = Secrets::new(MemoryStore::default());
        assert!(secrets.set("", "v").is_err());
        assert!(secrets.set("with space", "v").is_err());
        assert!(secrets.set("a.0", "v").is_err(), "a name cannot look like a piece");
        assert!(secrets.get("../etc").is_err());
    }

    #[test]
    fn each_name_has_its_own_value() {
        let secrets = Secrets::new(MemoryStore::default());
        secrets.set("one", "1").unwrap();
        secrets.set("two", &long_value(900)).unwrap();
        assert_eq!(secrets.get("one").unwrap().as_deref(), Some("1"));
        secrets.remove("two").unwrap();
        assert_eq!(secrets.get("one").unwrap().as_deref(), Some("1"));
    }

    /// The real store of this operating system. It writes to the login Keychain or to the
    /// Credential Manager of whoever runs it, so it only runs where that was asked for: CI
    /// sets `TAMAL_TEST_CREDENTIAL_STORE=1` on its macOS and Windows machines.
    #[test]
    fn the_system_store_keeps_reads_and_removes() {
        if std::env::var("TAMAL_TEST_CREDENTIAL_STORE").as_deref() != Ok("1") {
            eprintln!("skipped: set TAMAL_TEST_CREDENTIAL_STORE=1 to use the real store");
            return;
        }
        let service = format!("mx.tamal.app.tests.{}", std::process::id());
        let secrets = Secrets::new(SystemStore::new(&service));
        exercise(&secrets, "deviceCredential");
    }
}
