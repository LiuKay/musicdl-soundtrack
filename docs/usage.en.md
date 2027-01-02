# Usage and development guide

## Album search

In Explore, choose “专辑” (Albums) and enter an album title or artist. The album catalogue uses Migu independently of your song source selection. Choose “加载更多专辑” to load another page. Date sorting applies to the albums already loaded. [See the search view](album-search.png)

Open a cover to see release details, liner notes when available and the track list. Complete disc and track numbers determine the order. Otherwise, the list keeps the provider’s order. A warning appears if the returned count differs from the catalogue total. The back button restores the previous cover and scroll position.

Underlined album names in song results open the release. On narrow screens the link appears below the song title. Migu must report a single matching album. For digital releases, the track list must also contain the original recording. Browsing preserves playback and song selections. [See album details](album-playback.png)

- **Play album** (“播放专辑”) replaces the queue, turns off shuffle and repeat-one, and follows disc order. Click a title to start there. Tracks without recording IDs remain visible outside the queue. If a recording cannot be matched, only a labeled preview is available, or playback fails, the app shows the reason. Album playback moves on automatically. A failed manual selection stays selected for retry.
- **Local playback** checks the Migu recording ID and file version, including copies from other releases. The catalogue specifies no audio quality, so the newest copy is the default. Older files without a recording ID need an online match against the exact version first. A matching title alone never qualifies. Song search and existing song favorites retain exact version matching.
- **Bookmark album** (“收藏专辑”) saves release metadata. Open “收藏的专辑” from Favorites or the album list. Reopening details requires a connection. Removing a bookmark leaves files and playlists intact. JSON v1 backups now include album bookmarks and older backups remain importable.
- **Add to playlist** (“加入歌单”) adds entries with recording IDs in disc order. Choose an existing playlist or “＋ 新建歌单” to start a new one with the album title filled in. Playlists keep one copy of repeated recordings within a release. Bookmarking and adding tracks to playlists do not download audio. A catalogue listing grants no playback or download rights. Use only content you are authorized to access.

## Local albums

1. Choose “保存离线目录” on an online release. The app stores track titles, disc and track positions and available artwork in IndexedDB for this browser or desktop profile. Saving again updates the catalogue. This action downloads no audio. Offline catalogues are separate from bookmarks and excluded from JSON backups. Clearing site data removes them.
2. Open Local Music → Albums and filter by album, artist or song. [See the album grid](local-albums.png). Saved catalogues match Migu recording IDs against the current library. Progress counts matched positions, including repeated recordings on different discs, only when all IDs are present and the catalogue total agrees. Older files without a recording ID may remain unmatched. Other files are grouped by source, album, album artist (or track artist) and year. Files without an album tag remain in Songs.
3. Open a release and choose “播放本地曲目” or select a title. Only available local files enter the queue. Playback makes no online lookup. Removing the offline catalogue leaves music files, favorites and playlists intact.

### Organize local album files

Choose “整理文件” to preview paths, companion file counts, conflicts and affected favorites and playlists. Files keep their names under `Albums/Artist/Album/` in the current music folder. Only matched files are included, up to 500 per operation. Each file moves once even if it appears in several positions. Confirmation updates local favorites, playlists and the queue in the current profile. Other apps, browser profiles and older backups may still refer to the original paths.

The source and destination must share a volume with hard-link support. Finish downloads and conversions first. Switch away from the affected album or clear the active queue. Name conflicts, shared lyrics, unsafe paths or changed files block the entire move. If a move fails, the app tries to restore the original paths. If recovery is incomplete, refresh the library and check both folders.

## New search and everyday controls

- Right-click a result for play, play-next, download, favorite, copy title/artist or searching a chosen alternative source. Keyboard users can use the system menu key / Shift+F10 on the selected row. Menus support arrows, Home/End and Escape.
- Settings offers title–artist, artist–title or title-only filenames, and source/artist/flat folders. New downloads and local MP3 exports use these choices; retries retain their original choices. Existing files are not moved or overwritten.

