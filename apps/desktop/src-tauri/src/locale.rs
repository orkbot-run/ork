// SPDX-FileCopyrightText: 2026 Rakazo contributors
// SPDX-FileCopyrightText: 2026 Ork contributors
// SPDX-License-Identifier: Apache-2.0 AND PolyForm-Noncommercial-1.0.0
// Adapted from the inherited desktop locale selection and placeholder formatting.
// Generated catalogs retain their upstream translations. Rust additions follow LICENSE.md.

use std::{
    collections::BTreeMap,
    fs::{self, DirBuilder, OpenOptions},
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::OnceLock,
};

type Catalogs = BTreeMap<String, BTreeMap<String, String>>;
const CATALOGS_JSON: &str = include_str!("../../build/tauri-ui/desktop-locales.json");
const LOCALE_FILE: &str = "ui-locale.txt";

fn catalogs() -> &'static Catalogs {
    static CATALOGS: OnceLock<Catalogs> = OnceLock::new();
    CATALOGS.get_or_init(|| {
        serde_json::from_str(CATALOGS_JSON).expect("valid generated desktop catalogs")
    })
}

pub struct Locale {
    directory: PathBuf,
    tag: String,
    reported: Option<String>,
}

impl Locale {
    #[cfg(test)]
    pub fn new(directory: PathBuf) -> Self {
        let reported = read_locale(&directory);
        let tag = resolve(reported.as_deref().unwrap_or("en"));
        Self {
            directory,
            tag,
            reported,
        }
    }

    /// Initialize from the saved language choice, falling back to OS preferred languages.
    pub fn system(directory: PathBuf) -> Self {
        let reported = read_locale(&directory);
        let tag = match reported.as_deref() {
            Some(saved) => resolve(saved),
            None => resolve_preferred(system_preferred_languages()),
        };
        Self {
            directory,
            tag,
            reported,
        }
    }

    /// Persist the reported BCP-47 tag while native menus use the nearest shipped catalog.
    pub fn set(&mut self, raw: &str) -> Result<bool, String> {
        if !valid_tag(raw) {
            return Err("Invalid language tag.".into());
        }
        if self.reported.as_deref() == Some(raw) {
            return Ok(false);
        }
        write_locale(&self.directory, raw)?;
        let next = resolve(raw);
        let changed = self.tag != next;
        self.tag = next;
        self.reported = Some(raw.to_owned());
        Ok(changed)
    }

    pub fn tag(&self) -> &str {
        &self.tag
    }

    pub fn text(&self, message: &str) -> String {
        catalogs()
            .get(&self.tag)
            .and_then(|catalog| catalog.get(message))
            .cloned()
            .unwrap_or_else(|| message.to_owned())
    }

    pub fn format(&self, message: &str, values: &[(&str, &str)]) -> String {
        format_placeholders(&self.text(message), values)
    }
}

fn valid_tag(value: &str) -> bool {
    if value.len() > 35 {
        return false;
    }
    let mut parts = value.split('-');
    let language = parts.next().unwrap_or("");
    if !(2..=3).contains(&language.len())
        || !language.bytes().all(|byte| byte.is_ascii_alphabetic())
    {
        return false;
    }
    let rest = parts.collect::<Vec<_>>();
    rest.len() <= 3
        && rest.iter().all(|part| {
            (2..=8).contains(&part.len()) && part.bytes().all(|byte| byte.is_ascii_alphanumeric())
        })
}

fn resolve(raw: &str) -> String {
    let normalized = raw.trim().to_ascii_lowercase().replace('_', "-");
    let parts = normalized.split('-').collect::<Vec<_>>();
    let candidate = match parts.first().copied().unwrap_or("") {
        "pt" => "pt-BR",
        "es" => "es",
        "iw" => "he",
        "zh" => {
            // Stop before BCP-47 singleton extensions (`-u-`, `-x-`) so `-x-hant` cannot affect script.
            let subtags = parts[1..]
                .iter()
                .copied()
                .take_while(|part| part.len() > 1)
                .collect::<Vec<_>>();
            if subtags.contains(&"hans") {
                "zh-CN"
            } else if subtags
                .iter()
                .any(|part| matches!(*part, "hant" | "tw" | "hk" | "mo"))
            {
                "zh-TW"
            } else {
                "zh-CN"
            }
        }
        language => language,
    };
    if candidate == "en" || catalogs().contains_key(candidate) {
        candidate.to_owned()
    } else {
        "en".into()
    }
}

