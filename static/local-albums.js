'use strict';

// Snapshots describe releases. Only the current, version-checked library can
// supply playback files. No stream URL or server token is kept in IndexedDB.
function albumStorage(operation) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('soundtrack-album-catalogue', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('albums', { keyPath: 'key' });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      try {
        const tx = db.transaction('albums', operation ? 'readwrite' : 'readonly');
        const store = tx.objectStore('albums');
        const result = operation ? operation(store) : store.getAll();
        tx.oncomplete = () => resolve(result.result);
        tx.onabort = () => reject(tx.error);
      } catch (error) { reject(error); }
      finally { db.close(); }
    };
  });
}

function localAlbumGroups(snapshots, files) {
  const groups = new Map(), linked = new Set();
  const lookup = SessionState.localLookup(files);
  for (const snapshot of snapshots) {
    const items = albumItems(snapshot);
    const rows = snapshot.tracks.map((track, i) => {
      const file = items[i] && lookup(items[i]);
      if (file) linked.add(file.token);
      return { ...track, file };
    });
    const reliable = rows.length > 0 && snapshot.total === rows.length && items.every(Boolean);
    groups.set(snapshot.key, { ...snapshot, rows, reliable, snapshot: true });
  }
  for (const file of files) {
    if (!file.album || linked.has(file.token)) continue;
    const artist = file.album_artist || file.singers;
    const key = JSON.stringify([file.source_id, file.album, artist, file.album_year]);
    if (!groups.has(key)) groups.set(key, { key, title: file.album, artist, date: file.album_year, rows: [] });
    groups.get(key).rows.push({ file, title: file.song_name, artist: file.singers,
      duration: file.duration, number: file.number, disc: file.disc });
  }
  for (const album of groups.values()) {
    if (!album.snapshot) {
      album.rows.sort((a, b) => (a.disc || 1) - (b.disc || 1) || (a.number || Infinity) - (b.number || Infinity)
        || a.file.relative.localeCompare(b.file.relative, 'zh-CN', { numeric: true }));
    }
    album.count = album.rows.filter(row => row.file).length;
    album.cover ||= album.rows.find(row => row.file?.cover_url)?.file.cover_url;
    album.progress = album.reliable ? `${album.count} / ${album.total} 首${album.count === album.total ? ' · 已集齐' : ''}`
      : `本地 ${album.count} 首 · ${album.snapshot ? '目录待核实' : '按标签分组'}`;
  }
  return [...groups.values()];
}

