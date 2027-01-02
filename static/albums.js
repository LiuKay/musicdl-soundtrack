'use strict';

// Each view owns a request. A delayed page or detail must never replace a newer selection.
function albumRequest() {
  let current;
  function cancel() {
    current?.abort();
    current = null;
  }
  async function load(url, success, failure) {
    cancel();
    const controller = current = new AbortController();
    const timer = setTimeout(() => controller.abort(), 16000);
    let data;
    try {
      const response = await fetch(url, { signal: controller.signal });
      data = await response.json();
      if (!response.ok) throw new Error();
    } catch {
      if (current === controller) failure(data?.error || '专辑目录暂时无法连接，请重试。');
      return;
    } finally { clearTimeout(timer); }
    if (current === controller) success(data);
  }
  return { load, cancel };
}

function albumItems(album) {
  return album.tracks.map((track, index) => {
    if (!track.id) return null;
    const identity = `album:${album.kind}:${album.id}:${track.id}`;
    return { identity, token: `${identity}:${index}`, source_id: 'MiguMusicClient', source_label: '咪咕音乐',
      song_name: track.title, singers: track.artist || album.artist, album: album.title, duration: track.duration };
  });
}

function albumArtwork(album) {
  const art = document.createElement('span');
  art.className = 'album-cover';
  art.textContent = '♫';
  art.setAttribute('aria-hidden', 'true');
  if (album.cover) {
    const img = document.createElement('img');
    img.alt = '';
    img.loading = 'lazy';
    img.onerror = () => img.remove();
    img.src = album.cover;
    art.append(img);
  }
  return art;
}

