// SPDX-License-Identifier: GPL-3.0-or-later
//! A copy of an EPUB in another language: its translated pages in place of the original ones, and everything else
//! (pictures, styles, fonts, contents) as the book has it.
use std::collections::HashMap;
use std::io::{self, Cursor, Read, Write};
use std::path::Path;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipArchive, ZipWriter};

const CONTAINER: &str = "META-INF/container.xml";
/// A book with this file can have fonts scrambled with its identifier, which then has to stay the same.
const ENCRYPTION: &str = "META-INF/encryption.xml";
const PACKAGE_PATH: &str = "full-path";
const LANGUAGE: &str = "dc:language";
const IDENTIFIER: &str = "dc:identifier";
const UNIQUE_IDENTIFIER: &str = "unique-identifier";
const ID: &str = "id";

pub fn save(
    source: &Path,
    dest: &Path,
    lang: &str,
    pages: &HashMap<String, String>,
) -> io::Result<()> {
    if same_place(source, dest) {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "the translation cannot take the place of the book it was made from",
        ));
    }
    let book = std::fs::read(source)?;
    let copy = translated(&book, lang, pages)?;
    crate::state::write_atomically(dest, &copy)
}

fn same_place(one: &Path, other: &Path) -> bool {
    match (one.canonicalize(), other.canonicalize()) {
        (Ok(one), Ok(other)) => one == other,
        _ => false,
    }
}

fn translated(book: &[u8], lang: &str, pages: &HashMap<String, String>) -> io::Result<Vec<u8>> {
    let mut archive = ZipArchive::new(Cursor::new(book))?;
    let package = text_of(&mut archive, CONTAINER)
        .ok()
        .and_then(|container| attribute(&container, PACKAGE_PATH).map(str::to_string));
    let keeps_identifier = archive.index_for_name(ENCRYPTION).is_some();
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let options = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    // In the order of the book: its first file says what it is, and has to stay the first and as it is.
    for index in 0..archive.len() {
        let name = archive.by_index_raw(index)?.name()?.into_owned();
        let changed = if let Some(page) = pages.get(&name) {
            Some(page.clone())
        } else if package.as_deref() == Some(&name) {
            // A package in an encoding of its own stays as it is: the book still reads.
            text_of(&mut archive, &name)
                .ok()
                .map(|text| package_in(&text, lang, keeps_identifier))
        } else {
            None
        };
        match changed {
            Some(text) => {
                writer.start_file(name, options)?;
                writer.write_all(text.as_bytes())?;
            }
            None => writer.raw_copy_file(archive.by_index_raw(index)?)?,
        }
    }
    Ok(writer.finish()?.into_inner())
}

fn text_of(archive: &mut ZipArchive<Cursor<&[u8]>>, name: &str) -> io::Result<String> {
    let mut text = String::new();
    archive.by_name(name)?.read_to_string(&mut text)?;
    Ok(text)
}

/// The package of the book, saying its new language. The translation is a book of its own, with its own identifier, or
/// it would share the place and the bookmarks of the original.
fn package_in(package: &str, lang: &str, keeps_identifier: bool) -> String {
    let package = with_text(package, LANGUAGE, |_| true, |_| lang.to_string());
    if keeps_identifier {
        return package;
    }
    let Some(unique) = attribute(&package, UNIQUE_IDENTIFIER).map(str::to_string) else {
        return package;
    };
    with_text(
        &package,
        IDENTIFIER,
        |tag| attribute(tag, ID) == Some(unique.as_str()),
        |identifier| format!("{}-{lang}", identifier.trim()),
    )
}

