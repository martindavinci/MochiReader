// SPDX-License-Identifier: GPL-3.0-or-later
mod comments;
pub mod convert;
pub mod docs;
pub mod launch;
mod native;
pub mod obsidian;
mod pasted;
pub mod protocol;
mod raw_html;
pub mod render;
pub mod state;
pub mod timing;
pub mod translate;
pub mod tts;
pub mod vault;
mod web;

use docs::{Docs, OpenError, OpenedDoc, PendingPaths};
use launch::{Launch, MeasureOpen};
use pasted::PastedFolder;
use serde_json::{json, Map, Value};
use state::{AppState, Bookmark, Highlight, Recent, Store};
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;
use web::{Fetched, WebError, WebFolder};

const MAIN_WINDOW: &str = "main";
const SPEECH_SETTINGS: &str = "ms-settings:speech";
const PROTOCOL: &str = "mochi";
const OPEN_PATHS_EVENT: &str = "open-paths";
const SHELL_COMMAND_EVENT: &str = "shell-command";
const CLOSING_EVENT: &str = "app-closing";
const TTS_DOWNLOAD_EVENT: &str = "tts-download";
const TRANSLATION_DOWNLOAD_EVENT: &str = "translation-download";
/// Beside the folder of the voices.
const TRANSLATION_FOLDER: &str = "translation";
const LICENSES_ASSET: &str = "licenses.txt";
// A copy with a file of this name beside it is portable: it keeps all it writes in a folder beside it.
const PORTABLE_MARKER: &str = "portable";
const PORTABLE_DATA: &str = "data";
const PORTABLE_WEBVIEW: &str = "webview";
// The page saves what it has when the app closes, but a page that does not answer must not keep the window open.
const CLOSE_SAVE_DEADLINE: Duration = Duration::from_millis(1500);
// Only in the smoke build: the state of a test run stays out of the reader's own.
#[cfg(feature = "smoke")]
const SMOKE_STATE_DIR: &str = "MOCHIREADER_STATE_DIR";
// The file that proves a book reached the app. Its presence fails the smoke test.
#[cfg(feature = "smoke")]
const SMOKE_CANARY_FILE: &str = "canary";
// Only in the smoke build: the flags of the browser in place of those of tauri.conf.json, for tools/listen-test.ps1.
#[cfg(feature = "smoke")]
const SMOKE_BROWSER_ARGS: &str = "MOCHIREADER_BROWSER_ARGS";
const EXTERNAL_SCHEMES: [&str; 3] = ["http", "https", "mailto"];
const SCHEME_END: char = ':';
// If the page never reports its first frame, the window still has to appear.
const FIRST_PAINT_DEADLINE: Duration = Duration::from_secs(5);
const FILETIME_TICKS_PER_MS: f64 = 10_000.0;

/// What this run of the app knows about its own start and about the measure in progress.
struct Session {
    created_ms: f64,
    main_ms: f64,
    measure_file: Option<String>,
    painted: AtomicBool,
    measure_open: Mutex<Option<MeasureOpen>>,
    closing: AtomicBool,
    closed: AtomicBool,
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN_WINDOW)
}

fn show_main_window(app: &AppHandle) -> Option<WebviewWindow> {
    let window = main_window(app)?;
    if app
        .state::<Store>()
        .window()
        .is_some_and(|placed| placed.maximized)
    {
        let _ = window.maximize();
    }
    let _ = window.show();
    Some(window)
}

fn finish_closing(app: &AppHandle) {
    if app.state::<Session>().closed.swap(true, Ordering::SeqCst) {
        return;
    }
    app.state::<Store>().persist();
    if let Some(window) = main_window(app) {
        let _ = window.destroy();
    }
}

/// Keeps the window until the page has saved the position of its tabs, or until the time for that runs out.
fn on_close_requested(window: &tauri::Window) {
    let app = window.app_handle().clone();
    if app.state::<Session>().closing.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(placement) = window.hwnd().ok().and_then(native::window_placement) {
        app.state::<Store>().set_window(placement);
    }
    let _ = app.emit(CLOSING_EVENT, ());
    std::thread::spawn(move || {
        std::thread::sleep(CLOSE_SAVE_DEADLINE);
        finish_closing(&app);
    });
}