fn clean_os_locale_tag(raw: &str) -> Option<String> {
    let stripped = raw
        .split('.')
        .next()
        .unwrap_or(raw)
        .split('@')
        .next()
        .unwrap_or(raw)
        .trim();
    if stripped.is_empty()
        || stripped.eq_ignore_ascii_case("C")
        || stripped.eq_ignore_ascii_case("POSIX")
    {
        return None;
    }
    let normalized = stripped.to_ascii_lowercase().replace('_', "-");
    let primary = normalized.split('-').next().unwrap_or("");
    if primary == "en" {
        return Some("en".to_owned());
    }
    let resolved = resolve(&normalized);
    (resolved != "en").then_some(resolved)
}

fn resolve_preferred<I, S>(candidates: I) -> String
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    candidates
        .into_iter()
        .find_map(|candidate| clean_os_locale_tag(candidate.as_ref()))
        .unwrap_or_else(|| "en".to_owned())
}

fn is_posix_c_locale(raw: &str) -> bool {
    let stripped = raw
        .split('.')
        .next()
        .unwrap_or(raw)
        .split('@')
        .next()
        .unwrap_or(raw)
        .trim();
    stripped.eq_ignore_ascii_case("C") || stripped.eq_ignore_ascii_case("POSIX")
}

fn collect_posix_languages<F>(mut lookup: F, languages: &mut Vec<String>)
where
    F: FnMut(&str) -> Option<String>,
{
    let effective = ["LC_ALL", "LC_MESSAGES", "LANG"]
        .into_iter()
        .find_map(|key| lookup(key).filter(|value| !value.trim().is_empty()));
    if let Some(ref value) = effective {
        if is_posix_c_locale(value) {
            languages.push("en".to_owned());
            return;
        }
    }
    if let Some(language_list) = lookup("LANGUAGE") {
        for entry in language_list.split(':') {
            let trimmed = entry.trim();
            if !trimmed.is_empty() {
                languages.push(trimmed.to_owned());
            }
        }
    }
    if let Some(value) = effective {
        languages.push(value);
    }
}

