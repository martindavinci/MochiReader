// SPDX-License-Identifier: GPL-3.0-or-later
//! Text pasted on the list of the recent files: each one becomes a file of its own, which then opens like any other.
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};

/// Inside the folder of the state, so a portable copy keeps them beside it.
const FOLDER: &str = "pasted";
const MARKDOWN_EXTENSION: &str = "md";
const TEXT_EXTENSION: &str = "txt";
const UNNAMED: &str = "text";
const MOST_NAME_CHARS: usize = 80;
const FORBIDDEN: [char; 9] = ['<', '>', ':', '"', '/', '\\', '|', '?', '*'];
// Names Windows keeps for devices, whatever comes after a dot.
const DEVICES: [&str; 4] = ["con", "prn", "aux", "nul"];
const NUMBERED_DEVICES: [&str; 2] = ["com", "lpt"];

/// Where the pasted texts go.
pub struct PastedFolder(PathBuf);

impl PastedFolder {
    pub fn inside(state_folder: &Path) -> Self {
        Self(state_folder.join(FOLDER))
    }

    /// Writes the text in a file named after `title`. The same text pasted again gives the file it already has, and
    /// another text with the same title gets a number.
    pub fn keep(&self, title: &str, markdown: bool, text: &str) -> io::Result<PathBuf> {
        let extension = if markdown {
            MARKDOWN_EXTENSION
        } else {
            TEXT_EXTENSION
        };
        keep_text(&self.0, title, extension, text)
    }
}

/// Writes `text` in a file of `folder` named after `title`, unless one of that name already has it.
pub fn keep_text(folder: &Path, title: &str, extension: &str, text: &str) -> io::Result<PathBuf> {
    fs::create_dir_all(folder)?;
    for path in paths_for(folder, title, extension) {
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                let written = file.write_all(text.as_bytes());
                drop(file);
                if let Err(error) = written {
                    // Half a text is not what was asked for.
                    let _ = fs::remove_file(&path);
                    return Err(error);
                }
                return Ok(path);
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => {
                if fs::read(&path).is_ok_and(|kept| kept == text.as_bytes()) {
                    return Ok(path);
                }
            }
            Err(error) => return Err(error),
        }
    }
    unreachable!("the numbers of the copies do not end")
}

/// The files a document with this title can go to, in the order to try them: its own name, then the numbered ones.
pub fn paths_for<'a>(
    folder: &'a Path,
    title: &str,
    extension: &'a str,
) -> impl Iterator<Item = PathBuf> + 'a {
    let stem = file_stem(title);
    (1usize..).map(move |copy| {
        folder.join(if copy == 1 {
            format!("{stem}.{extension}")
        } else {
            format!("{stem} ({copy}).{extension}")
        })
    })
}

fn is_device(stem: &str) -> bool {
    let first = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .trim_end()
        .to_lowercase();
    DEVICES.contains(&first.as_str())
        || NUMBERED_DEVICES.iter().any(|device| {
            first.strip_prefix(device).is_some_and(|rest| {
                let mut number = rest.chars();
                matches!(number.next(), Some('1'..='9' | '¹' | '²' | '³'))
                    && number.next().is_none()
            })
        })
}

/// A name Windows takes for a file, and that stays in its folder.
fn file_stem(title: &str) -> String {
    let allowed: String = title
        .chars()
        .map(|character| {
            if character.is_control() || FORBIDDEN.contains(&character) {
                ' '
            } else {
                character
            }
        })
        .collect();
    let words = allowed.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut: String = words.chars().take(MOST_NAME_CHARS).collect();
    // Windows drops the dots and the spaces at the end of a name.
    let stem = cut
        .trim_end_matches(|character: char| character == '.' || character.is_whitespace())
        .trim_start();
    if stem.is_empty() {
        UNNAMED.to_string()
    } else if is_device(stem) {
        format!("_{stem}")
    } else {
        stem.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name_of(path: &Path) -> String {
        path.file_name().unwrap().to_string_lossy().into_owned()
    }

    #[test]
    fn a_title_becomes_a_name_windows_takes() {
        for (title, stem) in [
            ("Chapter one", "Chapter one"),
            ("What? A: \"b\" / c\\d", "What A b c d"),
            ("..\\..\\evil", ".. .. evil"),
            ("The end...", "The end"),
            ("tab\tand\nline", "tab and line"),
            ("  ", UNNAMED),
            ("...", UNNAMED),
            ("con", "_con"),
            ("NUL.notes", "_NUL.notes"),
            ("com1", "_com1"),
            ("Come", "Come"),
            ("Perché è così", "Perché è così"),
        ] {
            assert_eq!(file_stem(title), stem, "{title}");
        }
        assert_eq!(file_stem(&"è".repeat(300)).chars().count(), MOST_NAME_CHARS);
    }

    #[test]
    fn each_text_gets_a_file_and_the_same_text_keeps_its_own() {
        let dir = std::env::temp_dir().join(format!("mochi-pasted-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let pasted = PastedFolder::inside(&dir);
        let first = pasted.keep("A note", false, "One, è.").unwrap();
        assert_eq!(first, dir.join(FOLDER).join("A note.txt"));
        assert_eq!(fs::read_to_string(&first).unwrap(), "One, è.");
        assert_eq!(pasted.keep("A note", false, "One, è.").unwrap(), first);
        let second = pasted.keep("A note", false, "Two.").unwrap();
        assert_eq!(name_of(&second), "A note (2).txt");
        assert_eq!(pasted.keep("A note", false, "Two.").unwrap(), second);
        let marked = pasted.keep("A note", true, "# Two").unwrap();
        assert_eq!(name_of(&marked), "A note.md");
        assert_eq!(fs::read_to_string(&first).unwrap(), "One, è.");
        fs::remove_dir_all(&dir).unwrap();
    }
}