#[tauri::command]
async fn open_document(path: String, app: AppHandle) -> Result<OpenedDoc, OpenError> {
    docs::off_the_workers(move || app.state::<Docs>().open(&path)).await
}

#[tauri::command]
async fn file_hash(path: String, app: AppHandle) -> Result<String, OpenError> {
    docs::off_the_workers(move || app.state::<Docs>().file_hash(&path)).await
}

/// When the file of a tab last changed. A file that is gone or a drive that does not answer comes back as an error.
#[tauri::command]
async fn file_modified(path: String) -> Result<f64, OpenError> {
    docs::off_the_workers(move || docs::modified_with(&path, docs::stat_file, docs::OPEN_TIMEOUT))
        .await
}

/// How big the file of a tab is, for its information. A file that is gone or a drive that does not answer is an error.
#[tauri::command]
async fn file_size(path: String) -> Result<u64, OpenError> {
    docs::off_the_workers(move || docs::size_with(&path, docs::file_len, docs::OPEN_TIMEOUT)).await
}

#[tauri::command(async)]
fn state_get(store: State<'_, Store>) -> AppState {
    store.snapshot()
}

#[tauri::command(async)]
fn state_touch_recent(path: String, kind: String, title: String, store: State<'_, Store>) {
    store.touch_recent(&path, &kind, &title, timing::now_unix_ms());
}

/// Makes a file of a text pasted on the recent files, and answers with its path.
#[tauri::command(async)]
fn keep_pasted_text(
    title: String,
    markdown: bool,
    text: String,
    folder: State<'_, PastedFolder>,
) -> Result<String, String> {
    folder
        .keep(&title, markdown, &text)
        .map(|path| path.to_string_lossy().into_owned())
        .map_err(|error| error.to_string())
}

/// Asks an address of the web for what it has: a file comes back as the path it was kept at, a page waits for
/// `take_web_page`.
#[tauri::command]
async fn fetch_web(url: String, app: AppHandle) -> Result<Fetched, WebError> {
    web::off_the_workers(move || app.state::<WebFolder>().fetch(&url)).await
}

/// The bytes of the page `fetch_web` found, once.
#[tauri::command]
fn take_web_page(web: State<'_, WebFolder>) -> tauri::ipc::Response {
    tauri::ipc::Response::new(web.take_page())
}

/// Makes a Markdown file of the text of a page, and answers with its path.
#[tauri::command(async)]
fn keep_web_page(
    title: String,
    text: String,
    web: State<'_, WebFolder>,
) -> Result<String, WebError> {
    web.keep_page(&title, &text)
}

#[tauri::command(async)]
fn state_recent_progress(path: String, chapter: u32, chapters: u32, store: State<'_, Store>) {
    store.set_recent_progress(&path, chapter, chapters);
}

#[tauri::command(async)]
fn state_clear_recents(store: State<'_, Store>) {
    store.set_recents(Vec::new());
}

/// Puts back a list that was cleared by mistake.
#[tauri::command(async)]
fn state_set_recents(recents: Vec<Recent>, store: State<'_, Store>) {
    store.set_recents(recents);
}

#[tauri::command(async)]
fn state_remove_recent(path: String, store: State<'_, Store>) {
    store.remove_recent(&path);
}

/// Separate from `state_get`, which has to answer at once: this one asks the drives.
#[tauri::command]
async fn state_check_recents(app: AppHandle) -> Vec<Recent> {
    let check = move || {
        app.state::<Store>().check_recents(
            |path| Path::new(path).try_exists().ok(),
            state::RECENTS_CHECK_TIMEOUT,
        )
    };
    tauri::async_runtime::spawn_blocking(check)
        .await
        .unwrap_or_default()
}

#[tauri::command(async)]
fn state_save_position(key: String, position: Value, store: State<'_, Store>) {
    store.save_position(&key, position);
}

#[tauri::command(async)]
fn state_get_position(key: String, store: State<'_, Store>) -> Option<Value> {
    store.position(&key)
}

#[tauri::command(async)]
fn state_set_option(name: String, value: Value, store: State<'_, Store>) {
    store.set_option(&name, value);
}

#[tauri::command(async)]
fn state_set_voice(lang: String, voice_id: String, store: State<'_, Store>) {
    store.set_voice(&lang, &voice_id);
}

#[tauri::command(async)]
fn state_get_translation(key: String, store: State<'_, Store>) -> Option<String> {
    store.translation(&key)
}

