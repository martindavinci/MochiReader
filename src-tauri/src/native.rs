// SPDX-License-Identifier: GPL-3.0-or-later
//! The Windows calls the app needs and Tauri does not offer.
use crate::state::WindowPlacement;
use std::ffi::c_void;
use std::fmt::Write as _;
use std::io::{self, Read};
use std::mem::size_of;
use std::os::windows::process::CommandExt;
use std::process::Command;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2Controller, ICoreWebView2File, ICoreWebView2Settings3,
    ICoreWebView2WebMessageReceivedEventArgs, ICoreWebView2WebMessageReceivedEventArgs2,
};
use webview2_com::{take_pwstr, WebMessageReceivedEventHandler};
use windows::core::{w, Interface, BOOL, HSTRING, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, RECT};
use windows::Win32::Globalization::{NormalizationD, NormalizeString};
use windows::Win32::Graphics::Dwm::{
    DwmSetWindowAttribute, DWMWA_CAPTION_COLOR, DWMWA_TRANSITIONS_FORCEDISABLED,
};
use windows::Win32::Security::Cryptography::{
    BCryptCreateHash, BCryptDestroyHash, BCryptFinishHash, BCryptHashData, BCRYPT_HASH_HANDLE,
    BCRYPT_SHA256_ALG_HANDLE,
};
use windows::Win32::Storage::FileSystem::GetShortPathNameW;
use windows::Win32::System::LibraryLoader::SetDllDirectoryW;
use windows::Win32::System::Threading::{CreateMutexW, ReleaseMutex, WaitForSingleObject};
use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{
    GetWindowPlacement, SetWindowPlacement, SW_HIDE, SW_SHOWMAXIMIZED, SW_SHOWNORMAL,
    WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
};

const VERBATIM_PREFIX: &str = r"\\?\";
// ShellExecuteW answers with a value above this when it succeeds.
const SHELL_EXECUTE_LAST_ERROR: isize = 32;
// The colour of the page in each theme, as Windows writes it: 0x00BBGGRR.
const CAPTION_LIGHT: u32 = 0x00F7_FAFB;
const CAPTION_DARK: u32 = 0x001A_1C1C;
const BOOT_GATE_NAME: &str = "io.github.martindavinci.mochireader-boot";
const BOOT_GATE_TIMEOUT_MS: u32 = 10_000;
const SHA256_BYTES: usize = 32;
const HASH_READ_BYTES: usize = 64 * 1024;

/// Turns off the fade Windows plays when the window opens, which keeps the text faint for about 270 ms.
pub fn disable_open_animation(hwnd: HWND) -> windows::core::Result<()> {
    let disabled = BOOL::from(true);
    unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_TRANSITIONS_FORCEDISABLED,
            (&raw const disabled).cast::<c_void>(),
            size_of::<BOOL>() as u32,
        )
    }
}

/// The title bar in the colour of the page. Only Windows 11 has this: elsewhere the call fails, and the bar keeps the
/// light or dark of the theme, which is good enough to say nothing about it.
pub fn set_caption_color(hwnd: HWND, dark: bool) {
    let color = if dark { CAPTION_DARK } else { CAPTION_LIGHT };
    let _ = unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_CAPTION_COLOR,
            (&raw const color).cast::<c_void>(),
            size_of::<u32>() as u32,
        )
    };
}

/// Opens the folder of a file with the file selected. Explorer takes the path as one argument of its own making.
pub fn show_in_folder(path: &str) -> Result<(), String> {
    Command::new("explorer.exe")
        .raw_arg(format!(
            "/select,\"{}\"",
            path.trim_start_matches(VERBATIM_PREFIX)
        ))
        .spawn()
        .map(drop)
        .map_err(|error| error.to_string())
}

/// Where the window goes when it is neither maximized nor minimized, and whether it is maximized now.
/// Windows keeps this however the window is showing, which the Tauri calls do not offer.
pub fn window_placement(hwnd: HWND) -> Option<WindowPlacement> {
    let mut placement = WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        ..Default::default()
    };
    unsafe { GetWindowPlacement(hwnd, &raw mut placement) }.ok()?;
    let rect = placement.rcNormalPosition;
    let restores_maximized = placement.flags.0 & WPF_RESTORETOMAXIMIZED.0 != 0;
    Some(WindowPlacement {
        x: rect.left,
        y: rect.top,
        width: rect.right - rect.left,
        height: rect.bottom - rect.top,
        maximized: placement.showCmd == SW_SHOWMAXIMIZED.0 as u32 || restores_maximized,
    })
}

/// Puts a window that is still hidden back where it was, and leaves it hidden. Windows itself moves it onto the
/// screen if it would land off every monitor, as after a monitor was unplugged.
pub fn set_window_placement(hwnd: HWND, placed: WindowPlacement) {
    if placed.width <= 0 || placed.height <= 0 {
        return;
    }
    let placement = WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        showCmd: SW_HIDE.0 as u32,
        rcNormalPosition: RECT {
            left: placed.x,
            top: placed.y,
            right: placed.x + placed.width,
            bottom: placed.y + placed.height,
        },
        ..Default::default()
    };
    let _ = unsafe { SetWindowPlacement(hwnd, &raw const placement) };
}