/// `xml` with the text of its first `element` that is `wanted`, by its opening tag, changed.
fn with_text(
    xml: &str,
    element: &str,
    wanted: impl Fn(&str) -> bool,
    change: impl Fn(&str) -> String,
) -> String {
    let opening = format!("<{element}");
    let closing = format!("</{element}");
    for (start, _) in xml.match_indices(&opening) {
        let Some(tag_end) = xml[start..].find('>').map(|at| start + at) else {
            break;
        };
        let tag = &xml[start..tag_end];
        let named = tag[opening.len()..]
            .chars()
            .next()
            .is_none_or(char::is_whitespace);
        if !named || !wanted(tag) {
            continue;
        }
        let Some(end) = xml[tag_end..].find(&closing).map(|at| tag_end + at) else {
            break;
        };
        let text = change(&xml[tag_end + 1..end]);
        return format!("{}{text}{}", &xml[..=tag_end], &xml[end..]);
    }
    xml.to_string()
}

/// The value of the first attribute of this name in `xml`.
fn attribute<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    xml.match_indices(name).find_map(|(at, _)| {
        if !xml[..at].ends_with(char::is_whitespace) {
            return None;
        }
        let value = xml[at + name.len()..]
            .trim_start()
            .strip_prefix('=')?
            .trim_start();
        let quote = value.chars().next().filter(|c| matches!(c, '"' | '\''))?;
        value[1..].split(quote).next()
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PACKAGE: &str = "<package unique-identifier=\"book\"><metadata>\
        <dc:identifier id=\"isbn\">1</dc:identifier>\
        <dc:identifier id='book'> urn:x </dc:identifier>\
        <dc:language id=\"l\">en</dc:language></metadata></package>";

    fn book(extra: &[(&str, &str)]) -> Vec<u8> {
        let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
        let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let files = [
            ("mimetype", "application/epub+zip"),
            (
                CONTAINER,
                "<rootfiles><rootfile full-path=\"OPS/a.opf\"/></rootfiles>",
            ),
            ("OPS/a.opf", PACKAGE),
            ("OPS/one.xhtml", "<p>One</p>"),
            ("OPS/two.xhtml", "<p>Two</p>"),
        ];
        for (name, text) in files.iter().chain(extra) {
            writer.start_file(*name, stored).unwrap();
            writer.write_all(text.as_bytes()).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    fn read(bytes: &[u8], name: &str) -> String {
        text_of(&mut ZipArchive::new(Cursor::new(bytes)).unwrap(), name).unwrap()
    }

    fn pages() -> HashMap<String, String> {
        HashMap::from([("OPS/one.xhtml".to_string(), "<p>Uno, è</p>".to_string())])
    }

    #[test]
    fn the_translated_pages_take_the_place_of_their_own_and_the_rest_stays() {
        let copy = translated(&book(&[]), "it", &pages()).unwrap();
        assert_eq!(read(&copy, "OPS/one.xhtml"), "<p>Uno, è</p>");
        assert_eq!(read(&copy, "OPS/two.xhtml"), "<p>Two</p>");
        let package = read(&copy, "OPS/a.opf");
        assert!(package.contains("<dc:language id=\"l\">it</dc:language>"));
        assert!(package.contains("<dc:identifier id='book'>urn:x-it</dc:identifier>"));
        assert!(package.contains("<dc:identifier id=\"isbn\">1</dc:identifier>"));
        // What tells a file is an EPUB: its first entry, not compressed.
        assert_eq!(&copy[30..58], b"mimetypeapplication/epub+zip");
    }

    #[test]
    fn a_book_with_scrambled_fonts_keeps_its_identifier() {
        let copy = translated(&book(&[(ENCRYPTION, "<encryption/>")]), "it", &pages()).unwrap();
        let package = read(&copy, "OPS/a.opf");
        assert!(package.contains("> urn:x <"), "{package}");
        assert!(package.contains(">it</dc:language>"));
    }

    #[test]
    fn the_translation_never_takes_the_place_of_its_book() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("a.epub");
        std::fs::write(&source, book(&[])).unwrap();
        assert!(save(&source, &source, "it", &pages()).is_err());
        assert_eq!(std::fs::read(&source).unwrap(), book(&[]));
        let dest = dir.path().join("b.epub");
        save(&source, &dest, "it", &pages()).unwrap();
        assert_eq!(
            read(&std::fs::read(&dest).unwrap(), "OPS/one.xhtml"),
            "<p>Uno, è</p>"
        );
    }
}