#[tauri::command(async)]
fn state_set_translation(key: String, main: String, store: State<'_, Store>) {
    store.set_translation(&key, &main);
}

/// Separate from `state_get`, because the page needs them before its first frame, whatever else the state has grown to.
#[tauri::command(async)]
fn state_get_options(store: State<'_, Store>) -> Map<String, Value> {
    store.options()
}

#[tauri::command(async)]
fn state_toggle_bookmark(bookmark: Bookmark, store: State<'_, Store>) -> bool {
    store.toggle_bookmark(bookmark)
}

#[tauri::command(async)]
fn state_bookmark_count(key: String, store: State<'_, Store>) -> usize {
    store.bookmark_count(&key)
}

#[tauri::command(async)]
fn state_move_bookmarks(key: String, path: String, store: State<'_, Store>) {
    store.move_bookmarks(&key, &path);
}

#[tauri::command(async)]
fn state_highlights(key: String, store: State<'_, Store>) -> Vec<Highlight> {
    store.highlights(&key)
}

#[tauri::command(async)]
fn state_save_highlight(highlight: Highlight, store: State<'_, Store>) {
    store.save_highlight(highlight);
}

#[tauri::command(async)]
fn state_remove_highlight(id: String, store: State<'_, Store>) {
    store.remove_highlight(&id);
}

/// Asks where to save a text made by the page, and answers with the path; `None` if the reader changed their mind.
#[tauri::command(async)]
fn save_markdown_as(
    name: String,
    text: String,
    window: WebviewWindow,
) -> Result<Option<String>, String> {
    save_as(&window, &name, ("Markdown", "md"), |path| {
        std::fs::write(path, text).map_err(|error| error.to_string())
    })
}