/// Turns off what WebView2 does as a browser: Ctrl+R or F5 would reload the page and lose every tab, and the
/// right click menu offers the same. Tauri has no option for these. The page still receives the keys.
pub fn disable_browser_features(controller: &ICoreWebView2Controller) -> windows::core::Result<()> {
    unsafe {
        let settings = controller.CoreWebView2()?.Settings()?;
        settings.SetAreDefaultContextMenusEnabled(false)?;
        settings
            .cast::<ICoreWebView2Settings3>()?
            .SetAreBrowserAcceleratorKeysEnabled(false)
    }
}

/// What the page posts with the files dropped on it (`DROP_MESSAGE` of `file-drop.js`). A string, because the handler
/// of wry comes first and fails on any other message, and WebView2 asks no handler after one that failed. Tauri takes
/// the string for a call too, and only writes in the console that it is not one.
const DROP_MESSAGE: &str = "mochi:drop";

/// Gives `on_paths` the paths of the files dropped on the page. The page hands WebView2 the files it got with
/// `chrome.webview.postMessageWithAdditionalObjects`, and only WebView2 knows where they are: a page learns their names.
/// The drop handler of Tauri cannot take them, because over the page the drag goes to windows of the WebView2
/// process, where Windows never asks the handler of the app.
pub fn on_dropped_files(
    controller: &ICoreWebView2Controller,
    origin: &'static str,
    on_paths: impl Fn(Vec<String>) + 'static,
) -> windows::core::Result<()> {
    let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
        // Every message of the page comes here too: this handler fails on none, so none stops here.
        if let Some(paths) = args.and_then(|args| dropped_paths(&args, origin).ok()) {
            if !paths.is_empty() {
                on_paths(paths);
            }
        }
        Ok(())
    }));
    let mut token = 0;
    unsafe {
        controller
            .CoreWebView2()?
            .add_WebMessageReceived(&handler, &raw mut token)
    }
}

/// The paths a message of the page carries, if it is the message of a drop and comes from the app itself.
fn dropped_paths(
    args: &ICoreWebView2WebMessageReceivedEventArgs,
    origin: &str,
) -> windows::core::Result<Vec<String>> {
    let mut source = PWSTR::null();
    let mut message = PWSTR::null();
    unsafe {
        args.Source(&raw mut source)?;
        args.TryGetWebMessageAsString(&raw mut message)?;
    }
    let source = take_pwstr(source);
    let from_app = source == origin || source.starts_with(&format!("{origin}/"));
    if !from_app || take_pwstr(message) != DROP_MESSAGE {
        return Ok(Vec::new());
    }
    let objects = unsafe {
        args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?
            .AdditionalObjects()?
    };
    let mut count = 0;
    unsafe { objects.Count(&raw mut count)? };
    let paths = (0..count)
        .filter_map(|index| {
            let file = unsafe { objects.GetValueAtIndex(index) }
                .ok()?
                .cast::<ICoreWebView2File>()
                .ok()?;
            let mut path = PWSTR::null();
            unsafe { file.Path(&raw mut path) }.ok()?;
            Some(take_pwstr(path))
        })
        .collect();
    Ok(paths)
}

/// Ends the hash however the reading goes.
struct HashHandle(BCRYPT_HASH_HANDLE);

impl Drop for HashHandle {
    fn drop(&mut self) {
        let _ = unsafe { BCryptDestroyHash(self.0) };
    }
}

/// The SHA-256 of everything `reader` holds, in lower case hexadecimal. Windows has it, so the app does not ship it.
pub fn sha256(mut reader: impl Read) -> io::Result<String> {
    let mut handle = BCRYPT_HASH_HANDLE::default();
    unsafe { BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &raw mut handle, None, None, 0) }
        .ok()
        .map_err(io::Error::other)?;
    let handle = HashHandle(handle);
    let mut buffer = vec![0; HASH_READ_BYTES];
    loop {
        let read = reader.read(&mut buffer)?;
        if read == 0 {
            break;
        }
        unsafe { BCryptHashData(handle.0, &buffer[..read], 0) }
            .ok()
            .map_err(io::Error::other)?;
    }
    let mut digest = [0; SHA256_BYTES];
    unsafe { BCryptFinishHash(handle.0, &mut digest, 0) }
        .ok()
        .map_err(io::Error::other)?;
    let mut text = String::with_capacity(SHA256_BYTES * 2);
    for byte in digest {
        let _ = write!(text, "{byte:02x}");
    }
    Ok(text)
}