function createLocalAlbums($, actions) {
  const view = $('#localAlbums'), grid = $('#localAlbumGrid'), detail = $('#localAlbumDetail');
  const status = $('#localAlbumStatus'), wrap = $('#mainContent');
  let snapshots = [], selected = '', scroll = 0, generation = 0, storageError = '';
  function element(tag, cls, text = '') {
    const node = document.createElement(tag);
    node.className = cls;
    node.textContent = text;
    return node;
  }
  function button(text, cls, onclick) {
    const node = element('button', cls, text);
    node.type = 'button';
    node.onclick = onclick;
    return node;
  }
  async function refresh() {
    const id = ++generation;
    try {
      const data = await albumStorage();
      if (id !== generation) return;
      for (const old of snapshots) if (old.cover) URL.revokeObjectURL(old.cover);
      snapshots = data.sort((a, b) => b.saved - a.saved).map(({ image, ...album }) => ({
        ...album, cover: image ? URL.createObjectURL(image) : ''
      }));
      storageError = '';
    } catch {
      if (id !== generation) return;
      storageError = '离线目录读取失败，请检查浏览器存储权限。';
    }
    if (!view.hidden) actions.render();
  }
  async function save(album) {
    const { source, kind, id, title, artist, date, total } = album;
    const tracks = album.tracks.map(({ id, title, artist, duration, disc, number }) => ({ id, title, artist, duration, disc, number }));
    const record = { key: AlbumFavorites.key(album), source, kind, id, title, artist, date, total, tracks, saved: Date.now() };
    if (album.cover) {
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 12000);
      try {
        const response = await fetch(album.cover, { signal: controller.signal });
        if (response.ok) {
          const image = await response.blob();
          if (image.size && image.size <= 5 * 1024 * 1024 && /^image\/(jpeg|png|webp|gif)$/.test(image.type)) record.image = image;
        }
      } catch { /* A missing cover must not prevent offline browsing. */ }
      finally { clearTimeout(timer); }
    }
    await albumStorage(store => store.put(record));
    await refresh();
    return `已保存到「本地音乐 → 专辑」${album.cover && !record.image ? '，封面暂不可用' : ''}。未下载音频。`;
  }
  function switchMode(albums) {
    view.hidden = !albums;
    $('#librarySongsMode').setAttribute('aria-pressed', String(!albums));
    $('#libraryAlbumsMode').setAttribute('aria-pressed', String(albums));
    $('#libraryList').hidden = $('#playLibrary').hidden = albums;
    for (const id of ['#libraryFormat', '#librarySort']) $(id).closest('label').hidden = albums;
    selected = '';
    wrap.scrollTop = 0;
    actions.render();
    if (albums) refresh();
  }
  $('#libraryAlbumsMode').onclick = () => switchMode(true);
  $('#librarySongsMode').onclick = () => switchMode(false);
  function showAlbum(album) {
    const back = button('← 返回本地专辑', 'neutral-btn', () => {
      selected = '';
      actions.render();
      wrap.scrollTop = scroll;
      [...grid.children].find(node => node.dataset.key === album.key)?.firstChild.focus({ preventScroll: true });
    });
    const header = element('div', 'album-header'), copy = element('div', 'album-copy');
    copy.append(element('span', 'eyebrow', album.snapshot ? '离线目录 · 咪咕音乐' : '本地文件标签'),
      element('h1', '', album.title), element('p', 'album-artist', album.artist || '未知艺人'),
      element('p', 'album-meta', [album.date, album.progress].filter(Boolean).join(' · ')));
    const controls = element('div', 'album-actions');
    const available = album.rows.filter(row => row.file);
    const play = button('播放本地曲目', 'primary-button', () => actions.play(available));
    const organize = button('整理文件', 'neutral-btn', () => actions.organize(album, available));
    play.disabled = organize.disabled = !available.length;
    controls.append(play, organize);
    if (album.snapshot) {
      controls.append(button('移除离线目录', 'neutral-btn', async () => {
        if (!confirm('仅移除这张专辑的离线目录和封面？音乐文件、收藏和歌单都会保留。')) return;
        try {
          await albumStorage(store => store.delete(album.key));
          selected = '';
          await refresh();
          $('#libraryAlbumsMode').focus();
        } catch { status.textContent = '目录未移除，请检查存储权限。'; }
      }));
    }
    copy.append(controls);
    header.append(albumArtwork(album), copy);
    detail.replaceChildren(back, header);
    const multi = new Set(album.rows.map(row => row.disc)).size > 1;
    let disc, list;
    for (const row of album.rows) {
      if (!list || disc !== row.disc) {
        disc = row.disc;
        list = element('ol', 'album-tracks');
        if (multi) detail.append(element('h2', 'album-disc', disc ? `Disc ${disc}` : '未标注碟号'));
        detail.append(list);
      }
      const line = element('li', 'album-track');
      const title = row.file ? button(row.title, 'album-track-name', () => actions.play(available, row))
        : element('span', 'album-track-name', row.title);
      if (row.file) {
        line.dataset.file = row.file.token;
        title.setAttribute('aria-label', `播放本地文件 ${row.title}`);
        title.title = row.file.relative;
      } else line.setAttribute('aria-disabled', 'true');
      line.append(element('span', 'album-index', row.number ? String(row.number).padStart(2, '0') : '—'), title,
        element('span', 'album-meta', row.artist || album.artist),
        element('span', 'album-length', row.file ? (row.duration || row.file.ext.toUpperCase()) : row.id ? '未匹配' : '缺少标识'));
      list.append(line);
    }
    syncPlaying();
  }
  function syncPlaying() {
    if (view.hidden || !selected) return;
    const token = actions.current();
    detail.querySelectorAll('[data-file]').forEach(row => row.classList.toggle('playing', row.dataset.file === token));
  }
  function render(files, query) {
    const terms = query.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean);
    const albums = localAlbumGroups(snapshots, files).filter(album => {
      if (!terms.length) return true;
      const text = [album.title, album.artist, ...album.rows.map(row => `${row.title} ${row.artist}`)].join(' ').normalize('NFKC').toLowerCase();
      return terms.every(term => text.includes(term));
    });
    const current = albums.find(a => a.key === selected);
    const noResults = terms.length ? '没有符合条件的专辑。' : '还没有可显示的专辑。';
    $('#libraryCount').textContent = `${albums.length} 张专辑`;
    $('#clearLibraryFilters').hidden = !terms.length;
    grid.hidden = !!current;
    detail.hidden = !current;
    const hint = '在专辑详情中选择「保存离线目录」即可离线查看曲序和缺曲。其他文件按专辑和艺人标签分组。';
    status.textContent = storageError || (current ? '' : albums.length ? hint : noResults + (terms.length ? '' : hint));
    if (current) { showAlbum(current); return; }
    selected = '';
    detail.replaceChildren();
    grid.replaceChildren(...albums.map(album => {
      const item = document.createElement('li');
      item.dataset.key = album.key;
      const card = button('', 'album-card', () => {
        scroll = wrap.scrollTop;
        selected = album.key;
        actions.render();
        wrap.scrollTop = 0;
        detail.firstChild.focus({ preventScroll: true });
      });
      card.append(albumArtwork(album), element('strong', '', album.title),
        element('span', 'album-meta', [album.artist, album.date?.slice(0, 4)].filter(Boolean).join(' · ')),
        element('span', album.reliable ? 'album-count verified' : 'album-count', album.progress));
      item.append(card);
      return item;
    }));
  }
  return { save, render, refresh, syncPlaying, get active() { return !view.hidden; } };
}