/// Asks where a file goes and has `write` put it there. `None` if the reader changed their mind.
fn save_as(
    window: &WebviewWindow,
    name: &str,
    (label, extension): (&str, &str),
    write: impl FnOnce(&Path) -> Result<(), String>,
) -> Result<Option<String>, String> {
    let chosen = window
        .dialog()
        .file()
        .set_parent(window)
        .set_file_name(name)
        .add_filter(label, &[extension])
        .blocking_save_file();
    let Some(chosen) = chosen else {
        return Ok(None);
    };
    let path = chosen.into_path().map_err(|error| error.to_string())?;
    write(&path)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

/// Saves the translation of a book as plain text, where the reader says.
#[tauri::command(async)]
fn save_text_as(
    name: String,
    text: String,
    window: WebviewWindow,
) -> Result<Option<String>, String> {
    save_as(&window, &name, ("Text", "txt"), |path| {
        std::fs::write(path, text).map_err(|error| error.to_string())
    })
}

/// Saves a copy of an EPUB the app has opened, where the reader says, with `pages` (by their name in the book) in place
/// of its own and `lang` as its language.
#[tauri::command(async)]
fn save_translated_epub(
    name: String,
    source: String,
    lang: String,
    pages: HashMap<String, String>,
    docs: State<'_, Docs>,
    window: WebviewWindow,
) -> Result<Option<String>, String> {
    let source = docs
        .roots()
        .allows(Path::new(&source))
        .map_err(|status| status.to_string())?;
    save_as(&window, &name, ("EPUB", "epub"), |path| {
        translate::epub::save(&source, path, &lang, &pages).map_err(|error| error.to_string())
    })
}

/// The licenses, as the app carries them. Read only when asked for, and decompressed away from the page.
#[tauri::command(async)]
fn licenses_text(app: AppHandle) -> Result<String, String> {
    let asset = app
        .asset_resolver()
        .get(LICENSES_ASSET.to_string())
        .ok_or("the app carries no licenses")?;
    String::from_utf8(asset.bytes).map_err(|error| error.to_string())
}

/// The page has saved what it had: the window can go.
#[tauri::command(async)]
fn close_ready(app: AppHandle) {
    finish_closing(&app);
}

#[tauri::command]
fn take_pending_paths(pending: State<'_, PendingPaths>) -> Vec<String> {
    pending.take()
}

fn is_external_url(url: &str) -> bool {
    let scheme = url.split_once(SCHEME_END).map_or("", |(scheme, _)| scheme);
    EXTERNAL_SCHEMES
        .iter()
        .any(|known| scheme.eq_ignore_ascii_case(known))
        && !url.chars().any(char::is_control)
}

#[tauri::command(async)]
fn open_external(url: String) -> Result<(), String> {
    if is_external_url(&url) {
        native::shell_open(&url)
    } else {
        Err("only web and mail links open outside the app".to_string())
    }
}

/// Windows, on the page where a voice can be added.
#[tauri::command]
fn open_speech_settings() -> Result<(), String> {
    native::shell_open(SPEECH_SETTINGS)
}

#[tauri::command]
fn show_in_folder(path: String) -> Result<(), String> {
    native::show_in_folder(&path)
}

/// The title bar in the colour of the page, where Windows has such a thing. Older versions just keep their own.
#[tauri::command]
fn window_caption(dark: bool, app: AppHandle) {
    if let Some(hwnd) = app
        .get_webview_window(MAIN_WINDOW)
        .and_then(|window| window.hwnd().ok())
    {
        native::set_caption_color(hwnd, dark);
    }
}

/// `ms`: when the page saw its first frame, in Unix milliseconds.
#[tauri::command]
fn first_paint(ms: f64, app: AppHandle, session: State<'_, Session>) {
    if let Some(window) = show_main_window(&app) {
        let _ = window.set_focus();
    }
    session.painted.store(true, Ordering::SeqCst);
    if let Some(file) = &session.measure_file {
        let report = json!({
            "file": file,
            "mainMs": session.main_ms,
            "paintMs": ms - session.created_ms,
            "shownMs": timing::now_unix_ms() - session.created_ms,
        });
        let _ = writeln!(std::io::stdout(), "{report}");
        app.exit(0);
    }
}

/// The page shows the file of `measure.ps1 -Warm`: adds the time since its launch to the results.
#[tauri::command]
fn measure_open_done(session: State<'_, Session>) -> Result<(), String> {
    let measure = session.measure_open.lock().unwrap().take();
    let Some(MeasureOpen { t0, out, .. }) = measure else {
        return Ok(());
    };
    let elapsed_ms = timing::now_filetime().saturating_sub(t0) as f64 / FILETIME_TICKS_PER_MS;
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(out)
        .and_then(|mut file| writeln!(file, "{elapsed_ms:.1}"))
        .map_err(|error| error.to_string())
}

/// Whoever reads the report must never find half of one. A test asks again and again, so requests can overlap, and they
/// would share one temporary file: they take turns.
#[cfg(any(test, feature = "smoke"))]
fn write_dump(out: &Path, json: &str) -> std::io::Result<()> {
    static WRITES: Mutex<()> = Mutex::new(());
    let _turn = WRITES.lock().unwrap();
    state::write_atomically(out, json.as_bytes())
}

#[cfg(feature = "smoke")]
#[tauri::command(async)]
fn smoke_write_dump(out: String, json: String) -> Result<(), String> {
    write_dump(Path::new(&out), &json).map_err(|error| error.to_string())
}

/// One line of what a test run of the reading heard. Written as it comes, so a run that ends early keeps what it had.
#[cfg(feature = "smoke")]
#[tauri::command(async)]
fn smoke_speech_log(out: String, line: String) -> Result<(), String> {
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(out)
        .and_then(|mut file| writeln!(file, "{line}"))
        .map_err(|error| error.to_string())
}

/// What the scripts of a test book try to call. The CSP must keep them from ever getting here.
#[cfg(feature = "smoke")]
#[tauri::command(async)]
fn smoke_canary() -> Result<(), String> {
    let folder = std::env::var_os(SMOKE_STATE_DIR).ok_or("no folder for the canary")?;
    std::fs::write(Path::new(&folder).join(SMOKE_CANARY_FILE), b"")
        .map_err(|error| error.to_string())
}

/// A second process passed on its command line: this one does what it was asked to.
fn on_second_instance(app: &AppHandle, argv: Vec<String>, cwd: String) {
    let launch = Launch::parse(argv.into_iter().skip(1), Path::new(&cwd));
    let session = app.state::<Session>();
    if let Some(out) = launch.dump_tabs {
        if cfg!(feature = "smoke") {
            let command = json!({ "action": "dump-tabs", "out": out });
            let _ = app.emit(SHELL_COMMAND_EVENT, command);
        }
        return;
    }
    if let Some(panel) = launch.show_panel {
        if cfg!(feature = "smoke") {
            let command = json!({ "action": "show-panel", "panel": panel });
            let _ = app.emit(SHELL_COMMAND_EVENT, command);
        }
        return;
    }
    if launch.speech_test_volume.is_some() || launch.speech_test_log.is_some() {
        if cfg!(feature = "smoke") {
            let command = json!({
                "action": "speech-test",
                "volume": launch.speech_test_volume,
                "log": launch.speech_test_log,
            });
            let _ = app.emit(SHELL_COMMAND_EVENT, command);
        }
        return;
    }
    if let Some(speech) = launch.speech {
        if cfg!(feature = "smoke") {
            let command = json!({ "action": "speech", "command": speech });
            let _ = app.emit(SHELL_COMMAND_EVENT, command);
        }
        return;
    }
    if let Some(measure) = launch.measure_open {
        let command = json!({ "action": "measure-open", "path": measure.path });
        *session.measure_open.lock().unwrap() = Some(measure);
        let _ = app.emit(SHELL_COMMAND_EVENT, command);
    }
    if let Some(paths) = app.state::<PendingPaths>().add(launch.paths) {
        let _ = app.emit(OPEN_PATHS_EVENT, paths);
    }
    // Before the first frame the window is still hidden on purpose: `first_paint` will show it.
    if session.painted.load(Ordering::SeqCst) {
        if let Some(window) = main_window(app) {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
}

fn create_window(app: &mut tauri::App) -> tauri::Result<()> {
    let config = app
        .config()
        .app
        .windows
        .first()
        .cloned()
        .expect("tauri.conf.json declares the window");
    let builder = WebviewWindowBuilder::from_config(app.handle(), &config)?;
    // What WebView2 keeps goes with a portable copy too, and not to the profile of the user.
    let builder = match portable_folder() {
        Some(folder) => builder.data_directory(folder.join(PORTABLE_WEBVIEW)),
        None => builder,
    };
    #[cfg(feature = "smoke")]
    let builder = match std::env::var(SMOKE_BROWSER_ARGS) {
        Ok(flags) => builder.additional_browser_args(&flags),
        Err(_) => builder,
    };
    let window = builder
        .on_navigation(|url| url.origin().ascii_serialization() == protocol::APP_ORIGIN)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()?;
    if let Ok(hwnd) = window.hwnd() {
        let _ = native::disable_open_animation(hwnd);
        if let Some(placed) = app.state::<Store>().window() {
            native::set_window_placement(hwnd, placed);
        }
    }
    let drops = app.handle().clone();
    window.with_webview(move |webview| {
        let controller = webview.controller();
        let _ = native::disable_browser_features(&controller);
        let _ = native::on_dropped_files(&controller, protocol::APP_ORIGIN, move |paths| {
            let _ = drops.emit(OPEN_PATHS_EVENT, paths);
        });
    })?;
    let handle = app.handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_PAINT_DEADLINE);
        if !handle.state::<Session>().painted.load(Ordering::SeqCst) {
            show_main_window(&handle);
        }
    });
    Ok(())
}