/// `text` in Unicode normalization form D: "ç" as "c" and its cedilla. What Windows cannot normalize comes back as it was.
pub fn nfd(text: &str) -> String {
    let wide: Vec<u16> = text.encode_utf16().collect();
    if wide.is_empty() {
        return String::new();
    }
    let estimate = unsafe { NormalizeString(NormalizationD, &wide, None) };
    let Ok(capacity) = usize::try_from(estimate) else {
        return text.to_owned();
    };
    let mut out = vec![0u16; capacity.max(1)];
    let written = unsafe { NormalizeString(NormalizationD, &wide, Some(&mut out)) };
    match usize::try_from(written) {
        Ok(length) if length > 0 => String::from_utf16_lossy(&out[..length.min(out.len())]),
        _ => text.to_owned(),
    }
}

/// The path as ASCII, for a library that only reads narrow paths: as it is, or in its short 8.3 form. A `\\?\` path,
/// which is what a canonical path is on Windows, loses that prefix: the library adds `/` to it, and in such a path a
/// `/` is not a separator.
pub fn ascii_path(path: &std::path::Path) -> Option<String> {
    let text = path.to_str()?;
    let text = if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{share}")
    } else {
        text.strip_prefix(r"\\?\").unwrap_or(text).to_owned()
    };
    if text.is_ascii() {
        return Some(text);
    }
    let path = std::path::Path::new(&text);
    let long = HSTRING::from(path.as_os_str());
    let needed = unsafe { GetShortPathNameW(&long, None) };
    let mut short = vec![0u16; usize::try_from(needed).ok()?.max(1)];
    let written = unsafe { GetShortPathNameW(&long, Some(&mut short)) };
    let short =
        String::from_utf16(&short[..usize::try_from(written).ok()?.min(short.len())]).ok()?;
    (written > 0 && short.is_ascii()).then_some(short)
}

/// Lets the libraries of `dir` find the libraries they need beside them.
pub fn add_library_folder(dir: &std::path::Path) -> io::Result<()> {
    unsafe { SetDllDirectoryW(&HSTRING::from(dir.as_os_str())) }.map_err(io::Error::other)
}

/// Opens a URL in the program the system has for it.
pub fn shell_open(url: &str) -> Result<(), String> {
    let target = HSTRING::from(url);
    let result = unsafe { ShellExecuteW(None, w!("open"), &target, None, None, SW_SHOWNORMAL) };
    if result.0 as isize > SHELL_EXECUTE_LAST_ERROR {
        Ok(())
    } else {
        Err(format!(
            "the system could not open it ({})",
            result.0 as isize
        ))
    }
}

/// Lets one process at a time through the start of the app.
///
/// The single instance plugin takes its mutex, then creates the window others send their files to.
/// A process that finds the mutex taken but the window not there yet would carry on as a second app,
/// with its own window: this is what happens when several files are opened at once in Explorer.
/// Hold this until the plugin is set up, and the window is always there.
pub struct BootGate(HANDLE);

impl BootGate {
    /// Waits for the process ahead. Past the limit the start goes on anyway: a stuck process must not
    /// keep the file from opening. `None` means the gate could not be made, and the same goes.
    pub fn acquire() -> Option<Self> {
        let handle = unsafe { CreateMutexW(None, false, &HSTRING::from(BOOT_GATE_NAME)) }.ok()?;
        // An abandoned wait also grants the mutex: the process ahead exited, as a second instance does.
        unsafe { WaitForSingleObject(handle, BOOT_GATE_TIMEOUT_MS) };
        Some(Self(handle))
    }
}

impl Drop for BootGate {
    fn drop(&mut self) {
        unsafe {
            let _ = ReleaseMutex(self.0);
            let _ = CloseHandle(self.0);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LONG_INPUT_BYTES: usize = 1_000_000;

    #[test]
    fn a_narrow_path_has_no_verbatim_prefix() {
        let narrow = |text: &str| ascii_path(std::path::Path::new(text));
        assert_eq!(
            narrow(r"\\?\C:\Users\x\engine").as_deref(),
            Some(r"C:\Users\x\engine")
        );
        assert_eq!(
            narrow(r"\\?\UNC\server\share\engine").as_deref(),
            Some(r"\\server\share\engine")
        );
        assert_eq!(
            narrow(r"C:\Users\x\engine").as_deref(),
            Some(r"C:\Users\x\engine")
        );
    }

    #[test]
    fn nfd_takes_accents_apart() {
        assert_eq!(nfd("ç"), "c\u{327}");
        assert_eq!(nfd("tʃˈao"), "tʃˈao");
        assert_eq!(nfd(""), "");
    }

    #[test]
    fn sha256_matches_the_published_vectors() {
        assert_eq!(
            sha256(&b""[..]).unwrap(),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256(&b"abc"[..]).unwrap(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn sha256_reads_past_its_buffer() {
        assert_eq!(
            sha256(&vec![b'a'; LONG_INPUT_BYTES][..]).unwrap(),
            "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0"
        );
    }
}
