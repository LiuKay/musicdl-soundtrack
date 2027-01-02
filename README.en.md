<div align="right">

**English** · [简体中文](README.md)

</div>

# Soundtrack · 声轨

Find music, compare sources and quality, listen, and save it locally.

Built on [musicdl](https://github.com/CharlesPikachu/musicdl), Soundtrack runs in a local browser or as a macOS / Windows desktop app, with an independent queue, synced lyrics, favorites, a local library and batch MP3 / original FLAC downloads.

![soundtrack](docs/soundtrack.png)

![Album search and details](docs/album-playback.png)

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

On Windows activate with `.venv\Scripts\Activate.ps1`. Use `PORT=8080 python app.py` to change the port.

Choose “专辑” (Albums) to search the Migu catalogue by album or artist. Start at any track, play a release in disc order, bookmark it or add its tracks to a playlist. Playback checks for a local copy of the same recording first and looks up online tracks individually. [Search](docs/album-search.png) · [Album details](docs/album-playback.png) · [Guide](docs/usage.en.md#album-search)

Choose “保存离线目录” (Save offline catalogue) on a release, then open Local Music → Albums to browse artwork, disc order and matched tracks. Play local files only or preview paths and conflicts before organizing them. [Local album grid](docs/local-albums.png) · [File organization](docs/usage.en.md#local-albums)

## Five steps

1. Search by song or artist from the unified top bar. Migu is enabled initially; toggle more source pills right below the search bar to compare alternatives.
2. Combine lossless, hide-downloaded and exclude-clip filter pills. Expand “N 版本 ▾” to compare source, format and known bitrate in a tree view; live and instrumental names stay intact.
3. Play a track to listen, click the album cover or Lyrics button to open the dual-column artwork, spectrum and synced-lyrics stage, or play filtered results with one default version per song. Further searches leave the active queue intact.
4. Download the currently playing track directly from the player bar, download a single row, or check tracks to reveal the floating batch bar. MP3 is the default; Preferences offers original FLAC or ask-each-time. Existing files trigger confirmation.
5. Filter Local music and Favorites from the same top search bar. Preferences includes system/light/dark appearance, caching, position memory, update checks and shortcut help, while active downloads live in the top-right Tasks drawer.

Sources include Migu, NetEase, Kuwo, QQ Music, Kugou, 5sing, Jamendo and Spotify. Availability depends on connectivity and provider APIs. Short audio is only marked as a possible clip and may be a complete work. Grouping and default quality choices are not popularity rankings.

## Common questions

- **Where are files saved?** Desktop defaults to `~/Downloads/Soundtrack/` and offers folder selection in Downloads. Source runs use `downloads/<source>/`. Completed tasks and Local music offer file actions.
- **What if search fails?** Retry the failed source or choose another; other results, selections and the active queue remain.
- **Does caching replace downloads?** Cache is temporary, automatically cleaned and not guaranteed offline. Download permanent copies.
- **How do I create a playlist?** Choose “新建歌单” in Favorites or select search results and choose “加入歌单”. Select “全部歌单 · 去重” to play across all named playlists with each version included once. [See an example](docs/playlists-desktop.png)
- **Can I listen to a playlist offline?** In Favorites, select “仅本地可用” to show tracks with matching local files. [See an example](docs/local-playback.png). Playback prefers local copies of the same version. Saving a favorite does not download audio.
- **Do favorites and queues persist?** They are saved in this browser or desktop profile. Reopening stays paused. When a local copy is unavailable, restored online tracks look up the original version again. Clearing site data removes these records.
- **How do updates work?** Soundtrack checks for stable releases at startup by default. In Settings → About, turn off startup checks or check manually. When an update is available, open Settings to see the release notes and download a matching installer if available. Installation is manual. [See an example](docs/update-check.png). Versions through v0.11.0 cannot recognize four-part tags, so use [Releases](https://github.com/LiuKay/musicdl-soundtrack/releases) directly for the first upgrade.

## Development and checks

Soundtrack uses [calendar versioning](docs/releasing.md#日历版本规则) in `YY.MM.DD.N` format. The daily release counter starts at 1. For example, `26.12.31.1` and `26.12.31.2` can ship on the same day, followed by `27.01.01.1` the next day. Run `python version.py` for the current version or `python version.py --next` for a suggested next version.

```bash
make test
make app  # macOS, requires Apple command-line tools
```

See the [full usage and development guide](docs/usage.en.md) for Windows builds, audio tools, task recovery, storage rules and packaged validation.

[Desktop search](docs/product-search-desktop.png) · [Mobile search](docs/product-search-mobile.png) · [Settings](docs/product-settings-desktop.png) · [Release guide](docs/releasing.md) · [Product backlog](TODO.md) · [Changelog](CHANGELOG.md)

Respect copyright and provider terms. Built on [CharlesPikachu/musicdl](https://github.com/CharlesPikachu/musicdl); no account or Cookie configuration UI is provided.