/// The folder a portable copy writes to, if the copy in `exe_dir` is portable.
fn portable_folder_in(exe_dir: &std::path::Path) -> Option<std::path::PathBuf> {
    exe_dir
        .join(PORTABLE_MARKER)
        .is_file()
        .then(|| exe_dir.join(PORTABLE_DATA))
}

fn portable_folder() -> Option<std::path::PathBuf> {
    portable_folder_in(std::env::current_exe().ok()?.parent()?)
}

fn state_folder(app: &tauri::App) -> tauri::Result<std::path::PathBuf> {
    #[cfg(feature = "smoke")]
    if let Some(folder) = std::env::var_os(SMOKE_STATE_DIR) {
        return Ok(folder.into());
    }
    match portable_folder() {
        Some(folder) => Ok(folder),
        None => app.path().app_data_dir(),
    }
}

/// Where the downloaded voices go: beside a portable copy, in the local app data otherwise. The engine is among the
/// resources of the app, beside its exe.
fn voice_places(app: &tauri::App) -> tauri::Result<tts::paths::Places> {
    let engine = app.path().resource_dir()?.join(tts::paths::ENGINE);
    #[cfg(feature = "smoke")]
    if let Some(folder) = std::env::var_os(SMOKE_STATE_DIR) {
        let folder = std::path::PathBuf::from(folder);
        return Ok(tts::paths::Places::resolve(Some(&folder), &folder, &engine));
    }
    let local = app.path().app_local_data_dir()?;
    Ok(tts::paths::Places::resolve(
        portable_folder().as_deref(),
        &local,
        &engine,
    ))
}

