// SPDX-License-Identifier: GPL-3.0-or-later
//! What an address of the web has: a file the app opens, kept in a folder of its own, or a page, which goes to the
//! reader as bytes to make a document from. Nothing here runs unless the reader typed the address.
use crate::native::sha256;
use crate::obsidian::percent_decoded;
use crate::pasted::{keep_text, paths_for};
use crate::tts::download::system_tls;
use crate::vault::is_openable;
use serde::ser::SerializeStruct;
use serde::{Serialize, Serializer};
use std::fs::{self, File};
use std::io::{self, Cursor, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};
use std::time::Duration;
use ureq::http::{header, HeaderMap};
use ureq::ResponseExt;

/// Inside the folder of the state, so a portable copy keeps them beside it.
const FOLDER: &str = "downloaded";
/// One download at a time, so one name is enough: what a run that was killed left is written over by the next.
const PART: &str = "download.part";
const PAGE_EXTENSION: &str = "md";
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
const ANSWER_TIMEOUT: Duration = Duration::from_secs(30);
const MOST_PAGE_BYTES: u64 = 16 * 1024 * 1024;
const MOST_FILE_BYTES: u64 = 1024 * 1024 * 1024;
const CHUNK: usize = 64 * 1024;
const SCHEMES: [&str; 2] = ["http://", "https://"];
const ACCEPT: &str = "text/html,application/xhtml+xml,*/*;q=0.8";
const PAGE_TYPES: [&str; 2] = ["text/html", "application/xhtml+xml"];
/// What a server calls a file it knows nothing about.
const VAGUE_TYPES: [&str; 5] = [
    "",
    "application/octet-stream",
    "binary/octet-stream",
    "application/zip",
    "application/x-zip-compressed",
];
const FILE_TYPES: [(&str, &str); 10] = [
    ("application/pdf", "pdf"),
    ("application/x-pdf", "pdf"),
    ("application/epub+zip", "epub"),
    ("text/markdown", "md"),
    ("text/x-markdown", "md"),
    ("text/plain", "txt"),
    ("application/rtf", "rtf"),
    ("text/rtf", "rtf"),
    (
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "docx",
    ),
    ("application/vnd.oasis.opendocument.text", "odt"),
];
/// How much of an answer tells what it is, when its server does not.
const HEAD_BYTES: u64 = 1024;
const PDF_START: &[u8] = b"%PDF-";
/// The first file of every EPUB, stored as it is after the 30 bytes of a zip entry.
const EPUB_START: &[u8] = b"mimetypeapplication/epub+zip";
const EPUB_START_AT: usize = 30;
const PAGE_STARTS: [&str; 2] = ["<!doctype html", "<html"];

/// What went wrong, as the page reads it: `{ code, status }`.
#[derive(Debug, PartialEq)]
pub enum WebError {
    Address,
    Network,
    /// The server answered, but not with what was asked.
    Status(u16),
    Unsupported,
    TooLarge,
    Disk,
}

impl Serialize for WebError {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let (code, status) = match self {
            Self::Address => ("address", None),
            Self::Network => ("network", None),
            Self::Status(status) => ("status", Some(*status)),
            Self::Unsupported => ("unsupported", None),
            Self::TooLarge => ("tooLarge", None),
            Self::Disk => ("disk", None),
        };
        let mut error = serializer.serialize_struct("WebError", 2)?;
        error.serialize_field("code", code)?;
        error.serialize_field("status", &status)?;
        error.end()
    }
}

#[derive(Debug, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Fetched {
    File {
        path: String,
    },
    /// `url` is where the page was in the end, which its links are relative to.
    Page {
        url: String,
        charset: Option<String>,
    },
}

/// What an answer is, by what its server says and how it starts.
#[derive(Debug, PartialEq)]
enum Content {
    Page,
    File { title: String, extension: String },
    Unknown,
}

pub struct WebFolder {
    folder: PathBuf,
    agent: ureq::Agent,
    turn: Mutex<()>,
    page: Mutex<Vec<u8>>,
}

impl WebFolder {
    pub fn inside(state_folder: &Path, version: &str) -> Self {
        let config = ureq::Agent::config_builder()
            .tls_config(system_tls())
            .user_agent(format!("MochiReader/{version}"))
            .accept(ACCEPT)
            .timeout_connect(Some(CONNECT_TIMEOUT))
            .timeout_recv_response(Some(ANSWER_TIMEOUT))
            .timeout_per_read(Some(ANSWER_TIMEOUT))
            .build();
        Self {
            folder: state_folder.join(FOLDER),
            agent: ureq::Agent::new_with_config(config),
            turn: Mutex::default(),
            page: Mutex::default(),
        }
    }

