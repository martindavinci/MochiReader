<p align="center">
  <img src="app/assets/mochi-256.png" width="160" height="160" alt="MochiReader">
</p>

<h1 align="center">MochiReader</h1>

<p align="center">A calm Windows reader for Markdown, EPUB and PDF, which can read aloud with the voices of Windows or with natural voices you download once, and translate books. Offline by default.</p>

<p align="center">
  <a href="https://github.com/martindavinci/MochiReader/actions/workflows/ci.yml"><img src="https://github.com/martindavinci/MochiReader/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/martindavinci/MochiReader/releases/latest"><img src="https://img.shields.io/github/v/release/martindavinci/MochiReader" alt="Latest release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/github/license/martindavinci/MochiReader" alt="License: GPL-3.0-or-later"></a>
  <img src="https://img.shields.io/badge/platform-Windows%2010%20%7C%2011-0078D6" alt="Platform: Windows 10 | 11">
</p>

<p align="center">
  <img src="docs/screenshots/home.png" width="720" alt="The home page of MochiReader on first run: the mascot, an Open a file button and the keys worth knowing">
</p>

Double-click a file and read it, or have it read aloud. What you read never leaves your computer.

## Features

- Opens `.md`, `.markdown` and `.epub` files in tabs, and reopens each one where you stopped. The recent files show the chapter a book was left at.
- Opens PDF files as books: their text flows like an EPUB's, with chapters from the PDF's own table of contents and its figures. Scanned PDFs and PDFs with a password are not read.
- Reads aloud text (`.txt`), Word (`.docx`), OpenDocument (`.odt`) and RTF (`.rtf`) documents: their text in order, with their headings, list items and table rows.
- Reads aloud with the Windows voices, or with natural voices that work offline once downloaded, sentence by sentence, highlighting the sentence and following it down the page. It goes on with the window minimised.
- Marks the word being said, for the downloaded voices and for the Windows voices that tell their words. It can be turned off in Options.
- The downloaded voices read from 0.5× to 4× without changing their pitch, and a new speed or volume reaches the sentence being read instead of starting it again.
- The downloaded voices can sound natural, warm, clear, soft, like a radio or quiet for the night, and every sentence comes at the same loudness; or they keep their original sound untouched. The sound is chosen and heard in Options.
- Skips what sounds wrong when spoken: link addresses, source citations and frontmatter.
- Remembers the last voice used for each language.
- Books show their chapter, page and progress. A chapter reads as one long scroll by default, with the next one offered at its foot; pages, with arrows to turn them, are in Options. Previous chapter, at the foot too, goes back to the end of the chapter before.
- Can stop reading at the end of each chapter, if you turn it on in Options; Resume goes on with the next one. A sleep timer in the reading bar pauses the voice after some minutes, or at the end of the chapter.
- Finds words in a document or a whole book, whatever their capitals and accents, with the results listed by chapter. In a translated book it searches the language shown.
- Ctrl+V on the recent files makes a document of the text you copied, ready to open or be read aloud.
- Opens an address of the web: a file it can read is downloaded, and a page becomes a document with its text, under the title of the page.
- Table of contents, bookmarks with undo, and recent files, each a click away beside the tabs. The bookmark button lists the bookmarks of the document being read and adds one where you are.
- Highlights in four colours, each with a note, in documents and books. They can be exported as a Markdown file.
- EPUB books that come with a recording are read by it, marking the text as it goes.
- The font, the line spacing and the alignment of the text can be chosen, for documents and books alike.
- The text runs at its usual width, or wider for a large screen; a translation side by side gets twice the room.
- Light and dark themes, or the one Windows uses. Nine languages: English, Italian, German, Spanish, French, Portuguese (Brazil), Japanese, Korean and Simplified Chinese. Every action has a key, and F1 lists them.
- The speed and the volume of the voice from the reading bar, kept between sessions.
- Translates books and documents offline with the models of Firefox Translations: EPUB and PDF, Markdown, text, Word, OpenDocument and RTF. Original | Translated at the top of a book, or in the corner of a document, chooses the language shown and read aloud; the voice never mixes the two, and waits for a chapter not translated yet. In Options a translated book shows one language at a time, both side by side, or each paragraph followed by its translation. The chapter on screen comes first, then the rest of the book in the background, kept on disk. Places and bookmarks stay the same with or without the translation. The button beside Original | Translated saves the translation of a book as an EPUB, Markdown or text file.

<p align="center">
  <img src="docs/screenshots/reading-aloud.png" width="49%" alt="A Markdown note being read aloud, with the sentence highlighted and the reading bar at the bottom" valign="top">
  &nbsp;
  <img src="docs/screenshots/book-dark.png" width="49%" alt="An EPUB book read aloud in the dark theme, with its chapter, its progress and the Original | Translated switch" valign="top">
</p>

<p align="center">
  <img src="docs/screenshots/book-translated.png" width="49%" alt="A book translated into Italian, the original and the translation side by side, read aloud in Italian" valign="top">
  &nbsp;
  <img src="docs/screenshots/options-dark.png" width="49%" alt="The Options panel in the dark theme, with the view of books, the layout of translated books and the translation models" valign="top">
</p>

## Install