function albumAssociations(files) {
  const favorites = FavoritesState.read(), lists = PlaylistState.read();
  if (favorites.error || lists.error) throw Error(favorites.error || lists.error);
  const keys = new Set(files.map(FavoritesState.key));
  const affected = item => keys.has(FavoritesState.key(item));
  const songs = favorites.items.filter(affected).length;
  const playlists = lists.lists.filter(list => list.items.some(affected)).length;
  return `${songs} 首收藏、${playlists} 个歌单`;
}

async function organizeLocalAlbum($, album, available, actions) {
  const dialog = $('#organizeAlbumDialog'), list = $('#organizeAlbumList');
  if (dialog.open) return;
  const summary = $('#organizeAlbumSummary'), confirm = $('#confirmOrganize'), cancel = $('#cancelOrganize');
  const files = [...new Map(available.map(({ file }) => [file.relative, file])).values()];
  const body = { artist: album.artist || '', album: album.title,
    items: files.map(({ relative, restore_key }) => ({ relative, restore_key })) };
  async function submit(data) {
    const response = await fetch('/api/library/organize', { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || '无法整理，请刷新后重试。');
    return result;
  }
  const moving = [];
  function checkPlayback() {
    if (moving.some(file => file.token === actions.current())) throw Error('请先切换到其他专辑或清空播放队列。');
  }
  let dismissed = false;
  dialog.onclose = () => { dismissed = true; };
  dialog.oncancel = event => { if (cancel.disabled) event.preventDefault(); };
  confirm.disabled = true;
  confirm.onclick = null;
  cancel.disabled = false;
  list.replaceChildren();
  summary.textContent = '正在核对文件…';
  dialog.showModal();
  try {
    const plan = await submit(body);
    if (dismissed || !dialog.open) return;
    for (const [i, row] of plan.rows.entries()) {
      const line = document.createElement('li'), path = document.createElement('small');
      path.textContent = row.relative;
      line.textContent = row.error || (row.unchanged ? '已在目标目录' : `→ ${row.destination}（附属文件 ${row.companions} 个）`);
      if (row.error) line.className = 'conflict';
      else if (!row.unchanged) moving.push(files[i]);
      line.prepend(path);
      list.append(line);
    }
    if (plan.rows.some(row => row.error)) throw Error('存在冲突，所有文件保留原位。请处理后重新预览。');
    if (!moving.length) throw Error('所有文件都已在目标目录。');
    checkPlayback();
    summary.textContent = `将移动 ${moving.length} 个音乐文件，涉及 ${albumAssociations(moving)}。`;
    confirm.disabled = false;
    confirm.onclick = async () => {
      confirm.disabled = cancel.disabled = true;
      try {
        checkPlayback();
        summary.textContent = '正在移动文件…';
        const result = await submit({ ...body, revision: plan.revision });
        const changes = new Map();
        for (const [i, row] of result.rows.entries()) {
          if (!row.unchanged) changes.set(FavoritesState.key(files[i]), { ...FavoritesState.metadata(files[i]),
            relative: row.destination, restore_key: row.new_key });
        }
        const warnings = [FavoritesState.relink(changes), PlaylistState.relink(changes)].filter(Boolean);
        await actions.moved(changes);
        dialog.close();
        actions.toast(warnings.length ? `文件已移动。${warnings.join(' ')}` : `已整理 ${changes.size} 个音乐文件`);
      } catch (error) {
        summary.textContent = error.message || '整理失败，请刷新曲库检查。';
        await actions.reload();
      } finally { cancel.disabled = false; }
    };
  } catch (error) {
    if (!dismissed) summary.textContent = error.message || '预览失败，请重试。';
  }
}