    pub fn fetch(&self, url: &str) -> Result<Fetched, WebError> {
        let lower = url.to_ascii_lowercase();
        if !SCHEMES.iter().any(|scheme| lower.starts_with(scheme)) {
            return Err(WebError::Address);
        }
        let _turn = self.turn.lock().unwrap_or_else(PoisonError::into_inner);
        let mut response = self.agent.get(url).call().map_err(|error| match error {
            ureq::Error::StatusCode(status) => WebError::Status(status),
            ureq::Error::BadUri(_) | ureq::Error::Http(_) => WebError::Address,
            _ => WebError::Network,
        })?;
        let uri = response.get_uri().clone();
        let total = response.body().content_length();
        let (media_type, charset) = media_type(response.headers());
        let name = file_name(response.headers(), uri.path());
        let mut reader = response.body_mut().as_reader();
        let mut head = Vec::new();
        reader
            .by_ref()
            .take(HEAD_BYTES)
            .read_to_end(&mut head)
            .map_err(|_| WebError::Network)?;
        let content = content_of(&media_type, &name, &head);
        let mut body = Cursor::new(head).chain(reader);
        match content {
            Content::Page => {
                *self.page.lock().unwrap_or_else(PoisonError::into_inner) =
                    page_bytes(&mut body, total)?;
                Ok(Fetched::Page {
                    url: uri.to_string(),
                    charset,
                })
            }
            Content::File { title, extension } => {
                fs::create_dir_all(&self.folder).map_err(|_| WebError::Disk)?;
                let part = self.folder.join(PART);
                let kept = save(&mut body, total, &part)
                    .and_then(|()| self.place(&part, &title, &extension));
                let _ = fs::remove_file(&part);
                kept.map(|path| Fetched::File {
                    path: path.to_string_lossy().into_owned(),
                })
            }
            Content::Unknown => Err(WebError::Unsupported),
        }
    }

    pub fn take_page(&self) -> Vec<u8> {
        std::mem::take(&mut *self.page.lock().unwrap_or_else(PoisonError::into_inner))
    }

    pub fn keep_page(&self, title: &str, text: &str) -> Result<String, WebError> {
        keep_text(&self.folder, title, PAGE_EXTENSION, text)
            .map(|path| path.to_string_lossy().into_owned())
            .map_err(|_| WebError::Disk)
    }

    /// Gives the download its name. The same file asked again is the one already there, with its place and bookmarks.
    fn place(&self, part: &Path, title: &str, extension: &str) -> Result<PathBuf, WebError> {
        let disk = |_: io::Error| WebError::Disk;
        for path in paths_for(&self.folder, title, extension) {
            if !path.try_exists().map_err(disk)? {
                fs::rename(part, &path).map_err(disk)?;
                return Ok(path);
            }
            if same_file(part, &path).unwrap_or(false) {
                return Ok(path);
            }
        }
        unreachable!("the numbers of the copies do not end")
    }
}

/// A server that does not answer holds a thread for a while, and it must not be one of the few async workers.
pub async fn off_the_workers<T: Send + 'static>(
    job: impl FnOnce() -> Result<T, WebError> + Send + 'static,
) -> Result<T, WebError> {
    tauri::async_runtime::spawn_blocking(job)
        .await
        .unwrap_or(Err(WebError::Network))
}

fn same_file(one: &Path, other: &Path) -> io::Result<bool> {
    Ok(fs::metadata(one)?.len() == fs::metadata(other)?.len()
        && sha256(File::open(one)?)? == sha256(File::open(other)?)?)
}

fn page_bytes(body: &mut impl Read, total: Option<u64>) -> Result<Vec<u8>, WebError> {
    let mut bytes = Vec::new();
    body.take(MOST_PAGE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| WebError::Network)?;
    check_length(bytes.len() as u64, total, MOST_PAGE_BYTES)?;
    Ok(bytes)
}

fn save(body: &mut impl Read, total: Option<u64>, part: &Path) -> Result<(), WebError> {
    if total.is_some_and(|total| total > MOST_FILE_BYTES) {
        return Err(WebError::TooLarge);
    }
    let mut file = File::create(part).map_err(|_| WebError::Disk)?;
    let mut buffer = vec![0; CHUNK];
    let mut received = 0u64;
    loop {
        let read = body.read(&mut buffer).map_err(|_| WebError::Network)?;
        if read == 0 {
            break;
        }
        received += read as u64;
        if received > MOST_FILE_BYTES {
            return Err(WebError::TooLarge);
        }
        file.write_all(&buffer[..read])
            .map_err(|_| WebError::Disk)?;
    }
    file.flush().map_err(|_| WebError::Disk)?;
    check_length(received, total, MOST_FILE_BYTES)
}