Download `MochiReader_<version>_x64-setup.exe` from the [releases](https://github.com/martindavinci/MochiReader/releases) page and run it. It installs for the current user, so it does not ask for administrator rights. If WebView2 is missing, the installer downloads it.

For a copy that leaves nothing on the computer, download `MochiReader-<version>-windows-x64-portable.zip` instead, extract it anywhere you can write to, and run `MochiReader.exe`. Its settings, bookmarks and positions stay in the `data` folder beside it. It does not register itself for `.md` and `.epub` files.

The installer is not signed, so Windows SmartScreen may warn you. Choose "More info", then "Run anyway".

### Make it the default app

The installer registers MochiReader for `.md`, `.markdown` and `.epub`. Windows may still ask you to confirm: right-click a file, choose "Open with", then "Choose another app", select MochiReader and tick "Always use this app". For PDF, `.txt`, `.docx`, `.odt` and `.rtf` files the installer only lists MochiReader under "Open with", without making it their default app.

### Add a voice

MochiReader reads with the voices installed in Windows, and never sends text anywhere. To add one, open Settings, Time & Language, Speech, and choose "Add voices". If the app tells you a language has no voice, it also explains what to do.

For more natural voices, open Options with Ctrl+, and choose "Manage voices…". Each voice is about 60 MB, Serena HD about 115 MB; the engine that makes them speak comes with the app. Press the play button of a voice to hear a sample first. A voice you download becomes the voice of its language, unless you already chose one. English, Italian, German, Spanish, French and Portuguese have voices there; Japanese, Korean and Chinese have none yet with a license that allows it, so the Windows voices read them.

The voices are kept in `%LOCALAPPDATA%\io.github.martindavinci.mochireader\voices`; a portable copy keeps them in its `data` folder. The voice engine, ONNX Runtime and eSpeak NG, is in the `engine` folder of the app.

### Translate a book or a document

Press Translated at the top of a book, or in the top corner of a document. The first time, MochiReader offers the model of that pair of languages, about 35 MB, from Mozilla's Firefox Translations (MPL-2.0); a pair without a model of its own goes through English, with two. The models and the translated chapters are kept in `%LOCALAPPDATA%\io.github.martindavinci.mochireader\translation`, and Options lists the models with a way to remove them, or to update one when the app brings a newer model (the books then translate again with it).

The language to translate into is the language of the app unless you choose another in Options, where you also choose how a translated book looks. Books with a fixed layout are not translated. A document that does not say its language (a Markdown file can, with `lang` in its front matter) is translated when its text is in English or Italian, the languages the app recognises.

## Privacy

MochiReader sends nothing about you or what you read. It connects to the internet only when you ask it to open an address, to download a voice, or to play the sample of one, from [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices) on Hugging Face, at a fixed revision, or to download a translation model from Mozilla's servers. Translating happens entirely on your computer.

Every file is checked against the SHA-256 the app carries before it is used. Opening the voice manager connects to nothing. Reading aloud happens entirely on your computer.

A text you paste on the recent files is kept as a file in `%APPDATA%\io.github.martindavinci.mochireader\pasted` (in the `data` folder of a portable copy). Removing it from the list leaves the file there.

Opening an address asks only the site it names, without running the scripts of the page or loading its pictures. The site sees the request as it would from a browser, named `MochiReader`. What it gives is kept in the `downloaded` folder, beside `pasted`.

## Keyboard

| Keys | Action |
| --- | --- |
| `Ctrl+O` | Open a file |
| `Ctrl+L` | Open from URL |
| `Ctrl+W` / `Ctrl+Tab` | Close the tab / next tab |
| `F5` or `Ctrl+Shift+S` | Read aloud |
| `Space` | Pause and resume, while reading |
| `Left` / `Right` | Previous / next sentence, while reading |
| `Shift+Left` / `Shift+Right` | Previous / next block |
| `Ctrl+Left` / `Ctrl+Right` | Previous / next section |
| `+` / `-` | Read faster / slower |
| `Ctrl++` / `Ctrl+-` | Bigger / smaller text |
| `Ctrl+D` | Add or remove a bookmark |
| `Ctrl+B` / `Ctrl+T` / `Ctrl+R` | Bookmarks / table of contents / recent files |
| `Ctrl+H` | Highlight the selected text, or show the highlights |
| `Ctrl+F` | Find words |
| `F3` / `Shift+F3` | Next / previous result |
| `Ctrl+V` | Add the copied text to the recent files, on the home page or in their panel |
| `Ctrl+,` | Options |
| `F1` | All the shortcuts |

## Build from source

You need Rust 1.90 or later and Node 24. `npm ci` also brings `tauri-cli` 2.12.3, already compiled.

```
npm ci
npx tauri build
```

The installer lands in `src-tauri/target/release/bundle/nsis/`.

## Release

1. Set the same version in `package.json`, `src-tauri/Cargo.toml` and `src-tauri/tauri.conf.json`, and add it to `CHANGELOG.md`.
2. Commit, then push a tag named `v<version>`.

GitHub Actions runs the tests, builds the installer and creates a draft release with it. Publish the draft when you are happy with it.

The release workflow first builds the voice engine with `.github/workflows/engine.yml`: eSpeak NG from its source, with the dictionaries of the languages that have voices, and ONNX Runtime as Microsoft publishes it. It puts the engine in `src-tauri/engine`, builds with `npx tauri build --config src-tauri/tauri.engine.conf.json`, and adds the source of eSpeak NG to the release beside the installer. A plain `npx tauri build` makes an installer without the engine, whose voice manager says so. `node tools/piper-catalog.mjs --write` fills in the files of the voices listed in `app/speech/voices.json`.

## License

GPL-3.0-or-later, see [LICENSE](LICENSE). The name "MochiReader", the name "Martin DaVinci" and the MochiReader logo and mascot are not licensed as trademarks: a modified version you distribute needs a different name and a different icon, see [TRADEMARKS.md](TRADEMARKS.md).

The licenses of MochiReader and of everything distributed with it are in [app/licenses.txt](app/licenses.txt). In the app, open Options with Ctrl+, and choose "Licenses and source code". The installer also puts the same text in `licenses.txt`, in the folder where it installs the app.