function createAlbumBrowser($, submit, actions) {
  const list = $('#albumResults'), grid = $('#albumGrid'), status = $('#albumStatus');
  const more = $('#albumMore'), sort = $('#albumSort'), wrap = $('#mainContent');
  const detail = $('#albumDetail'), info = $('#albumInfo'), back = $('#albumBack');
  const retry = $('#albumRetry'), note = $('#albumDetailStatus');
  const pages = albumRequest(), details = albumRequest();
  const cards = new Map();
  let query = '', page = 0, opener, position = 0, returnToSongs;
  let syncRows = () => {}, syncBookmark = () => {};
  const saved = $('#savedAlbums'), savedGrid = $('#savedAlbumGrid');

  function element(tag, className, text = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    return node;
  }
  function button(label, className, handler) {
    const node = element('button', className, label);
    node.type = 'button';
    node.onclick = handler;
    return node;
  }
  function refreshSaved() {
    const { items, error } = AlbumFavorites.read();
    saved.hidden = $('#openSavedAlbums').hidden = !items.length && !error;
    $('#savedAlbumCount').textContent = error || `收藏的专辑 · ${items.length}`;
    savedGrid.replaceChildren(...items.map(album => {
      const item = card(album);
      const remove = button('取消收藏', 'album-remove', () => {
        const result = AlbumFavorites.change([album], true);
        if (result.error) { status.textContent = result.error; return; }
        refreshSaved();
        (saved.hidden ? $('#searchInput') : $('#savedAlbumCount')).focus();
      });
      remove.setAttribute('aria-label', `取消收藏专辑 ${album.title}`);
      item.append(remove);
      return item;
    }));
    syncBookmark(items, error);
  }
  function renderDetail(album) {
    const header = element('div', 'album-header');
    const copy = element('div', 'album-copy');
    const count = album.tracks.length;
    copy.append(element('span', 'eyebrow', album.kind === '5' ? '咪咕音乐 · 数字专辑' : '咪咕音乐 · 专辑'),
      element('h1', '', album.title), element('p', 'album-artist', album.artist || '未知艺人'),
      element('p', 'album-meta', [album.date, album.label, album.language, `${count} 首`].filter(Boolean).join(' · ')));
    const items = albumItems(album), playable = items.filter(Boolean), rows = [];
    const controls = element('div', 'album-actions');
    const play = button('播放专辑', 'primary-button', () => actions.play(playable));
    const add = button('加入歌单', 'neutral-btn', () => actions.add(playable, album.title));
    play.disabled = add.disabled = !playable.length;
    const bookmark = button('收藏专辑', 'neutral-btn', () => {
      const remove = bookmark.getAttribute('aria-pressed') === 'true';
      const result = AlbumFavorites.change([album], remove);
      if (result.error) { note.textContent = result.error; return; }
      note.textContent = remove ? '已取消专辑收藏' : '已保存到「收藏的专辑」';
      refreshSaved();
    });
    syncBookmark = (items, error) => {
      const marked = items.some(a => AlbumFavorites.key(a) === AlbumFavorites.key(album));
      bookmark.setAttribute('aria-pressed', String(marked));
      bookmark.textContent = marked ? '已收藏专辑' : '收藏专辑';
      bookmark.disabled = !!error;
      if (error) note.textContent = error;
    };
    const state = AlbumFavorites.read();
    syncBookmark(state.items, state.error);
    const offline = button('保存离线目录', 'neutral-btn', async () => {
      offline.disabled = true;
      const message = element('p', 'album-meta', '正在保存目录和封面…');
      note.replaceChildren(message);
      try {
        message.textContent = await actions.save(album);
        offline.textContent = '更新离线目录';
      } catch { message.textContent = '保存失败，请检查本机存储权限和可用空间。'; }
      finally { offline.disabled = false; }
    });
    controls.append(play, bookmark, add, offline);
    copy.append(controls);
    header.append(albumArtwork(album), copy);
    info.replaceChildren(header);
    if (album.summary) {
      const description = element('details', 'album-description');
      description.append(element('summary', '', '专辑介绍'), element('p', '', album.summary));
      info.append(description);
    }
    if (album.total !== null && album.total !== count) {
      info.append(element('p', 'album-warning', `目录标注 ${album.total} 首，当前返回 ${count} 首。`));
    }
    if (!count) info.append(element('p', 'album-meta', '暂时没有可显示的曲目。'));
    const multiple = new Set(album.tracks.map(t => t.disc)).size > 1;
    let disc, tracks;
    if (count) info.append(element('p', 'album-meta album-hint', '优先播放本地录音，在线版本逐首查找。播放专辑时跳过不可用曲目。'));
    for (const [index, t] of album.tracks.entries()) {
      if (!tracks || t.disc !== disc) {
        disc = t.disc;
        tracks = element('ol', 'album-tracks');
        if (multiple) info.append(element('h2', 'album-disc', disc ? `Disc ${disc}` : '未标注碟号'));
        info.append(tracks);
      }
      const row = element('li', 'album-track');
      const item = items[index];
      const title = item ? button(t.title, 'album-track-name', () => actions.play(playable, item))
        : element('span', 'album-track-name', t.title);
      if (item) title.setAttribute('aria-label', `从此曲播放 ${t.title}`);
      const state = element('span', 'album-track-state', item ? '' : '缺少录音标识');
      const artist = element('span', 'album-meta', t.artist || album.artist);
      artist.append(state);
      row.append(element('span', 'album-index', t.number ? String(t.number).padStart(2, '0') : '—'),
        title, artist, element('span', 'album-length', t.duration || '—'));
      if (item) rows.push({ item, row, state });
      tracks.append(row);
    }
    syncRows = () => {
      for (const { item, row, state } of rows) {
        const { current, error, local } = actions.status(item);
        row.classList.toggle('playing', current);
        const text = error || (local ? '本地可用' : '');
        if (state.textContent !== text) state.textContent = text;
        state.classList.toggle('unavailable', !!error);
      }
    };
    syncRows();
  }
  function clearDetail() {
    syncRows = syncBookmark = () => {};
    info.replaceChildren();
  }
  function showList() {
    details.cancel();
    detail.hidden = true;
    returnToSongs = null;
    list.hidden = false;
    clearDetail();
  }
  function open(album, button, onReturn) {
    returnToSongs = onReturn;
    back.textContent = onReturn ? '← 返回歌曲列表' : '← 返回专辑列表';
    opener = button;
    position = wrap.scrollTop;
    clearDetail();
    list.hidden = true;
    detail.hidden = false;
    wrap.scrollTop = 0;
    back.focus({ preventScroll: true });
    retry.onclick = () => {
      retry.hidden = true;
      note.textContent = '正在读取专辑…';
      details.load(`/api/albums/migu/${album.kind}/${album.id}`, data => {
        if (album.recording && !data.tracks.some(t => t.id === album.recording)) {
          note.textContent = '这张数字专辑未列出原录音，无法确认关联。';
          return;
        }
        note.textContent = '';
        renderDetail(data);
      }, message => {
        note.textContent = message;
        retry.hidden = false;
      });
    };
    retry.onclick();
  }
  back.onclick = () => {
    const restore = returnToSongs;
    showList();
    if (restore) restore();
    else wrap.scrollTop = position;
    if (opener?.isConnected === false) ($('#savedAlbums').hidden ? $('#searchInput') : $('#savedAlbumCount')).focus();
    else opener?.focus({ preventScroll: true });
  };
  function card(album) {
    const item = document.createElement('li');
    const button = element('button', 'album-card');
    button.type = 'button';
    const meta = [album.artist, album.date.slice(0, 4)].filter(Boolean).join(' · ');
    button.title = [album.title, meta].filter(Boolean).join(' · ');
    button.append(albumArtwork(album), element('strong', '', album.title), element('span', 'album-meta', meta));
    button.onclick = () => open(album, button);
    item.append(button);
    return item;
  }
  function renderGrid() {
    const items = [...cards.values()];
    if (sort.value !== 'relevance') {
      const direction = sort.value === 'newest' ? -1 : 1;
      items.sort((a, b) => a.date && b.date ? direction * a.date.localeCompare(b.date) : Number(!a.date) - Number(!b.date));
    }
    grid.replaceChildren(...items.map(item => item.node));
  }
  sort.onchange = renderGrid;
  function loadPage() {
    const next = page + 1;
    more.disabled = true;
    if (page) more.textContent = '加载中…';
    status.textContent = page ? '正在加载更多专辑…' : '正在搜索专辑…';
    pages.load(`/api/albums/search?${new URLSearchParams({ q: query, page: next })}`, data => {
      page = next;
      const added = [];
      for (const album of data.albums) {
        const key = `${album.kind}:${album.id}`;
        if (cards.has(key)) continue;
        const node = card(album);
        cards.set(key, { date: album.date, node });
        added.push(node);
      }
      if (sort.value === 'relevance') grid.append(...added);
      else renderGrid();
      if (page > 1 && added.length && !list.hidden && !$('#albumView').hidden && !$('#searchView').hidden
          && (document.activeElement === document.body || document.activeElement === more)) {
        added[0].firstChild.focus({ preventScroll: true });
        added[0].scrollIntoView({ block: 'nearest' });
      }
      status.textContent = cards.size ? `已显示 ${cards.size} 张 · 目录共 ${data.total} 张` : '没有找到专辑，试试其他专辑名或歌手。';
      sort.hidden = cards.size < 2;
      more.hidden = !data.more;
      more.disabled = false;
      more.textContent = '加载更多专辑';
    }, message => {
      status.textContent = message;
      more.hidden = more.disabled = false;
      more.textContent = '重试';
    });
  }
  more.onclick = loadPage;
  for (const button of $('#albumIntro').querySelectorAll('button')) {
    button.onclick = () => submit(button.textContent);
  }
  function search(value) {
    if (!value) { $('#searchInput').focus(); return; }
    query = value;
    saved.open = false;
    showList();
    page = 0;
    cards.clear();
    grid.replaceChildren();
    wrap.scrollTop = 0;
    $('#albumHeading').textContent = value;
    $('#albumIntro').hidden = sort.hidden = more.hidden = true;
    loadPage();
  }
  refreshSaved();
  return {
    search, open, refreshSaved, syncRows: () => syncRows(), get query() { return query; },
    showSaved() {
      showList();
      saved.open = true;
      wrap.scrollTop = 0;
      $('#savedAlbumCount').focus();
    },
    leave() {
      if (returnToSongs) {
        showList();
        wrap.scrollTop = position;
      }
    },
  };
}