fn check_length(received: u64, total: Option<u64>, most: u64) -> Result<(), WebError> {
    if received > most {
        Err(WebError::TooLarge)
    } else if total.is_some_and(|total| total != received) {
        // The connection closed before the end.
        Err(WebError::Network)
    } else {
        Ok(())
    }
}

/// The type of an answer, in lower case and empty if it has none, and the encoding it declares.
fn media_type(headers: &HeaderMap) -> (String, Option<String>) {
    let value = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or_default();
    let mut parts = value.split(';');
    let media_type = parts.next().unwrap_or_default().trim().to_ascii_lowercase();
    let charset = parts.find_map(|part| {
        let (name, value) = part.split_once('=')?;
        let value = value.trim().trim_matches(['"', '\'']);
        (name.trim().eq_ignore_ascii_case("charset") && !value.is_empty())
            .then(|| value.to_string())
    });
    (media_type, charset)
}

/// What the server calls the file, or the last part of the address.
fn file_name(headers: &HeaderMap, path: &str) -> String {
    headers
        .get(header::CONTENT_DISPOSITION)
        .and_then(|value| disposition_name(&String::from_utf8_lossy(value.as_bytes())))
        .unwrap_or_else(|| percent_decoded(path.rsplit('/').next().unwrap_or_default()))
}

/// `filename*=UTF-8''a%20b.pdf` before `filename="a b.pdf"`, as the standard asks.
fn disposition_name(value: &str) -> Option<String> {
    let lower = value.to_ascii_lowercase();
    let after = |key: &str| {
        lower
            .find(key)
            .map(|at| value[at + key.len()..].trim_start())
    };
    let extended = after("filename*=").and_then(|rest| {
        let encoded = rest.split(';').next()?.trim().trim_matches('"');
        encoded.splitn(3, '\'').nth(2).map(percent_decoded)
    });
    let plain = || {
        let rest = after("filename=")?;
        let name = match rest.strip_prefix('"') {
            Some(quoted) => quoted.split('"').next()?,
            None => rest.split(';').next()?.trim(),
        };
        Some(name.to_string())
    };
    extended.or_else(plain).filter(|name| !name.is_empty())
}

