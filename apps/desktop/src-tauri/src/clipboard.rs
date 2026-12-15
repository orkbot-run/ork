// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: PolyForm-Noncommercial-1.0.0

#[cfg(any(target_os = "linux", test))]
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;

#[cfg(any(target_os = "linux", test))]
pub const MAX_CLIPBOARD_IMAGE_BYTES: usize = 20 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClipboardImage {
    pub name: String,
    pub mime_type: String,
    pub data_base64: String,
}

#[cfg(any(target_os = "linux", test))]
pub fn encode_clipboard_image(bytes: &[u8], mime_type: &str) -> Result<ClipboardImage, String> {
    if bytes.is_empty() || bytes.len() > MAX_CLIPBOARD_IMAGE_BYTES {
        return Err("Clipboard image is empty or too large.".into());
    }
    let ext = match mime_type {
        "image/png" => "png",
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => return Err("Unsupported clipboard image type.".into()),
    };
    Ok(ClipboardImage {
        name: format!("pasted-image.{ext}"),
        mime_type: mime_type.to_owned(),
        data_base64: STANDARD.encode(bytes),
    })
}

#[cfg(target_os = "linux")]
pub async fn read_image(app: &tauri::AppHandle) -> Result<Option<ClipboardImage>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel::<Result<Option<Vec<u8>>, String>>();
    app.run_on_main_thread(move || {
        let result = (|| {
            let clipboard = gtk::Clipboard::get(&gdk::SELECTION_CLIPBOARD);
            let Some(pixbuf) = clipboard.wait_for_image() else {
                return Ok(None);
            };
            let bytes = pixbuf
                .save_to_bufferv("png", &[])
                .map_err(|_| "Could not encode clipboard image.".to_owned())?;
            Ok(Some(bytes))
        })();
        let _ = tx.send(result);
    })
    .map_err(|_| "Clipboard access unavailable.".to_owned())?;

    let encoded = rx
        .await
        .map_err(|_| "Clipboard access unavailable.".to_owned())??;
    encoded
        .map(|bytes| encode_clipboard_image(&bytes, "image/png"))
        .transpose()
}

#[cfg(not(target_os = "linux"))]
pub async fn read_image(_app: &tauri::AppHandle) -> Result<Option<ClipboardImage>, String> {
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_valid_clipboard_images_and_rejects_empty_or_oversized() {
        let png = encode_clipboard_image(b"\x89PNG\r\n\x1a\n", "image/png").unwrap();
        assert_eq!(png.name, "pasted-image.png");
        assert_eq!(png.mime_type, "image/png");
        assert_eq!(
            STANDARD.decode(&png.data_base64).unwrap(),
            b"\x89PNG\r\n\x1a\n"
        );

        let jpg = encode_clipboard_image(b"\xff\xd8\xff", "image/jpeg").unwrap();
        assert_eq!(jpg.name, "pasted-image.jpg");

        assert!(encode_clipboard_image(&[], "image/png").is_err());
        assert!(encode_clipboard_image(&[1, 2, 3], "image/svg+xml").is_err());
        let oversized = vec![0u8; MAX_CLIPBOARD_IMAGE_BYTES + 1];
        assert!(encode_clipboard_image(&oversized, "image/png").is_err());
    }
}