fn manage_voices(app: &mut tauri::App) -> tauri::Result<()> {
    let catalog =
        tts::catalog::Catalog::embedded().map_err(|error| tauri::Error::Anyhow(error.into()))?;
    let handle = app.handle().clone();
    let emit: tts::download::Emit = std::sync::Arc::new(move |progress| {
        let _ = handle.emit(TTS_DOWNLOAD_EVENT, progress);
    });
    let version = app.package_info().version.to_string();
    let voices = std::sync::Arc::new(tts::manager::Voices::new(
        voice_places(app)?,
        catalog,
        &version,
        emit,
    ));
    let sweeping = std::sync::Arc::clone(&voices);
    std::thread::spawn(move || sweeping.sweep());
    let router = tts::Router::new(std::sync::Arc::clone(&voices));
    app.manage(voices);
    app.manage(std::sync::Arc::new(tts::Service::with(
        std::sync::Arc::new(router),
    )));
    Ok(())
}

fn manage_translation(app: &mut tauri::App) -> tauri::Result<()> {
    let catalog = translate::catalog::Catalog::embedded()
        .map_err(|error| tauri::Error::Anyhow(error.into()))?;
    let places = voice_places(app)?;
    let root = places.voices.parent().map_or_else(
        || places.voices.join(TRANSLATION_FOLDER),
        |parent| parent.join(TRANSLATION_FOLDER),
    );
    let handle = app.handle().clone();
    let emit: tts::download::Emit = std::sync::Arc::new(move |progress| {
        let _ = handle.emit(TRANSLATION_DOWNLOAD_EVENT, progress);
    });
    let version = app.package_info().version.to_string();
    let models = std::sync::Arc::new(translate::models::Models::new(
        root, catalog, &version, emit,
    ));
    let sweeping = std::sync::Arc::clone(&models);
    std::thread::spawn(move || sweeping.sweep());
    app.manage(models);
    Ok(())
}