- Combine lossless-only, hide-downloaded, and hide-possible-clips filters. Download status follows the current default target format. Filters never change the active queue.
- Explicit provider markers show “试听片段” (preview). Audio no longer than 60 seconds is only marked as a possible clip and may be a complete short work. Unknown durations are not guessed. The filter is off by default.
- Matching titles, artists and albums within two seconds form an expandable group. Unknown artists/durations, different recording names and different preview states stay separate. Grouping never changes the exact identity used for favorites and download checks.
- Select-all applies only to visible versions. Previously selected hidden versions remain selected and their count is shown explicitly; batch download and favorites include them. Clear filters or expand the original group to deselect them.
- Play filtered results chooses one default version per song. Within a group lossless comes first, followed by known bitrate; equivalent versions retain arrival order. Marked/suspected clips appear after unmarked results. This is not a popularity ranking.
- Settings consolidates default format, caching, cache capacity, optional position memory and update checks. Volume persists locally. Position saves roughly every five seconds and on pause/seek; reopening stays paused and resumes position only after a manual play action. Near-end positions restart from the beginning.
- Supported browsers/webviews expose metadata, artwork, playback state and media/seek controls through [Media Session](https://developer.mozilla.org/en-US/docs/Web/API/MediaSession/setActionHandler). Available system controls depend on the OS and webview.
- `/` or `Cmd/Ctrl+K` focuses search. From the result-list background, arrow keys pick a result, Enter plays, D downloads and F toggles its favorite. `?` opens shortcut help. Inputs, buttons and sliders keep their native keyboard behavior.
- Provider indicators describe the latest search in this page session, not continuous monitoring or guaranteed availability.
- Soundtrack checks [stable GitHub releases](https://docs.github.com/en/rest/releases/releases#get-the-latest-release) at startup by default. Disable this in Settings → About to read only the local version on startup. Automatic checks cache success for an hour and failure for a minute. Manual checks refresh immediately. Requests target this repository and send no search, favorite or usage records. If GitHub limits API requests, the app tries to read the tag from this repository’s latest release redirect. If neither check succeeds, the app reports that it cannot check for updates.
- A dot on Settings indicates a new version. Open Settings for release notes and a direct download when a matching Windows x64 or Apple Silicon macOS ZIP has been uploaded. For other systems, pending builds or tag-only results, open the release page through the notes link. Quit Soundtrack after downloading, extract the entire ZIP and open the new version. Nothing is downloaded or installed automatically. [Example with a simulated release](update-check.png)

## How search results arrive

musicdl resolves an audio URL for each result, which can require several network requests. Soundtrack sends resolved tracks to the browser as they become available:

- **Per-result streaming.** The backend drives musicdl's `_search` directly, watches the result list it fills in as it resolves each track, and pushes every track to the browser the instant it's ready via Server-Sent Events (SSE). Results appear one by one instead of all at once after a long wait.
- **Concurrent sources.** Each source runs in a separate thread. Results from one source can appear while another is still searching.
- **Search timeout.** After `PER_SOURCE_TIMEOUT`, the app stops waiting for that source and reports its timeout without discarding other results.
- **Streaming playback.** The app streams the resolved URL through a backend proxy with HTTP Range support for seeking. You do not need to download the full track first.
- **Live download progress.** Chunked downloads report downloaded MB and speed in real time.

## Run

```bash
pip install -r requirements.txt
python app.py
# open http://127.0.0.1:5000 in your browser
```

Use `PORT=8080 python app.py` to pick a different port. Downloaded files are saved under `downloads/<source>/`.

## Build the macOS app

```bash
make app
open dist/Soundtrack.app
```

Apple's command-line build tools are required. The build verifies pinned source archives and compiles the minimal audio tools, then installs desktop packaging tools into `.venv`; the first build needs network access and takes several minutes. The app saves music under `~/Downloads/Soundtrack/` by default, and the download drawer can select another folder; “Cache played songs” stores temporary files under `~/Library/Caches/Soundtrack/audio/`.

## Build the Windows app

Install MSYS2 UCRT64 and the packages listed in the [audio build guide](audio-tools.md), then run in PowerShell on Windows:

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
.\build-windows.ps1
```

The executable is created at `dist\Soundtrack\Soundtrack.exe`; keep its supporting files alongside it. The `Windows release` workflow builds the app and uploads its ZIP and corresponding audio-tool sources to the same GitHub Release.

> Your network must be able to reach the selected music platforms. For learning and research only. Please respect copyright and each platform's terms of service.

## Usage

- Type a keyword in the top bar to search; results stream in one by one. The last 10 searches are stored locally for reuse, individual removal, or clearing. Music-source selections also persist.
- Toggle music-source pills right below the top search bar (only Migu is on by default). The interface supports System, Light, and Dark color schemes using layered neutral surfaces, a berry-red accent, and system fonts with no online font dependency.
- Search results group matching recordings and expose each source/quality version when expanded. Titles wrap to retain original live/instrumental version descriptions, providers use readable names, and placeholder values such as NULL are hidden. Result order is not a popularity or recommendation ranking.
- Per-source status shows searching, result counts, timeouts, and request failures without hiding results from other sources.
- Select tracks or all currently visible versions, then use "下载所选" to add them to the existing concurrent download queue. Results arriving later are not automatically selected.
- "播放筛选结果" creates an independent playback queue with one default version per matching song. New searches do not clear it; each row also offers a play-next action that inserts or moves the track.
- The player supports shuffle, sequential play, repeat-all, and repeat-one. Repeat-one applies at the natural end of a song; manual next/previous still changes tracks.
- The bottom-right queue button lets you inspect, play, remove, or clear upcoming tracks while retaining the current song; "清空全部并停止" clears everything and stops playback. Up to 200 tracks (a 200-track window around the active track for larger playlists), current selection, shuffle order, and repeat mode persist. Reopening restores a paused queue, with optional position restore after manually resuming playback.
- The download panel shows unfinished task counts and explains what happens on exit. Desktop confirms closing while requests are being submitted or tasks are queued, downloading, converting, or cancelling. Cancel keeps the app running; completed, failed, or interrupted records alone do not block closing. Recent unfinished records survive exit for manual recovery; completed files remain.
- Browser close/reload requests a leave warning only for unfinished tasks known to this page or pending submissions. The browser controls the text and whether it appears; some mobile browsers may suppress it. Submitted tasks continue while the backend runs. Stopping or force-killing the backend interrupts them; forced system termination cannot be intercepted, and restart/resume is unsupported. Desktop uses native confirmation without a duplicate browser prompt.
- Search results, favorites, playlists and restored queues prefer a local copy matching the exact provider and track/quality identity. Without a local match, restored online tracks look up the original version again. Use “重新查找” if it is unavailable. A broken stream for an online entry gets at most one automatic lookup. Local files are checked against directory, relative path, size and modification time. Reselect missing or changed entries originally added from Local music.
- Only track metadata and preferences are stored, without playback URLs, temporary tokens, or lyrics. Browser records belong to the same origin, including its port; clearing site data removes them, and the last interaction wins across tabs. Desktop uses a dedicated persistent browser directory and local port `42001`, allowing one instance; an occupied port aborts startup instead of opening another service. Old private sessions cannot be migrated. Unavailable storage does not prevent current-session use.
- Each row offers play, play-next, download, and a "⋯" action menu button (also reachable via right-click or `Shift+F10`). Double-clicking a song row also plays it.
- Set the default download format in Settings: MP3 by default, original FLAC, or "每次选择" (ask each time). The preference persists in this browser. When asking each time, FLAC is offered only if every selected track is originally FLAC; cancelling creates no tasks.
- Preflight checks local files and active tasks. An existing file with the same provider, track identity, quality, and target format offers view, save another copy, or cancel; active tasks are not queued twice. Batch downloads use one confirmation, skip existing tracks by default, and list conversion requirements and unavailable items.
- New downloads retain identity in `.soundtrack.json`, allowing recognition after a new search or app restart. Legacy files and results without reliable identifiers only get same-name hints, never an automatic skip based on title alone. Moved or missing files can be downloaded again.
- Original MP3/FLAC audio is downloaded directly in its matching format. Other audio can be converted to 320 kbps MP3, never to FLAC; conversion does not improve source quality. Cached audio follows the same checks. Tasks show inspection, conversion waiting/progress, and metadata saving. Only one conversion runs at a time; cancellation cleans temporary files. Repeated downloads preserve existing audio under distinct filenames.
- Bottom player bar: previous / play-pause / next, seek, volume & mute, favorite, add to playlist, and one-click download for the active track. Click the cover or "歌词" to open the dual-column lyrics & live spectrum stage.
- “Cache played songs” attempts to cache each full song in the background when playback starts. Cached playback and completed writes evict the least recently used files to meet the selected 512 MB–5 GB limit. Limit changes apply on the next cached playback; active writes may temporarily exceed it. Switching caching off does not cancel writes already started.
- “Manage playback cache” shows usage, completed files, and active writes, with refresh and confirmed cleanup. Cleanup only removes app-generated files at the cache root, preserving active writes, symbolic links, provider workspaces, and downloaded music. Files that cannot be removed are reported for retry. Cache management and automatic eviction are disabled if the cache and download directories contain one another; use separate directories.
- Cached songs do not appear in Local music and are not guaranteed to work offline. Use Download for permanent copies; playback after cleanup may need to load audio again.
- The download drawer can run 1–5 downloads at once; additional tasks wait in click order.
- Click "歌词" or the player cover to open the dual-column lyrics stage. "任务" in the top bar shows download progress and recent completions; "本地音乐" opens the main workspace for finding, playing, and managing files (including reading embedded tags on user-added audio files). Desktop builds support choosing a folder in the download drawer and revealing files from the local library.
- Search local music by title, artist, or album; combine keywords with a format filter and sort by recently saved, title, or artist. "清除筛选" clears filters and "刷新文件" rereads the folder. Counts show visible and total tracks; filters last for the current page session.
- Filtering does not change the active playback queue. Clicking a track or "播放筛选结果" creates a queue from the visible list. Switching between search and local music preserves each view. Failed reads offer retry; changing folders invalidates old file actions before loading the new folder to prevent operations on a different same-name file.
- The library shows actual formats and offers "导出 MP3" for non-MP3 files, preserving the original and supporting cancellation. Search results matching a saved FLAC recording can also export MP3 locally without downloading it again.
- Recent completions retain a file action: reveal on desktop or save to the device in a browser. Removing a completed task record keeps its audio file. Failed tasks show the full error and offer individual retry or "重试失败项" (retry failed tasks).
- Failed or partially failed sources offer an individual Retry using the original search query. Other results, selections, and playback remain intact; repeated results with the same provider and track identity are not added twice.
- Reloading the page or reopening the drawer restores tasks from the current backend process and syncs retries/removals from other pages. The snapshot includes all active tasks and the latest 100 terminal records. The latest 100 unfinished/failed records survive app exit as Interrupted or Previously failed, with actions to search again or return to Local music. Downloads never restart automatically and byte-range resume is unsupported.
- Persisted receipts contain necessary metadata such as title, artist, source, format, and status, without media URLs, temporary tokens, credentials, raw errors, or file paths. Desktop uses `downloads.json` in its settings directory; source runs use `.runtime-home/state/downloads.json`, configurable with `SOUNDTRACK_STATE_DIR`. Corrupt history is preserved with a warning; current downloads still work.
- Deleting local music asks for confirmation and moves it to the system Trash / Recycle Bin for recovery. In browser mode this acts on the backend computer. Owned artwork and metadata move with the audio; lyrics shared by other formats remain. Failure preserves files without falling back to permanent deletion; partial sidecar failures are reported. Active download/conversion files cannot be moved, and changed files or folders require refreshing the list.
- The download panel distinguishes cancelling active tasks (stopping work and cleaning temporary files) from removing terminal records (keeping completed music). Move actual music files from Local music.
- New downloads create a matching `.lrc` and try to embed title, artist, album, lyrics, and artwork into MP3, FLAC, M4A, and OGG files; internal `.soundtrack.json` and `.soundtrack.cover.jpg/.png/...` files remain only as app index/fallback data.
- Shortcuts: `Space` to play/pause, `Alt+←/→` for previous/next track.
- `Esc` closes the stage or drawers. Focus the seek or volume slider and use arrow keys to adjust it, or `Home/End` to reach either end. On phones, tap the floating mini-player to open the full stage with seek, timestamps, shuffle/repeat, favorite, add-to-playlist, download, and queue access.
- Press `Tab` from the start of the page to reveal shortcuts to the track list or player. Links and disclosure summaries have visible focus; Space opens summaries such as recent searches without triggering playback. Tabbing back into the workspace dismisses an overlapping drawer; the player remains usable.
- Source retries retain keyboard focus and move it to the source status on completion. Source results and failures with track names expose live status semantics. Mobile track selection and row action targets are at least 40×40px. Browser semantics and keyboard paths have been checked; actual VoiceOver / NVDA speech remains unverified.

![Independent playback queue with track removal and a clear-upcoming action](interface-queue.webp)

![Batch preflight: skip existing MP3, reuse local FLAC, and show conversion requirements (generated test audio)](download-workflow-desktop.png)

[Mobile duplicate confirmation screenshot](download-workflow-mobile.png) · [Product backlog and implementation status](../TODO.md)

![Dedicated local library with combined keyword, format, and sort controls (generated test audio)](library-desktop.png)

[Mobile local library screenshot](library-mobile.png)

You can keep listening to the current queue while searching for other music.

### Favorites (since v0.8.0)

Select search results and choose "收藏所选", or click the heart button in the player or lyrics stage to save the current track, including local music. A filled heart indicates a saved favorite. "我的收藏" supports title/artist/album filtering, clearing filters, playing the filtered list, searching again, and removal. Removing a favorite does not delete files or change the active queue.

Create a named playlist in Favorites, then use the picker to switch lists. Rename or delete the selected playlist using the adjacent buttons. Choose “加入歌单” from the batch toolbar, any search/local track menu ("⋯"), the player bar, the lyrics stage, or a favorites row. New tracks are appended in list order, skipping existing entries, and named playlists support up/down track reordering and inline favoriting. Removing tracks or deleting a playlist leaves other playlists, favorites, files and the active queue intact. “全部歌单 · 去重” shows playlist membership tags and plays each version once in playlist order. Use "导出备份 / 导入备份" to back up and merge favorites and playlists as JSON.

Available browser storage determines the capacity of favorites and playlists. Queue restoration keeps a 200-track window around the active track when playing larger playlists. Favorites keep their original storage key. Older versions cannot read collections over 200 tracks or named playlists. Favorites and playlists are stored in the current browser origin or desktop browser profile, without cross-device sync. Clearing browser data removes them; simultaneous edits in multiple tabs use the last write. Deduplication uses provider plus track/quality identity, or relative path plus file version for local music. Tracks without reliable identity cannot be saved. Only necessary metadata is retained, never temporary URLs, tokens, or credentials. Storage failures are reported without overwriting saved data; corrupt records are preserved.

Saving a favorite does not download audio. In Favorites or any playlist, combine “仅本地可用” (available locally) with a keyword search. “播放筛选结果” starts a new queue containing only visible entries. Filtering leaves the current queue unchanged and does not disable network access. Availability reflects the latest library scan. After moving files outside the app, use “刷新文件” in Local music.

For an online entry, playback prefers a local file with the same provider and version identity. The original format takes priority, followed by the most recently modified copy. If only an MP3 conversion of that version is available, the player and playlist show MP3 while retaining the original favorite. Matching requires the adjacent `.soundtrack.json` file. Titles alone never trigger a match. New downloads record file size and modification time. For older records without a file version, audio newer than its metadata is skipped for automatic matching and can still be selected in Local music. Temporary cache files do not count toward local availability. Playlist-link import is not available yet.

[Local playback and playlist filtering](local-playback.png)

## UI verification

```bash
node --test test_ui.cjs test_session.cjs test_favorites.cjs test_product.cjs test_albums.cjs
python -m unittest -v test_app.py test_audio_formats.py test_download_workflow.py test_task_recovery.py test_product.py test_albums.py
```

Frontend regression tests need no extra Node.js packages and cover queue isolation, repeat/shuffle, batch preflight, duplicate confirmation, retries, task restoration, library filtering/sorting and failed folder changes, stale responses, drawers, and keyboard controls. Backend tests cover display cleanup, identity across searches, concurrent deduplication, path validation, file preservation, and real local exports using isolated directories and generated audio. Live music providers still require manual online verification.

## Packaged verification

Before publishing, manually run **Windows validation** in GitHub Actions against a pushed branch, tag, or commit. It builds on Windows, runs regressions and packaged smoke checks, then retains the test build and corresponding audio sources for 7 days. It does not create a Release. See the [step-by-step guide](releasing.md#发布前先验收-windows).

After packaging, run `.venv/bin/python scripts/smoke-packaged-audio.py dist/Soundtrack.app/Contents/MacOS/Soundtrack` on macOS, or `python scripts/smoke-packaged-audio.py dist/Soundtrack/Soundtrack.exe` on Windows. Close any running Soundtrack instance first. The script uses generated audio to verify assets, task recovery, bundled MP3 conversion, restart, and system Trash. A one-second silent WAV remains recoverable in Trash. On macOS it temporarily copies and signs the bundle with a separate app identity to avoid sharing everyday WebKit data, then removes the test copy and its dedicated caches; the original bundle is unchanged. Live providers and screen readers require separate testing.

## Structure

```
app.py             Flask backend: streaming search (SSE) / audio proxy (Range) / cover proxy / download progress (SSE)
album_files.py     Local album move previews / conflict checking and relocation
albums.py          Migu album catalogue / digital release links / disc and track order
static/index.html  UI markup
static/style.css   Visual styling (adaptive light/dark music workspace)
static/app.js      Frontend logic: streaming search / queue / Web Audio / lyrics stage / batch downloads
static/local-albums.js  Offline catalogues / local album grid / file organization previews
static/albums.js   Album search and details / playback and playlist actions / bookmarked releases
static/session.js  History and queue validation / persistence / local matching and track resolution
static/favorites.js Favorites and playlists / metadata validation / deduplication, reorder & backup / local persistence
docs/             Pages showcase and screenshots; no hosted search or download service
```

## Configuration

Constants at the top of `app.py`:

- `SUPPORTED_SOURCES`: add or remove sources and change their defaults.
- `SEARCH_SIZE_PER_SOURCE`: how many tracks to resolve per source; larger values take longer.
- `PER_SOURCE_TIMEOUT`: how long to wait for each source, in seconds.

There is no login or Cookie settings interface. Developers can configure authorized source parameters in `ClientManager._build()` using the musicdl documentation. This does not guarantee access to a track, subscription quality, or protected format. Do not commit credentials.

Starting with v0.7.0, macOS / Windows desktop packages bundle minimal FFmpeg, FFprobe and LAME tools for offline MP3 conversion without additional installation; existing v0.6.0 packages do not contain them. Only audio processing and local file input are enabled, with no video encoders or network protocols. The drawer's "MP3 转换" section shows readiness and offers recovery guidance and rechecking when needed.

When running from source, install FFmpeg / FFprobe with `libmp3lame`, or set executable paths through `SOUNDTRACK_FFMPEG` / `SOUNDTRACK_FFPROBE`. Lookup order is explicit configuration, bundled tools, then system PATH / Homebrew. Invalid explicit overrides are not silently ignored. Native MP3/FLAC downloads remain available if conversion tools are missing or cannot run; batch preflight marks tracks requiring conversion as unavailable. Real audio conversion tests are skipped when tools are unavailable.

Complete tool licenses are included in the app's `audio-tools/licenses` directory. Corresponding sources and build scripts are separate Release assets, not runtime dependencies. See the [audio-tool guide](audio-tools.md) for versions, checksums, rebuilding and release requirements.

For development checks, `SOUNDTRACK_SETTINGS_DIR` selects an isolated desktop settings directory (and WebView2 storage on Windows; on macOS, pywebview's WKWebView ignores `storage_path`, so the packaged smoke test isolates WebKit data via a temporary bundle ID), alongside isolated download and cache directories.

Maintainers can follow the [GitHub web release guide (Chinese)](releasing.md) to create a version, check automated packaging and retry failed builds.

Soundtrack plays and downloads direct audio URLs resolved by musicdl through its own HTTP flow, not the source-specific musicdl `_download` flow. It supports local MP3 conversion and task receipts across restarts, but does not implement media decryption, HLS merging, automatic download recovery, or resumable downloads. Apple Music, Deezer, Joox, Qianqian, Qobuz, SoundCloud, StreetVoice, Soda Music, and TIDAL are not integrated. The Apple Music-inspired appearance does not imply access to the Apple Music service.

## Credits

Built on [CharlesPikachu/musicdl](https://github.com/CharlesPikachu/musicdl). All search and audio-resolution logic comes from musicdl; this project adds the streaming web UI, player, and download experience.