fn system_preferred_languages() -> Vec<String> {
    let mut languages = Vec::new();
    #[cfg(target_os = "macos")]
    {
        use core_foundation::{
            array::{CFArray, CFArrayRef},
            base::TCFType,
            string::CFString,
        };

        #[link(name = "CoreFoundation", kind = "framework")]
        unsafe extern "C" {
            fn CFLocaleCopyPreferredLanguages() -> CFArrayRef;
        }

        let ptr = unsafe { CFLocaleCopyPreferredLanguages() };
        if !ptr.is_null() {
            let array: CFArray<CFString> = unsafe { CFArray::wrap_under_create_rule(ptr) };
            for item in array.iter() {
                languages.push(item.to_string());
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        const MUI_LANGUAGE_NAME: u32 = 0x8;
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetUserPreferredUILanguages(
                dw_flags: u32,
                pul_num_languages: *mut u32,
                pwsz_languages_buffer: *mut u16,
                pcch_languages_buffer: *mut u32,
            ) -> i32;
        }

        let mut count: u32 = 0;
        let mut len: u32 = 0;
        let ok = unsafe {
            GetUserPreferredUILanguages(
                MUI_LANGUAGE_NAME,
                &mut count,
                std::ptr::null_mut(),
                &mut len,
            )
        };
        if ok != 0 && len > 0 {
            let mut buffer = vec![0u16; len as usize];
            let ok = unsafe {
                GetUserPreferredUILanguages(
                    MUI_LANGUAGE_NAME,
                    &mut count,
                    buffer.as_mut_ptr(),
                    &mut len,
                )
            };
            if ok != 0 {
                for slice in buffer[..len as usize].split(|&ch| ch == 0) {
                    if !slice.is_empty() {
                        languages.push(String::from_utf16_lossy(slice));
                    }
                }
            }
        }
    }
    collect_posix_languages(|key| std::env::var(key).ok(), &mut languages);
    languages
}

fn format_placeholders(template: &str, values: &[(&str, &str)]) -> String {
    let mut result = String::with_capacity(template.len());
    let mut remainder = template;
    while let Some(start) = remainder.find('{') {
        result.push_str(&remainder[..start]);
        let Some(end) = remainder[start + 1..]
            .find('}')
            .map(|offset| start + 1 + offset)
        else {
            result.push_str(&remainder[start..]);
            return result;
        };
        let key = &remainder[start + 1..end];
        let replacement = (!key.is_empty()
            && key
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_'))
        .then(|| {
            values
                .iter()
                .find(|(name, _)| *name == key)
                .map(|(_, value)| *value)
        })
        .flatten();
        if key.contains('{') {
            result.push('{');
            remainder = &remainder[start + 1..];
        } else {
            result.push_str(replacement.unwrap_or(&remainder[start..=end]));
            remainder = &remainder[end + 1..];
        }
    }
    result.push_str(remainder);
    result
}

fn reparse(metadata: &fs::Metadata) -> bool {
    #[cfg(unix)]
    {
        metadata.file_type().is_symlink()
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x0000_0400 != 0
    }
}

fn read_locale(directory: &Path) -> Option<String> {
    let directory_metadata = fs::symlink_metadata(directory).ok()?;
    if !directory_metadata.is_dir() || reparse(&directory_metadata) {
        return None;
    }
    let path = directory.join(LOCALE_FILE);
    let before = fs::symlink_metadata(&path).ok()?;
    if !before.is_file() || reparse(&before) || before.len() > 64 {
        return None;
    }
    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        options.custom_flags(0x0020_0000);
    }
    let file = options.open(path).ok()?;
    let after = file.metadata().ok()?;
    if !after.is_file() || reparse(&after) {
        return None;
    }
    let mut value = String::new();
    file.take(65).read_to_string(&mut value).ok()?;
    if value.len() > 64 {
        return None;
    }
    let value = value.trim();
    valid_tag(value).then(|| value.to_owned())
}

fn write_locale(directory: &Path, value: &str) -> Result<(), String> {
    const ERROR: &str = "Could not save the interface language.";
    let mut builder = DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(directory).map_err(|_| ERROR)?;
    let metadata = fs::symlink_metadata(directory).map_err(|_| ERROR)?;
    if !metadata.is_dir() || reparse(&metadata) {
        return Err(ERROR.into());
    }
    let mut temporary = tempfile::NamedTempFile::new_in(directory).map_err(|_| ERROR)?;
    temporary
        .write_all(format!("{value}\n").as_bytes())
        .map_err(|_| ERROR)?;
    temporary.as_file().sync_all().map_err(|_| ERROR)?;
    temporary
        .persist(directory.join(LOCALE_FILE))
        .map_err(|_| ERROR)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locale_resolution_matches_the_shared_ui_fallbacks() {
        for (raw, expected) in [
            ("pl-PL", "pl"),
            ("pt-PT", "pt-BR"),
            ("es-419", "es"),
            ("iw-IL", "he"),
            ("zh_Hant_CN", "zh-TW"),
            ("zh-Hans-TW", "zh-CN"),
            ("zh-HK", "zh-TW"),
            ("zh-cmn-Hant-TW", "zh-TW"),
            ("zh-yue-HK", "zh-TW"),
            ("zh-cmn-Hans-TW", "zh-CN"),
            ("zh-x-hant", "zh-CN"),
            ("ar-SA", "en"),
            ("en-GB", "en"),
        ] {
            assert_eq!(resolve(raw), expected, "{raw}");
        }
        assert!(!catalogs().is_empty());
    }

    #[test]
    fn placeholders_preserve_unknown_keys_and_do_not_expand_replacements_twice() {
        assert_eq!(
            format_placeholders("About {name} {unknown}", &[("name", "Ork")]),
            "About Ork {unknown}"
        );
        assert_eq!(
            format_placeholders(
                "{name} {version}",
                &[("name", "{version}"), ("version", "1")]
            ),
            "{version} 1"
        );
        assert_eq!(
            format_placeholders("{not-a-key} {missing", &[]),
            "{not-a-key} {missing"
        );
        assert_eq!(format_placeholders("{{name}}", &[("name", "Ork")]), "{Ork}");
    }

    #[test]
    fn reported_tags_are_bounded_and_cannot_be_file_paths() {
        for valid in ["pl", "en-US", "pt-BR", "zh-Hant-TW", "iw", "es-419"] {
            assert!(valid_tag(valid));
        }
        for invalid in [
            "",
            "english",
            "pl/../../other",
            "en_US",
            "en--US",
            "en\nUS",
            "en-US-TW-CN-DE",
            "en-123456789",
        ] {
            assert!(!valid_tag(invalid), "{invalid}");
        }
    }

    #[test]
    fn language_choice_is_persisted_without_rebuilding_for_equivalent_tags() {
        let directory = tempfile::tempdir().unwrap();
        let mut locale = Locale::new(directory.path().to_owned());
        assert_eq!(locale.tag(), "en");
        assert!(locale.set("pl-PL").unwrap());
        assert_ne!(locale.text("File"), "File");
        assert!(!locale.set("pl").unwrap());
        assert_eq!(Locale::new(directory.path().to_owned()).tag(), "pl");
        let before = fs::read(directory.path().join(LOCALE_FILE)).unwrap();
        assert!(locale.set("../../invalid").is_err());
        assert_eq!(
            fs::read(directory.path().join(LOCALE_FILE)).unwrap(),
            before
        );
        assert_eq!(
            locale.text("missing catalog entry"),
            "missing catalog entry"
        );
        assert!(!locale
            .format("About {name}", &[("name", "Ork")])
            .contains("{name}"));
    }

    #[cfg(unix)]
    #[test]
    fn locale_file_symlinks_are_not_read_or_followed_during_writes() {
        use std::os::unix::fs::symlink;
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("other");
        fs::write(&target, "pl\n").unwrap();
        symlink(&target, directory.path().join(LOCALE_FILE)).unwrap();
        let mut locale = Locale::new(directory.path().to_owned());
        assert_eq!(locale.tag(), "en");
        locale.set("de").unwrap();
        assert_eq!(fs::read_to_string(target).unwrap(), "pl\n");
    }

    #[test]
    fn preferred_os_languages_resolve_first_supported_locale() {
        assert_eq!(resolve_preferred(["cs-CZ", "pl-PL.UTF-8", "en-US"]), "pl");
        assert_eq!(resolve_preferred(["en-US", "pl-PL"]), "en");
        assert_eq!(resolve_preferred(["C.UTF-8", "pl_PL.UTF-8"]), "pl");
        assert_eq!(resolve_preferred::<[&str; 0], _>([]), "en");
    }

    #[test]
    fn posix_env_honors_language_list_and_lc_all_override() {
        let mut list = Vec::new();
        collect_posix_languages(
            |key| match key {
                "LANGUAGE" => Some("cs:pl:en".into()),
                "LANG" => Some("cs_CZ.UTF-8".into()),
                _ => None,
            },
            &mut list,
        );
        assert_eq!(resolve_preferred(&list), "pl");

        let mut lc_all_c = Vec::new();
        collect_posix_languages(
            |key| match key {
                "LC_ALL" => Some("C.UTF-8".into()),
                "LANGUAGE" => Some("pl:en".into()),
                "LANG" => Some("pl_PL.UTF-8".into()),
                _ => None,
            },
            &mut lc_all_c,
        );
        assert_eq!(resolve_preferred(&lc_all_c), "en");
    }
}
