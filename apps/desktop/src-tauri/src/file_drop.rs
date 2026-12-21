// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::{
    collections::HashMap,
    ffi::OsStr,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, Instant},
};

pub const MAX_DROPPED_FILES: usize = 20;
pub const MAX_DROPPED_FILE_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_DROPPED_TOTAL_BYTES: usize = 40 * 1024 * 1024;
const DROP_TTL: Duration = Duration::from_secs(60);
const UNAVAILABLE: &str = "Dropped files are no longer available.";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DroppedFile {
    pub name: String,
    pub mime_type: String,
    pub data_base64: String,
}

struct PendingDrop {
    owner: String,
    paths: Vec<PathBuf>,
    created_at: Instant,
}

#[derive(Default)]
pub struct DroppedFiles {
    pending: Mutex<HashMap<String, PendingDrop>>,
}

impl DroppedFiles {
    pub fn store(&self, owner: &str, paths: &[PathBuf]) -> Result<String, String> {
        if paths.is_empty() {
            return Err(UNAVAILABLE.into());
        }
        let mut bytes = [0u8; 16];
        getrandom::fill(&mut bytes).map_err(|_| UNAVAILABLE.to_owned())?;
        const HEX: &[u8; 16] = b"0123456789abcdef";
        let mut id = String::with_capacity(bytes.len() * 2);
        for byte in bytes {
            id.push(HEX[(byte >> 4) as usize] as char);
            id.push(HEX[(byte & 0x0f) as usize] as char);
        }

        let mut pending = self.pending.lock().map_err(|_| UNAVAILABLE.to_owned())?;
        pending.retain(|_, entry| entry.owner != owner && entry.created_at.elapsed() <= DROP_TTL);
        pending.insert(
            id.clone(),
            PendingDrop {
                owner: owner.to_owned(),
                paths: paths.iter().take(MAX_DROPPED_FILES).cloned().collect(),
                created_at: Instant::now(),
            },
        );
        Ok(id)
    }

    pub fn take(&self, owner: &str, id: &str) -> Result<Vec<PathBuf>, String> {
        if id.len() != 32 || !id.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(UNAVAILABLE.into());
        }
        let mut pending = self.pending.lock().map_err(|_| UNAVAILABLE.to_owned())?;
        pending.retain(|_, entry| entry.created_at.elapsed() <= DROP_TTL);
        if pending.get(id).is_some_and(|entry| entry.owner == owner) {
            return pending
                .remove(id)
                .map(|entry| entry.paths)
                .ok_or_else(|| UNAVAILABLE.to_owned());
        }
        Err(UNAVAILABLE.into())
    }

    pub fn cancel_owner(&self, owner: &str) {
        if let Ok(mut pending) = self.pending.lock() {
            pending
                .retain(|_, entry| entry.owner != owner && entry.created_at.elapsed() <= DROP_TTL);
        }
    }

    pub fn clear(&self) {
        if let Ok(mut pending) = self.pending.lock() {
            pending.clear();
        }
    }
}

pub fn infer_mime_type(path: &Path) -> &'static str {
    let Some(ext) = path.extension().and_then(OsStr::to_str) else {
        return "";
    };
    match ext.to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "pdf" => "application/pdf",
        "txt" => "text/plain",
        "md" | "markdown" => "text/markdown",
        "csv" => "text/csv",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "html" | "htm" => "text/html",
        "json" => "application/json",
        "zip" => "application/zip",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "3gp" => "video/3gpp",
        _ => "",
    }
}

pub fn read_dropped_files(paths: &[PathBuf]) -> Vec<DroppedFile> {
    let mut files = Vec::new();
    let mut total_bytes = 0usize;
    for path in paths.iter().take(MAX_DROPPED_FILES) {
        let Ok(meta) = fs::metadata(path) else {
            continue;
        };
        if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_DROPPED_FILE_BYTES as u64 {
            continue;
        }
        let Ok(file) = fs::File::open(path) else {
            continue;
        };
        let mut bytes = Vec::new();
        let limit = (MAX_DROPPED_FILE_BYTES + 1) as u64;
        if file.take(limit).read_to_end(&mut bytes).is_err() {
            continue;
        }
        if bytes.is_empty()
            || bytes.len() > MAX_DROPPED_FILE_BYTES
            || total_bytes.saturating_add(bytes.len()) > MAX_DROPPED_TOTAL_BYTES
        {
            continue;
        }
        let Some(name) = path.file_name().and_then(OsStr::to_str) else {
            continue;
        };
        if name.is_empty() {
            continue;
        }
        total_bytes = total_bytes.saturating_add(bytes.len());
        files.push(DroppedFile {
            name: name.to_owned(),
            mime_type: infer_mime_type(path).to_owned(),
            data_base64: STANDARD.encode(bytes),
        });
    }
    files
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stores_and_takes_drops_once_per_owner_and_rejects_invalid_ids() {
        let store = DroppedFiles::default();
        let path = PathBuf::from("/tmp/example.png");
        let id = store
            .store("win:doc-a", std::slice::from_ref(&path))
            .unwrap();
        assert_eq!(id.len(), 32);
        assert!(store.take("win:doc-a", "bad").is_err());
        assert!(store.take("win:doc-b", &id).is_err());
        assert_eq!(store.take("win:doc-a", &id).unwrap(), vec![path.clone()]);
        assert!(store.take("win:doc-a", &id).is_err());

        let canceled = store.store("win:doc-a", &[path]).unwrap();
        store.cancel_owner("win:doc-a");
        assert!(store.take("win:doc-a", &canceled).is_err());
    }

    #[test]
    fn reads_valid_files_with_mime_types_and_skips_dirs_empty_and_oversized() {
        let dir = tempfile::tempdir().unwrap();
        let png = dir.path().join("shot.PNG");
        let txt = dir.path().join("notes.txt");
        let empty = dir.path().join("empty.txt");
        let big = dir.path().join("big.bin");
        let nested = dir.path().join("folder");

        fs::write(&png, b"\x89PNG\r\n\x1a\n").unwrap();
        fs::write(&txt, b"hello world").unwrap();
        fs::write(&empty, b"").unwrap();
        fs::File::create(&big)
            .unwrap()
            .set_len((MAX_DROPPED_FILE_BYTES + 1) as u64)
            .unwrap();
        fs::create_dir(&nested).unwrap();

        let read = read_dropped_files(&[png, txt, empty, big, nested]);
        assert_eq!(read.len(), 2);
        assert_eq!(read[0].name, "shot.PNG");
        assert_eq!(read[0].mime_type, "image/png");
        assert_eq!(
            STANDARD.decode(&read[0].data_base64).unwrap(),
            b"\x89PNG\r\n\x1a\n"
        );
        assert_eq!(read[1].name, "notes.txt");
        assert_eq!(read[1].mime_type, "text/plain");
        assert_eq!(
            STANDARD.decode(&read[1].data_base64).unwrap(),
            b"hello world"
        );
    }
}
