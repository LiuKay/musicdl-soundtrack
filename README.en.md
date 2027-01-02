<div align="right">

**English** · [简体中文](README.md)

</div>

# Soundtrack · 声轨

Find songs and albums, compare sources and audio quality, listen, and organize local copies.

Built on [musicdl](https://github.com/CharlesPikachu/musicdl), Soundtrack runs in a local browser or as a macOS / Windows desktop app. It combines multi-source song search, a Migu album catalogue, an independent playback queue, a synced-lyrics stage, named playlists, a local album wall, and batch MP3 / original FLAC downloads in one interface.

![Soundtrack main interface](docs/soundtrack.png)

Screenshots show the current source. Check each Release for packaged features.

## Get started

Download the desktop package for your system from [Releases](https://github.com/LiuKay/musicdl-soundtrack/releases), extract it completely, and open it. If macOS cannot verify the developer, follow the [first-launch guide](docs/first-launch.md#english).

Or run from source:

```bash
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python app.py
# Open http://127.0.0.1:5000
```

On Windows, activate the environment with `.venv\Scripts\Activate.ps1`. Use `PORT=8080 python app.py` to change the port.

## Album browsing and local library

![Album search and details](docs/album-playback.png)

- **Album search & details**: Switch the top bar to “专辑” (Albums) to search the Migu catalogue by album or artist, with a cover grid, pagination, release-date sorting, standard and digital release details, and multi-disc tracklists. Reliably linked album names in song results jump straight to album details while preserving selections and the active queue. [Search grid](docs/album-search.png) · [Guide](docs/usage.en.md#album-search)
- **Album playback, bookmarks & playlists**: Start from any track or play an entire release in disc order. Playback prefers a matching local copy of the same recording first, resolves online tracks individually, and skips unavailable tracks during full-album playback. Bookmark releases independently (included in JSON backups), add tracks to existing playlists, or create a playlist named after the album.
- **Offline catalogues & local album wall**: Choose “保存离线目录” (Save offline catalogue) on a release, then open Local Music → Albums to browse artwork, disc order, and match progress offline (shown only when the catalogue count matches and recording IDs are complete) and play local files only. Before organizing files into `Albums/<Artist>/<Album>/`, preview target paths, conflicts, and affected items; confirming updates local favorites, playlists, and the queue. [Local album grid](docs/local-albums.png) · [File organization](docs/usage.en.md#local-albums)

## Five steps

1. **Multi-source search**: Enter a song or artist in the unified top bar. Migu is enabled by default; toggle additional source pills below the bar to compare alternatives (more sources may take longer).
2. **Filter & compare**: Combine lossless, hide-downloaded, and exclude-clip pills. Expand “N 版本 ▾” to compare source, format, and known bitrate in a tree view; live and instrumental titles remain separate.
3. **Listen & lyrics stage**: Click a track to play, click the album cover or Lyrics button for the dual-column artwork, spectrum, and synced-lyrics stage, or play filtered results using one default version per song. New searches never interrupt the active queue.
4. **Single & batch downloads**: Download the currently playing track from the player bar, download individual rows, or select tracks to reveal the floating batch bar. MP3 is the default; Preferences also supports original FLAC or ask-each-time. Existing copies prompt before overwriting.
5. **Local library, favorites & preferences**: Filter Local Music and Favorites from the top search bar. Appearance (system/light/dark), playback cache, resume position, update checks, and shortcuts live in Preferences; active downloads and conversions live in the top-right Tasks drawer.

Song search supports Migu, NetEase, Kuwo, QQ Music, Kugou, 5sing, Jamendo, and Spotify; availability depends on connectivity and provider APIs. Short audio is only flagged as a possible clip and may still be a complete work. Grouping and default quality choices do not reflect popularity rankings.

## Common questions

- **Where are files saved?** Desktop defaults to `~/Downloads/Soundtrack/` and lets you pick a folder in Tasks; source runs default to `downloads/<source>/`. Completed tasks and Local Music both provide file actions.
- **What if a search fails?** Check the source status pills to retry the failed source individually or switch sources. Other results, selections, and the active queue remain intact.
- **Does caching replace downloads?** No. Cache is temporary, pruned automatically, and not guaranteed offline. Download tracks you want to keep.
- **How do I create and combine playlists?** Choose “新建歌单” in Favorites, select song results, or use “加入歌单” on an album detail page. Choose “全部歌单 · 去重” to play across playlists with each version included once. [See an example](docs/playlists-desktop.png)
- **Can I listen to playlists or albums offline?** In Favorites, toggle “仅本地可用” to filter tracks with matching local files ([example](docs/local-playback.png)). Save an offline catalogue on an album page to browse and play local copies in Local Music → Albums. Neither favorites nor offline catalogues download audio automatically.
- **Which platforms support album search, and what does file organizing require?** Album catalogue search currently uses Migu only; catalogue visibility does not imply playback or batch-download permission. Organizing local files requires same-volume hardlink support so existing files are never overwritten.
- **Do favorites, queues, and offline catalogues persist?** Yes, in your current browser or desktop profile. Reopening stays paused, and online tracks without a local copy re-resolve their original version. Clearing site data removes these records.
- **How do updates work?** Soundtrack checks for stable releases at startup by default; disable auto-checks or refresh manually in Preferences → About. When an update is ready, read the release notes and download a matching installer ([example](docs/update-check.png)). Versions through v0.11.0 cannot parse four-part tags, so upgrade once directly from [Releases](https://github.com/LiuKay/musicdl-soundtrack/releases).

## Development and checks

Soundtrack uses [calendar versioning](docs/releasing.md#日历版本规则) (`YY.MM.DD.N`), where the final number starts at 1 each day (for example `26.12.31.1`, `26.12.31.2`, then `27.01.01.1` the next day). Run `python version.py` for the current version or `python version.py --next` for the next suggestion.

```bash
make test
make app  # macOS build; requires Apple command-line tools
```

See the [full usage and development guide](docs/usage.en.md) for Windows builds, bundled audio tools, task recovery, storage rules, and packaged validation.

[Desktop search](docs/product-search-desktop.png) · [Mobile search](docs/product-search-mobile.png) · [Album search grid](docs/album-search.png) · [Local album grid](docs/local-albums.png) · [Preferences](docs/product-settings-desktop.png) · [Release guide](docs/releasing.md) · [Product backlog](TODO.md) · [Changelog](CHANGELOG.md)

Respect copyright and provider terms. Built on [CharlesPikachu/musicdl](https://github.com/CharlesPikachu/musicdl); no account or Cookie configuration UI is provided.