pub fn run() {
    let created_ms = timing::process_created_unix_ms();
    let main_ms = timing::now_unix_ms() - created_ms;
    let gate = native::BootGate::acquire();

    let args = std::env::args_os()
        .skip(1)
        .map(|arg| arg.to_string_lossy().into_owned());
    let launch = Launch::parse(args, &std::env::current_dir().unwrap_or_default());
    let first_file = launch.paths.first().cloned();

    let docs = Docs::default();
    let roots = docs.roots();
    let pending = PendingPaths::default();
    pending.add(launch.paths);
    let session = Session {
        created_ms,
        main_ms,
        measure_file: first_file.clone().filter(|_| launch.measure),
        painted: AtomicBool::new(false),
        measure_open: Mutex::new(None),
        closing: AtomicBool::new(false),
        closed: AtomicBool::new(false),
    };

    let app = tauri::Builder::default()
        // Must stay the first plugin: a second instance exits inside it.
        .plugin(tauri_plugin_single_instance::init(on_second_instance))
        .plugin(tauri_plugin_dialog::init())
        .manage(docs)
        .manage(pending)
        .manage(session)
        .register_asynchronous_uri_scheme_protocol(PROTOCOL, move |_, request, responder| {
            let roots = roots.clone();
            let path = request.uri().path().to_string();
            tauri::async_runtime::spawn_blocking(move || {
                responder.respond(protocol::respond(&roots, &path));
            });
        })
        .invoke_handler(tauri::generate_handler![
            open_document,
            file_hash,
            take_pending_paths,
            open_external,
            window_caption,
            open_speech_settings,
            show_in_folder,
            first_paint,
            measure_open_done,
            file_modified,
            file_size,
            state_get,
            state_touch_recent,
            keep_pasted_text,
            fetch_web,
            take_web_page,
            keep_web_page,
            state_remove_recent,
            state_recent_progress,
            state_clear_recents,
            state_set_recents,
            state_check_recents,
            state_save_position,
            state_get_position,
            state_set_option,
            state_get_options,
            state_set_voice,
            state_get_translation,
            state_set_translation,
            state_toggle_bookmark,
            state_move_bookmarks,
            state_bookmark_count,
            state_highlights,
            state_save_highlight,
            state_remove_highlight,
            save_markdown_as,
            save_text_as,
            save_translated_epub,
            close_ready,
            licenses_text,
            tts::tts_speak,
            tts::tts_prepare,
            tts::tts_restretch,
            tts::tts_voices,
            tts::tts_catalog,
            tts::tts_download,
            tts::tts_cancel,
            tts::tts_delete,
            tts::tts_sample,
            tts::tts_mixes,
            tts::tts_mix_save,
            tts::tts_mix_delete,
            tts::tts_mix_preview,
            translate::tr_catalog,
            translate::tr_download,
            translate::tr_cancel,
            translate::tr_delete,
            translate::tr_model_file,
            translate::tr_cache_get,
            translate::tr_cache_put,
            translate::tr_cache_sections,
            #[cfg(feature = "smoke")]
            smoke_write_dump,
            #[cfg(feature = "smoke")]
            smoke_canary,
            #[cfg(feature = "smoke")]
            smoke_speech_log,
        ])
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                on_close_requested(window);
            }
        })
        .setup(|app| {
            let folder = state_folder(app)?;
            app.manage(Store::load(&folder, timing::now_unix_ms()));
            app.manage(PastedFolder::inside(&folder));
            app.manage(WebFolder::inside(
                &folder,
                &app.package_info().version.to_string(),
            ));
            manage_voices(app)?;
            manage_translation(app)?;
            Ok(create_window(app)?)
        })
        .build(tauri::generate_context!())
        .expect("the app could not start");
    drop(gate);

    // Not earlier: a second instance has already exited by here, and would have read the file for nothing.
    if let Some(file) = first_file {
        app.state::<Docs>().preload(&file);
    }
    app.run(|_, _| {});
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_copy_is_portable_only_with_the_marker_beside_it() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(super::portable_folder_in(dir.path()), None);
        std::fs::write(dir.path().join(super::PORTABLE_MARKER), b"").unwrap();
        assert_eq!(
            super::portable_folder_in(dir.path()),
            Some(dir.path().join(super::PORTABLE_DATA))
        );
    }

    use super::*;
    use std::sync::Arc;

    const DUMP_BYTES: usize = 256 * 1024;
    const DUMP_WRITES: usize = 40;
    const DUMP_WRITERS: usize = 2;

    #[test]
    fn a_report_of_the_tabs_is_never_read_half_written() {
        let dir = tempfile::tempdir().unwrap();
        let out = dir.path().join("tabs.json");
        let contents: Vec<String> = (0..DUMP_WRITERS)
            .map(|writer| writer.to_string().repeat(DUMP_BYTES))
            .collect();
        write_dump(&out, &contents[0]).unwrap();
        let writing = Arc::new(AtomicBool::new(true));
        let writers: Vec<_> = contents
            .iter()
            .cloned()
            .map(|content| {
                let out = out.clone();
                std::thread::spawn(move || {
                    for _ in 0..DUMP_WRITES {
                        // A reader holding the file can make a write give up: the next one tries again.
                        let _ = write_dump(&out, &content);
                    }
                })
            })
            .collect();
        let watcher = {
            let writing = writing.clone();
            std::thread::spawn(move || {
                for writer in writers {
                    writer.join().unwrap();
                }
                writing.store(false, Ordering::SeqCst);
            })
        };
        while writing.load(Ordering::SeqCst) {
            // A file being replaced can refuse a reader for a moment, which is not half a report.
            if let Ok(text) = std::fs::read_to_string(&out) {
                assert!(contents.contains(&text), "read {} bytes", text.len());
            }
        }
        watcher.join().unwrap();
    }

    #[test]
    fn only_web_and_mail_links_open_outside_the_app() {
        for url in [
            "http://e.org",
            "https://e.org/a?b",
            "HTTPS://E.ORG",
            "mailto:a@e.org",
        ] {
            assert!(is_external_url(url), "{url}");
        }
        for url in [
            "file:///C:/Windows/notepad.exe",
            "C:\\Windows\\notepad.exe",
            "ms-settings:display",
            "javascript:x()",
            "http",
            "",
            "https://e.org/\nx",
        ] {
            assert!(!is_external_url(url), "{url}");
        }
    }
}