fn content_of(media_type: &str, name: &str, head: &[u8]) -> Content {
    if PAGE_TYPES.contains(&media_type) {
        return Content::Page;
    }
    if is_openable(Path::new(name)) {
        if let Some((title, extension)) = name.rsplit_once('.') {
            return Content::File {
                title: title.to_string(),
                extension: extension.to_lowercase(),
            };
        }
    }
    let file = |extension: &str| Content::File {
        title: name.to_string(),
        extension: extension.to_string(),
    };
    if let Some((_, extension)) = FILE_TYPES.iter().find(|(known, _)| *known == media_type) {
        return file(extension);
    }
    if !VAGUE_TYPES.contains(&media_type) {
        return Content::Unknown;
    }
    if head.starts_with(PDF_START) {
        return file("pdf");
    }
    if head
        .get(EPUB_START_AT..)
        .is_some_and(|rest| rest.starts_with(EPUB_START))
    {
        return file("epub");
    }
    let start = String::from_utf8_lossy(head).to_lowercase();
    let start = start
        .trim_start_matches(|character: char| character.is_whitespace() || character == '\u{feff}');
    if PAGE_STARTS.iter().any(|known| start.starts_with(known)) {
        Content::Page
    } else {
        Content::Unknown
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    /// Answers one request with each of `answers`, in order, and gives the address to ask.
    fn serve(answers: Vec<(String, Vec<u8>)>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for (head, body) in answers {
                let (mut stream, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(stream.try_clone().unwrap());
                let mut line = String::new();
                while reader.read_line(&mut line).unwrap() > 2 {
                    line.clear();
                }
                let _ = write!(stream, "HTTP/1.1 {head}\r\nConnection: close\r\n\r\n");
                let _ = stream.write_all(&body);
            }
        });
        format!("http://{address}")
    }

    fn ok(media_type: &str, body: &[u8]) -> (String, Vec<u8>) {
        let length = body.len();
        (
            format!("200 OK\r\nContent-Type: {media_type}\r\nContent-Length: {length}"),
            body.to_vec(),
        )
    }

    fn file(title: &str, extension: &str) -> Content {
        Content::File {
            title: title.to_string(),
            extension: extension.to_string(),
        }
    }

    #[test]
    fn what_an_answer_is_comes_from_its_type_its_name_and_its_start() {
        let epub = [&[0u8; EPUB_START_AT][..], EPUB_START].concat();
        for (media_type, name, head, expected) in [
            ("text/html", "README.md", &b""[..], Content::Page),
            ("text/plain", "README.md", b"", file("README", "md")),
            (
                "application/pdf",
                "2401.12345",
                b"",
                file("2401.12345", "pdf"),
            ),
            (
                "application/octet-stream",
                "A.b.EPUB",
                b"",
                file("A.b", "epub"),
            ),
            ("", "get", b"%PDF-1.7", file("get", "pdf")),
            ("application/zip", "get", &epub, file("get", "epub")),
            ("", "", b"\xEF\xBB\xBF\n<!DOCTYPE HTML>", Content::Page),
            ("image/png", "a.png", b"", Content::Unknown),
            ("application/octet-stream", "a.exe", b"MZ", Content::Unknown),
        ] {
            assert_eq!(
                content_of(media_type, name, head),
                expected,
                "{media_type} {name}"
            );
        }
    }

    #[test]
    fn the_name_a_server_gives_is_read_in_both_its_forms() {
        for (value, name) in [
            ("attachment; filename=\"a; b.pdf\"", Some("a; b.pdf")),
            ("attachment; filename=a.pdf; size=3", Some("a.pdf")),
            (
                "attachment; filename=\"x.pdf\"; filename*=UTF-8''perch%C3%A9.pdf",
                Some("perché.pdf"),
            ),
            ("inline", None),
            ("attachment; filename=\"\"", None),
        ] {
            assert_eq!(disposition_name(value).as_deref(), name, "{value}");
        }
    }

    #[test]
    fn a_file_is_kept_once_and_another_one_of_its_name_beside_it() {
        let dir = tempfile::tempdir().unwrap();
        let web = WebFolder::inside(dir.path(), "test");
        let address = serve(vec![
            ok("text/plain", b"one"),
            ok("text/plain", b"one"),
            ok("text/plain", b"two"),
        ]);
        let url = format!("{address}/books/My%20notes.txt?x=1");
        let path = |name: &str| Fetched::File {
            path: dir
                .path()
                .join(FOLDER)
                .join(name)
                .to_string_lossy()
                .into_owned(),
        };
        assert_eq!(web.fetch(&url), Ok(path("My notes.txt")));
        assert_eq!(web.fetch(&url), Ok(path("My notes.txt")));
        assert_eq!(web.fetch(&url), Ok(path("My notes (2).txt")));
        assert!(!dir.path().join(FOLDER).join(PART).exists());
    }

    #[test]
    fn a_page_is_handed_over_with_the_address_it_ended_at() {
        let dir = tempfile::tempdir().unwrap();
        let web = WebFolder::inside(dir.path(), "test");
        let address = serve(vec![
            (
                "302 Found\r\nLocation: /end/page\r\nContent-Length: 0".into(),
                Vec::new(),
            ),
            ok("text/html; charset=\"ISO-8859-1\"", b"<p>caff\xe8"),
        ]);
        assert_eq!(
            web.fetch(&format!("{address}/start")),
            Ok(Fetched::Page {
                url: format!("{address}/end/page"),
                charset: Some("ISO-8859-1".into()),
            })
        );
        assert_eq!(web.take_page(), b"<p>caff\xe8");
        assert!(web.take_page().is_empty());
        let kept = web.keep_page("A: page", "# A").unwrap();
        assert_eq!(fs::read_to_string(kept).unwrap(), "# A");
    }

    #[test]
    fn a_refusal_a_cut_download_and_a_strange_address_leave_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let web = WebFolder::inside(dir.path(), "test");
        let address = serve(vec![
            ("404 Not Found\r\nContent-Length: 0".into(), Vec::new()),
            (
                "200 OK\r\nContent-Type: application/pdf\r\nContent-Length: 9999".into(),
                [b"%PDF-1.7".to_vec(), vec![0; 3 * HEAD_BYTES as usize]].concat(),
            ),
        ]);
        assert_eq!(web.fetch(&address), Err(WebError::Status(404)));
        assert_eq!(web.fetch(&address), Err(WebError::Network));
        assert_eq!(web.fetch("file:///C:/a.pdf"), Err(WebError::Address));
        assert_eq!(fs::read_dir(dir.path().join(FOLDER)).unwrap().count(), 0);
    }
}
