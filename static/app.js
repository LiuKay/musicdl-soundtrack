'use strict';

/* ------------------------------------------------------------------ */
/* state + refs                                                        */
/* ------------------------------------------------------------------ */
const $ = (s) => document.querySelector(s);
const audio = $('#audio');
const tracks = new Map();          // token -> payload
let queue = [];                    // ordered tokens (play order)
let activeQueue = [];              // independent from search results
let libraryQueue = [];
let libraryReady;
let findLocal = SessionState.localLookup([]);
let playingFile = null; // Playback location only. The queue retains the original favorite.
let libraryRequestId = 0;
let libraryLoaded = false;
let libraryLoading = false;
let libraryErrorMessage = '';
let shuffleEnabled = false;
let shuffleOrder = [];
let repeatMode = 'off';            // off | all | one
const selectedTokens = new Set();
const downloadingTokens = new Set();
const batchTokens = new Set();
const formatTokens = new Set();
const sourceStates = new Map();
let batchDownloading = false;
let currentToken = null;
let searchES = null;
const sourceRetries = new Map();
let searchQuery = '';
let sources = [];
let desktopReady = false;
const downloadTasks = new Map();
let downloadPlanning = false;
let pendingDownloadRequests = 0;
let leaveWarningEnabled = false;
let markerTimer;
let markerRequestId = 0;
const savedSession = SessionState.read();
let searchHistory = savedSession.history;
let preferredSources = savedSession.sources;
let sessionReady = false;
let playbackRequest = 0;
let playbackController = null;
let refreshAttempted = false;
const searchRows = new Map();
const expandedVersions = new Set();
const downloadedSearchTokens = new Set();
let visibleSearchTokens = [];
let resultGroups = [];
let focusedResultToken = null;
let searchRenderFrame = null;
let onlineSearchDraft = '';
function syncSearchBarForView(view) {
  const input = $('#searchInput'), btn = $('#searchBtn');
  if (!input || !btn) return;
  if (view === 'library') {
    input.value = $('#librarySearch')?.value || '';
    input.placeholder = '在本地音乐中筛选歌名、歌手或专辑…';
    btn.hidden = true;
  } else if (view === 'favorites') {
    input.value = $('#favoritesSearch')?.value || '';
    input.placeholder = '在我的收藏中筛选歌名、歌手或专辑…';
    btn.hidden = true;
  } else {
    input.value = onlineSearchDraft;
    input.placeholder = $('#songView')?.hidden && view === 'search' ? '搜索专辑名或歌手' : '搜索歌曲或艺人 (⌘K)';
    btn.hidden = false;
  }
}
function syncNavCounts() {
  const libEl = $('#libraryNavCount'), favEl = $('#favoritesNavCount');
  if (libEl) {
    libEl.textContent = String(libraryQueue.length);
    libEl.hidden = !libraryQueue.length;
  }
  if (favEl) {
    const state = FavoritesState.read();
    const keys = new Set(state.items.map(FavoritesState.key));
    if (typeof PlaylistState === 'object') {
      const pl = PlaylistState.read();
      for (const list of pl.lists) {
        for (const item of list.items) keys.add(FavoritesState.key(item));
      }
    }
    favEl.textContent = String(keys.size);
    favEl.hidden = !keys.size;
  }
}
function readPreference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function writePreference(key, value) {
  try { localStorage.setItem(key, value); } catch { toast('无法保存偏好，当前会话仍可使用'); }
}
const formatPreference = $('#downloadFormatPreference');
const savedFormat = readPreference('soundtrack-download-format');
if (['mp3', 'flac', 'ask'].includes(savedFormat)) formatPreference.value = savedFormat;
formatPreference.onchange = () => {
  writePreference('soundtrack-download-format', formatPreference.value);
  scheduleDownloadMarkers();
};
for (const [id, key, choices] of [
  ['downloadNaming', 'soundtrack-download-naming', ['title-artist', 'artist-title', 'title']],
  ['downloadLayout', 'soundtrack-download-layout', ['source', 'artist', 'flat']]
]) {
  const control = $('#' + id), saved = readPreference(key);
  if (choices.includes(saved)) control.value = saved;
  control.onchange = () => writePreference(key, control.value);
}
function downloadOrganization() {
  return { layout: $('#downloadLayout').value, naming: $('#downloadNaming').value };
}

const rememberPosition = $('#rememberPosition');
rememberPosition.checked = readPreference('soundtrack-remember-position') !== '0';
rememberPosition.onchange = () => {
  writePreference('soundtrack-remember-position', rememberPosition.checked ? '1' : '0');
  if (!rememberPosition.checked) { pendingResume = null; saveSession(); }
};
const savedVolume = Number(readPreference('soundtrack-volume') ?? .75);
let volume = Number.isFinite(savedVolume) ? Math.max(0, Math.min(1, savedVolume)) : .75;
let pendingResume = null;
let lastPositionSave = 0;

const cacheToggle = $('#cacheToggle');
const cacheLimit = $('#cacheLimit');
const savedCacheLimit = readPreference('soundtrack-cache-limit');
cacheToggle.checked = readPreference('soundtrack-cache-enabled') === '1';
if ([...cacheLimit.options].some(o => o.value === savedCacheLimit)) cacheLimit.value = savedCacheLimit;
cacheToggle.onchange = () => writePreference('soundtrack-cache-enabled', cacheToggle.checked ? '1' : '0');
cacheLimit.onchange = () => writePreference('soundtrack-cache-limit', cacheLimit.value);
let cacheLoading = false;
function cacheSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
async function loadCache(clear = false) {
  if (cacheLoading) return;
  cacheLoading = true;
  try {
    if (clear && !await confirmCacheCleanup()) return;
    $('#clearCache').disabled = true;
    $('#refreshCache').disabled = true;
    $('#cacheStatus').textContent = clear ? '正在清理…' : '正在读取…';
    const response = await fetch('/api/cache', { method: clear ? 'DELETE' : 'GET' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '无法读取缓存');
    $('#cacheUsage').textContent = cacheSize(data.bytes);
    const busy = data.active_jobs ? `，${data.active_jobs} 首正在缓存（暂存 ${cacheSize(data.partial_bytes)}）` : '';
    $('#cacheStatus').textContent = `${data.files} 首已缓存${busy}。`;
    $('#clearCache').disabled = data.removable_files === 0;
    if (clear) {
      const result = `已清理 ${data.removed} 个文件，释放 ${cacheSize(data.freed_bytes)}`;
      const remaining = data.failed ? `；${data.failed} 个文件未能清理，请稍后重试` : '';
      const active = data.active_jobs ? '；正在缓存的歌曲已保留' : '';
      $('#cacheStatus').textContent = `${result}${remaining}${active}。`;
      toast(`${result}${remaining}${active}`);
    }
  } catch (error) {
    $('#cacheUsage').textContent = '暂时无法读取';
    $('#cacheStatus').textContent = error.message || '缓存管理失败，请重试';
  } finally {
    cacheLoading = false;
    $('#refreshCache').disabled = false;
  }
}
function confirmCacheCleanup() {
  const dialog = $('#cacheClearDialog');
  if (dialog.open) return Promise.resolve(false);
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'clear'), { once: true });
    dialog.showModal();
  });
}
function confirmMusicTrash(name) {
  const dialog = $('#musicTrashDialog');
  if (dialog.open) return Promise.resolve(false);
  $('#musicTrashName').textContent = `将“${name}”移至废纸篓？`;
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'trash'), { once: true });
    dialog.showModal();
  });
}
function confirmDownloadCancel() {
  const dialog = $('#downloadCancelDialog');
  if (!dialog?.showModal) return Promise.resolve(typeof confirm === 'function' ? confirm('取消这个任务？未完成的下载会停止并清理临时文件。') : true);
  if (dialog.open) return Promise.resolve(false);
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'cancel'), { once: true });
    dialog.showModal();
  });
}
$('#cacheManage').onclick = () => {
  const open = !$('#cachePanel').classList.contains('open');
  setPanel(open ? 'cachePanel' : null);
  if (open) loadCache();
};
$('#cacheClose').onclick = () => setPanel(null);
$('#refreshCache').onclick = () => loadCache();
$('#clearCache').onclick = () => loadCache(true);
const downloadConcurrency = $('#downloadConcurrency');
const savedDownloadConcurrency = readPreference('soundtrack-download-concurrency');
if ([...downloadConcurrency.options].some(o => o.value === savedDownloadConcurrency)) {
  downloadConcurrency.value = savedDownloadConcurrency;
}
async function syncDownloadConcurrency(showToast = false) {
  try {
    await fetch('/api/download/concurrency', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ concurrency: Number(downloadConcurrency.value) })
    }).then(r => r.json());
    writePreference('soundtrack-download-concurrency', downloadConcurrency.value);
    if (showToast) toast(`同时下载数：${downloadConcurrency.value}`);
  } catch {
    if (showToast) toast('无法更新同时下载数');
  }
}
downloadConcurrency.onchange = () => syncDownloadConcurrency(true);
syncDownloadConcurrency();

/* ------------------------------------------------------------------ */
/* sources / chips                                                     */
/* ------------------------------------------------------------------ */
async function loadSources() {
  try {
    const response = await fetch('/api/sources');
    if (!response.ok) throw new Error('sources unavailable');
    sources = await response.json();
  } catch {
    $('#sourceHelp').textContent = '音乐来源加载失败，请刷新重试。';
    toast('音乐来源加载失败，请刷新重试');
    return;
  }
  const wrap = $('#chips');
  wrap.innerHTML = '';
  preferredSources = SessionState.sourceSelection(preferredSources, sources);
  sources.forEach(src => {
    const selected = preferredSources.includes(src.id);
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip' + (selected ? ' on' : '');
    chip.dataset.id = src.id;
    chip.innerHTML = `<span class="dot" aria-hidden="true"></span><span>${esc(src.label)}</span><small class="source-health" aria-hidden="true"></small>`;
    chip.setAttribute('aria-pressed', String(selected));
    chip.onclick = () => {
      chip.classList.toggle('on');
      if (!document.querySelectorAll('.chip.on').length) chip.classList.add('on');
      chip.setAttribute('aria-pressed', String(chip.classList.contains('on')));
      preferredSources = activeSources();
      saveSession();
    };
    wrap.appendChild(chip);
  });
  $('#sourceHelp').textContent = '至少保留一个来源，搜索时同时查找。';
}
function activeSources() {
  return [...document.querySelectorAll('.chip.on')].map(c => c.dataset.id);
}

function saveSession() {
  if (!sessionReady) return;
  const valid = activeQueue.filter(token => tracks.has(token));
  let tokens = valid.slice(0, 200);
  if (valid.length > 200 && currentToken !== null) {
    const idx = valid.indexOf(currentToken);
    if (idx >= 200) {
      const start = Math.max(0, Math.min(idx - 100, valid.length - 200));
      tokens = valid.slice(start, start + 200);
    }
  }
  const saved = SessionState.write({
    version: 1, items: tokens.map(token => tracks.get(token)),
    current: currentToken === null ? null : tokens.indexOf(currentToken),
    order: shuffleOrder.map(token => tokens.indexOf(token)).filter(i => i >= 0),
    shuffle: shuffleEnabled, repeat: repeatMode, history: searchHistory, sources: preferredSources,
    position: rememberPosition.checked ? (pendingResume?.token === currentToken ? pendingResume.position : audio.currentTime || 0) : 0
  });
  $('#queueSaveStatus').textContent = saved
    ? (valid.length > 200 ? '自动保留当前曲目附近 200 首，恢复后暂停' : '自动保留前 200 首，恢复后暂停')
    : '无法保存记录，当前会话仍可使用';
}

function rememberSearch(query) {
  searchHistory = [query.slice(0, 200), ...searchHistory.filter(q => q !== query.slice(0, 200))].slice(0, 10);
  renderHistory(); saveSession();
}

function renderHistory() {
  $('#searchHistory').hidden = !searchHistory.length;
  const list = $('#historyList');
  list.replaceChildren();
  searchHistory.forEach(query => {
    const item = document.createElement('span');
    item.className = 'history-item';
    item.innerHTML = `<button class="history-search" type="button">${esc(query)}</button><button class="history-remove" type="button" aria-label="移除搜索记录 ${esc(query)}">×</button>`;
    item.querySelector('.history-search').onclick = () => { $('#searchInput').value = query; runSearch(); };
    item.querySelector('.history-remove').onclick = () => {
      searchHistory = searchHistory.filter(q => q !== query); renderHistory(); saveSession();
    };
    list.appendChild(item);
  });
}
$('#clearHistory').onclick = () => { searchHistory = []; renderHistory(); saveSession(); };

function restoreSession() {
  savedSession.items.forEach((t, i) => {
    const token = `saved-${i}`;
    tracks.set(token, { ...t, token, pendingResolution: true });
    activeQueue.push(token);
  });
  currentToken = savedSession.current === null ? null : activeQueue[savedSession.current];
  if (currentToken && savedSession.position > 0 && rememberPosition.checked) {
    pendingResume = { token: currentToken, position: savedSession.position };
  }
  shuffleOrder = savedSession.order.map(i => activeQueue[i]);
  shuffleEnabled = savedSession.shuffle;
  repeatMode = savedSession.repeat;
  $('#shuffleBtn').setAttribute('aria-pressed', String(shuffleEnabled));
  $('#stageShuffleBtn')?.setAttribute('aria-pressed', String(shuffleEnabled));
  syncRepeatMode();
  syncPlayIcon(false);
  if (currentToken) showNowPlaying(currentToken, tracks.get(currentToken));
  renderHistory();
  sessionReady = true;
  renderQueue();
}

/* ------------------------------------------------------------------ */
/* search (real-time SSE stream) + unified top bar                     */
/* ------------------------------------------------------------------ */
function playAlbum(items, first) {
  const tokens = items.map(item => {
    if (!tracks.has(item.token)) tracks.set(item.token, { ...item, pendingResolution: true });
    return item.token;
  });
  if (shuffleEnabled) $('#shuffleBtn').click();
  if (repeatMode === 'one') $('#repeatBtn').click();
  play(first?.token || tokens[0], tokens, false, first ? 0 : tokens.length - 1);
  pruneTracks();
}
const localAlbums = createLocalAlbums($, {
  render: renderLibrary,
  current: () => playingFile?.token || currentToken,
  play(rows, first) {
    // Separate positions allow the same local recording to occur on two discs.
    const tokens = rows.map(({ file }, index) => {
      const token = `disc-${index}-${file.token}`;
      tracks.set(token, { ...file, token, pendingResolution: true });
      return token;
    });
    if (shuffleEnabled) $('#shuffleBtn').click();
    if (repeatMode === 'one') $('#repeatBtn').click();
    play(tokens[first ? rows.indexOf(first) : 0], tokens);
    pruneTracks();
  },
  organize: (album, rows) => organizeLocalAlbum($, album, rows, {
    current: () => playingFile?.token || currentToken, moved: relinkQueue, toast, reload: loadLibrary
  })
});
const albumBrowser = createAlbumBrowser($, searchAlbums, {
  play: playAlbum,
  save: album => localAlbums.save(album),
  add: (items, name) => openPlaylistDialog('add', items, name),
  status(item) {
    const current = tracks.get(currentToken);
    const active = current?.identity === item.identity && (!current.token.startsWith('album:') || item.token === currentToken);
    const queued = active ? current : tracks.get(item.token);
    return { current: active, error: queued?.resolveError, local: !!findLocal(queued || item) };
  }
});
$('#openSavedAlbums').onclick = () => {
  setView('search');
  if ($('#albumView').hidden) switchSearchMode(true);
  albumBrowser.showSaved();
};
let songDraft = '', songScroll = 0, albumScroll = 0;
function switchSearchMode(albums) {
  const wrap = $('#mainContent');
  if (albums) {
    songDraft = onlineSearchDraft;
    songScroll = wrap.scrollTop;
    onlineSearchDraft = albumBrowser.query || songDraft;
  } else {
    albumBrowser.leave();
    albumScroll = wrap.scrollTop;
    onlineSearchDraft = songDraft;
  }
  $('#albumMode').setAttribute('aria-pressed', String(albums));
  $('#songMode').setAttribute('aria-pressed', String(!albums));
  $('#songView').hidden = albums;
  $('#albumView').hidden = !albums;
  $('#searchBtn').disabled = !albums && !!searchES;
  syncSearchBarForView('search');
  wrap.scrollTop = albums ? albumScroll : songScroll;
}
function searchAlbums(value) {
  onlineSearchDraft = $('#searchInput').value = value.trim();
  albumBrowser.search(onlineSearchDraft);
}
$('#albumMode').onclick = () => {
  if ($('#albumView').hidden) {
    const changed = onlineSearchDraft.trim() && onlineSearchDraft !== songDraft;
    switchSearchMode(true);
    if (changed || (!albumBrowser.query && songDraft.trim())) searchAlbums(songDraft);
  }
  if (!onlineSearchDraft) $('#searchInput').focus();
};
$('#songMode').onclick = () => {
  if ($('#songView').hidden) switchSearchMode(false);
};
$('#searchForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const view = document.body.dataset.view || 'search';
  if (view === 'library') { $('#librarySearch').value = $('#searchInput').value; renderLibrary(); return; }
  if (view === 'favorites') { $('#favoritesSearch').value = $('#searchInput').value; renderFavorites(); return; }
  if (view === 'search' && $('#songView').hidden) { searchAlbums($('#searchInput').value); return; }
  onlineSearchDraft = $('#searchInput').value;
  runSearch();
});
$('#searchInput').addEventListener('input', () => {
  const view = document.body.dataset.view || 'search';
  if (view === 'library') { $('#librarySearch').value = $('#searchInput').value; renderLibrary(); }
  else if (view === 'favorites') { $('#favoritesSearch').value = $('#searchInput').value; renderFavorites(); }
  else onlineSearchDraft = $('#searchInput').value;
});
document.querySelectorAll('[data-query]').forEach(button => {
  button.onclick = () => { onlineSearchDraft = button.dataset.query; $('#searchInput').value = button.dataset.query; runSearch(); };
});
$('#browseButton').onclick = () => {
  setView('search');
  if (window.matchMedia?.('(pointer: fine)').matches) $('#searchInput').focus();
};

function setView(view) {
  const previous = document.body.dataset.view || 'search';
  if (previous === 'search' && typeof onlineSearchDraft === 'string' && $('#searchInput')?.value !== undefined) {
    onlineSearchDraft = $('#searchInput').value;
  }
  setPanel(null);
  for (const [name, button] of [['search', 'browseButton'], ['library', 'libraryButton'], ['favorites', 'favoritesButton'], ['settings', 'settingsButton']]) {
    const selected = view === name;
    $('#' + name + 'View').hidden = !selected;
    $('#' + button).classList.toggle('selected', selected);
    if (selected) $('#' + button).setAttribute('aria-current', 'page');
    else $('#' + button).removeAttribute('aria-current');
  }
  document.body.dataset.view = view;
  if (typeof syncSearchBarForView === 'function') syncSearchBarForView(view);
  $('.results-wrap').scrollTop = 0;
}

async function openLibrary() {
  setView('library');
  $('#libraryTitle')?.focus();
  await loadLibrary();
}
$('#libraryButton').onclick = $('#openLocalLibrary').onclick = openLibrary;
$('#settingsButton').onclick = () => {
  setView('settings');
  if ($('#updateDot').hidden) $('#settingsTitle').focus();
  else {
    const action = $('#updateDownload').hidden ? $('#releaseLink') : $('#updateDownload');
    action.focus();
    action.scrollIntoView({ block: 'center' });
  }
};

/* Favorites retain metadata, while playback reuses exact-identity resolution. */
function updateFavoriteCurrent() {
  const track = tracks.get(currentToken), button = $('#favoriteCurrent');
  const state = FavoritesState.read();
  const hasKey = Boolean(FavoritesState.key(track));
  const saved = !!track && state.items.some(item => FavoritesState.key(item) === FavoritesState.key(track));
  const label = `${saved ? '取消收藏' : '收藏'} ${track?.song_name || '当前歌曲'}`;
  const title = state.error || (!hasKey ? '需要可靠曲目信息才能收藏' : (saved ? '取消收藏' : '收藏当前歌曲'));
  button.disabled = !hasKey || !!state.error;
  button.setAttribute('aria-pressed', String(saved));
  button.setAttribute('aria-label', label);
  button.title = title;
  const stageFav = $('#stageFavoriteBtn');
  if (stageFav && stageFav !== button) {
    stageFav.disabled = button.disabled;
    stageFav.setAttribute('aria-pressed', String(saved));
    stageFav.setAttribute('aria-label', label);
    stageFav.title = title;
    const text = stageFav.querySelector?.('span');
    if (text) text.textContent = saved ? '已收藏' : '收藏';
  }
  const plError = typeof PlaylistState === 'object' ? Boolean(PlaylistState.read().error) : false;
  for (const id of ['#playlistCurrent', '#stagePlaylistBtn']) {
    const plBtn = $(id);
    if (plBtn && plBtn !== button) {
      plBtn.disabled = !hasKey || plError;
      plBtn.title = plError ? '歌单暂不可用' : (!hasKey ? '需要可靠曲目信息才能加入歌单' : '加入歌单');
    }
  }
}

function favoriteResult(result) {
  if (document.body.dataset.view === 'favorites') renderFavorites();
  else syncNavCounts();
  updateFavoriteCurrent();
  if (result.error) toast(result.error);
  else if (result.removed) toast('已取消收藏，音乐文件和播放队列仍保留');
  else toast(`新增 ${result.added || 0} 首收藏${result.skipped ? `；${result.skipped} 首缺少可靠身份` : '，重复项已跳过'}`);
}

function filteredFavorites(items) {
  const terms = $('#favoritesSearch').value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return items.filter(item => terms.every(term => `${item.song_name} ${item.singers} ${item.album}`.toLocaleLowerCase().includes(term)));
}

function playFavorites(items, index = null) {
  if (!items.length) return;
  // Reuse aliases already in the queue; never replace a currently resolving track.
  const tokens = items.map(item => {
    const token = 'favorite-' + encodeURIComponent(FavoritesState.key(item));
    if (!tracks.has(token)) tracks.set(token, { ...item, token, pendingResolution: true });
    return token;
  });
  if (index === null && SessionState.albumContentId(items[0])) play(tokens[0], tokens, false, tokens.length - 1);
  else play(tokens[index ?? 0], tokens);
}

let playlistId = '';
function openPlaylistDialog(action, candidates = [], suggestedName = '') {
  const dialog = $('#playlistDialog'), target = $('#playlistTarget'), name = $('#playlistName');
  if (dialog.open) return;
  const { lists, error } = PlaylistState.read();
  if (error) { toast(error); return; }
  const current = lists.find(list => list.id === playlistId);
  const adding = action === 'add', deleting = action === 'delete';
  if (!adding && action !== 'create' && !current) return;
  const titles = { create: '新建歌单', add: '加入歌单', rename: '重命名歌单', delete: '删除歌单' };
  $('#playlistDialogTitle').textContent = titles[action];
  $('#playlistConfirm').textContent = deleting ? '确认删除' : adding ? '加入' : '保存';
  $('#playlistMessage').textContent = deleting
    ? `删除「${current.name}」及其中 ${current.items.length} 条记录？其他歌单、收藏、文件和播放队列均保留。`
    : adding ? `已选 ${candidates.length} 首，自动跳过歌单中的重复曲目。` : '歌单仅保存在当前设备。';
  $('#playlistError').hidden = true;
  $('#playlistTargetLabel').hidden = !adding;
  target.replaceChildren(...lists.map(list => new Option(list.name, list.id)), new Option('＋ 新建歌单', ''));
  name.value = action === 'rename' ? current.name : suggestedName.slice(0, 100);
  target.onchange = () => {
    name.disabled = $('#playlistNameLabel').hidden = deleting || (adding && !!target.value);
    $('#playlistError').hidden = true;
  };
  target.onchange();
  $('#playlistCancel').onclick = () => dialog.close();
  if ($('#playlistClose')) $('#playlistClose').onclick = () => dialog.close();
  $('#playlistForm').onsubmit = event => {
    event.preventDefault();
    const operation = adding && !target.value ? 'create' : action;
    const id = operation === 'create' ? '' : adding ? target.value : current.id;
    const result = PlaylistState.change(operation, id, name.value, candidates);
    if (result.error) {
      $('#playlistError').textContent = result.error;
      $('#playlistError').hidden = false;
      return;
    }
    dialog.close();
    if (!adding) selectPlaylist(deleting ? '' : result.id);
    else {
      if (document.body.dataset.view === 'favorites') renderFavorites();
      toast(`已加入 ${result.added} 首，跳过 ${candidates.length - result.added} 首`);
    }
  };
  dialog.showModal();
  (deleting ? $('#playlistCancel') : adding && lists.length ? target : name).focus();
}

function selectPlaylist(id) {
  playlistId = id;
  $('#favoritesSearch').value = $('#searchInput').value = '';
  $('.results-wrap').scrollTop = 0;
  renderFavorites();
}

function currentCollection(favorites) {
  const { lists, error } = PlaylistState.read();
  const current = lists.find(list => list.id === playlistId);
  const combined = playlistId === '*' && lists.length > 0;
  if (!current && !combined) playlistId = '';
  const picker = $('#playlistPicker');
  picker.replaceChildren(new Option('我的收藏', ''));
  if (lists.length) picker.add(new Option('全部歌单 · 去重', '*'));
  for (const list of lists) picker.add(new Option(`${list.name} (${list.items.length})`, list.id));
  picker.value = playlistId;
  $('#playlistRename').hidden = $('#playlistDelete').hidden = !current;
  $('#playlistCreate').disabled = !!error;
  if (document.body.dataset.view === 'favorites') {
    $('#searchInput').placeholder = playlistId ? '在歌单中筛选歌名、歌手或专辑…' : '在我的收藏中筛选歌名、歌手或专辑…';
  }
  $('#favoritesTitle').textContent = current?.name || (combined ? '全部歌单' : '我的收藏');
  if (combined) return { items: PlaylistState.combined(lists), error };
  return current || { ...favorites, error: favorites.error || error };
}

function renderFavorites() {
  const favorites = FavoritesState.read();
  const playlists = PlaylistState.read();
  const state = currentCollection(favorites);
  const selectedId = playlistId;
  const query = $('#favoritesSearch').value.trim();
  const localOnly = $('#favoritesLocalOnly').checked;
  const list = $('#favoritesList');
  const available = state.items.filter(item => findLocal(item));
  const items = filteredFavorites(localOnly ? available : state.items);
  const favKeys = new Set(favorites.items.map(FavoritesState.key));
  const membership = new Map();
  if (selectedId === '*') {
    for (const pl of playlists.lists) {
      for (const entry of pl.items) {
        const k = FavoritesState.key(entry);
        if (!membership.has(k)) membership.set(k, []);
        membership.get(k).push(pl.name);
      }
    }
  }
  $('#clearFavoritesFilter').hidden = !query && !localOnly;
  // Preserve a focused row action when another tab updates the collection.
  const focused = document.activeElement?.closest('#favoritesList button');
  const focusedKey = focused?.dataset.favoriteKey, action = focused?.dataset.action;
  list.replaceChildren();
  $('#favoritesError').hidden = !state.error;
  $('#favoritesError').textContent = state.error || '';
  const status = libraryErrorMessage ? '本地状态未更新' : !libraryLoaded ? '正在读取本地音乐…' : `${available.length} 首本地可用`;
  $('#favoritesCount').textContent = `${items.length} / ${state.items.length} 首 · ${status}`;
  $('#playFavorites').disabled = !items.length;
  $('#playFavorites').onclick = () => playFavorites(items);
  const fragment = document.createDocumentFragment();
  items.forEach((item, index) => {
    const row = document.createElement('li');
    const itemKey = FavoritesState.key(item);
    row.dataset.favoriteKey = itemKey;
    const active = Boolean(currentToken && FavoritesState.key(tracks.get(currentToken)) === itemKey);
    row.className = 'favorite-item' + (active ? ' playing' : '');
    const cover = document.createElement('div');
    cover.className = 'r-cover';
    cover.innerHTML = `<span class="ph" aria-hidden="true">♪</span><span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>`;
    const meta = document.createElement('div'); meta.className = 'favorite-meta';
    const name = document.createElement('strong');
    name.className = 'favorite-title';
    name.textContent = item.song_name;
    const detail = document.createElement('small');
    const badge = document.createElement('span');
    const local = findLocal(item);
    const format = (local?.ext || item.ext || 'audio').toUpperCase();
    badge.className = 'badge-pill ' + (format === 'FLAC' ? 'badge-lossless' : 'badge-quality');
    badge.textContent = format;
    const availability = document.createElement('span');
    availability.className = local ? 'local-available' : '';
    availability.textContent = local ? '✓ 本地可用' : !libraryLoaded || libraryErrorMessage ? '本地待确认'
      : item.local ? '文件已更改或移走' : '需联网';
    const info = document.createElement('span');
    info.textContent = [item.singers, item.album, item.local ? '本地文件' : (sources.find(source => source.id === item.source_id)?.label || item.source_id)].filter(Boolean).join(' · ');
    detail.append(badge, availability, info);
    if (selectedId === '*' && membership.has(itemKey)) {
      const tags = document.createElement('span');
      tags.className = 'playlist-tags';
      for (const plName of membership.get(itemKey)) {
        const tag = document.createElement('span');
        tag.className = 'playlist-tag';
        tag.textContent = plName;
        tags.append(tag);
      }
      detail.append(tags);
    }
    meta.append(name, detail);
    row.append(cover, meta);
    const actions = document.createElement('div'); actions.className = 'favorite-actions';
    const addAction = (actionName, text, label, callback, cls = 'neutral-btn') => {
      const button = document.createElement('button'); button.type = 'button'; button.textContent = text;
      button.className = cls;
      button.dataset.favoriteKey = itemKey; button.dataset.action = actionName;
      button.setAttribute('aria-label', `${label} ${item.song_name}`); button.onclick = callback;
      actions.append(button);
      return button;
    };
    addAction('play', '播放', '播放', () => playFavorites(items, index));
    addAction('find', item.local ? '本地音乐' : '重新查找', item.local ? '查看本地音乐' : '重新查找', () => {
      if (item.local) openLibrary();
      else {
        onlineSearchDraft = `${item.song_name} ${item.singers}`.trim();
        $('#searchInput').value = onlineSearchDraft;
        runSearch(sources.some(source => source.id === item.source_id) ? [item.source_id] : null);
      }
    });
    if (selectedId) {
      const isFav = favKeys.has(itemKey);
      const favBtn = addAction('fav', isFav ? '已收藏' : '收藏', isFav ? '取消收藏' : '收藏',
        () => toggleTrackFavorite(item), 'neutral-btn fav-toggle');
      favBtn.setAttribute('aria-pressed', String(isFav));
      favBtn.disabled = Boolean(favorites.error);
    }
    addAction('add', '加入歌单', '加入歌单', () => openPlaylistDialog('add', [item]));
    if (!selectedId) {
      addAction('remove', '取消收藏', '取消收藏', () => favoriteResult(FavoritesState.remove(item)));
    } else if (selectedId !== '*') {
      if (!query && !localOnly && items.length > 1) {
        const up = addAction('up', '上移', '上移', () => {
          const result = PlaylistState.change('move', selectedId, '', [item, -1]);
          if (result.error) toast(result.error); else renderFavorites();
        });
        up.disabled = index === 0;
        const down = addAction('down', '下移', '下移', () => {
          const result = PlaylistState.change('move', selectedId, '', [item, 1]);
          if (result.error) toast(result.error); else renderFavorites();
        });
        down.disabled = index === items.length - 1;
      }
      addAction('remove', '移出', '从歌单移出', () => {
        const result = PlaylistState.change('remove', selectedId, '', [item]);
        if (result.error) toast(result.error);
        else renderFavorites();
      });
    }
    row.append(actions); fragment.append(row);
  });
  list.append(fragment);
  if (typeof syncNavCounts === 'function') syncNavCounts();
  if (!items.length) {
    const empty = document.createElement('li'); empty.className = 'dl-empty';
    empty.textContent = state.error ? '暂不可用，原记录仍保留'
      : localOnly && !available.length ? (libraryErrorMessage || (libraryLoaded ? '没有本地可用的歌曲，清除筛选可查看全部歌曲。' : '正在读取本地音乐…'))
      : state.items.length ? '没有匹配的歌曲，试试其他关键词'
      : selectedId ? '在搜索结果或收藏中选择「加入歌单」来添加歌曲。' : '还没有收藏。在搜索结果勾选歌曲后点击「收藏所选」。';
    list.append(empty);
  }
  if (focusedKey) {
    const buttons = [...list.querySelectorAll('button')];
    (buttons.find(button => button.dataset.favoriteKey === focusedKey && button.dataset.action === action)
      || buttons[0] || $('#playlistPicker')).focus();
  }
}

$('#playlistPicker').onchange = event => selectPlaylist(event.target.value);
$('#playlistCreate').onclick = () => openPlaylistDialog('create');
$('#playlistRename').onclick = () => openPlaylistDialog('rename');
$('#playlistDelete').onclick = () => openPlaylistDialog('delete');
$('#favoritesLocalOnly').onchange = renderFavorites;
$('#clearFavoritesFilter').onclick = () => {
  $('#favoritesLocalOnly').checked = false;
  $('#favoritesSearch').value = '';
  if (document.body.dataset.view === 'favorites') $('#searchInput').value = '';
  renderFavorites();
};
$('#exportPlaylists').onclick = () => {
  const backup = PlaylistState.exportBackup();
  if (backup.error) { toast(backup.error); return; }
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `soundtrack-playlists-${new Date().toISOString().slice(0, 10)}.json`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`已导出 ${backup.favorites.length} 首收藏与 ${backup.playlists.length} 个歌单`);
};
$('#importPlaylists').onclick = () => {
  const input = $('#importPlaylistsInput');
  input.value = '';
  input.click();
};
$('#importPlaylistsInput').onchange = async event => {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const res = PlaylistState.importBackup(text);
    if (res.error) { toast(res.error); return; }
    renderFavorites();
    updateFavoriteCurrent();
    albumBrowser.refreshSaved();
    toast(`导入完成：新增 ${res.favoritesAdded} 首收藏、${res.albumsAdded} 张专辑，新建 ${res.playlistsCreated} 个歌单，更新 ${res.playlistsUpdated} 个歌单`);
  } catch {
    toast('读取备份文件失败');
  }
};
$('#playlistSelected').onclick = () => openPlaylistDialog('add', queue.filter(token => selectedTokens.has(token)).map(token => tracks.get(token)));
$('#favoritesButton').onclick = () => { setView('favorites'); renderFavorites(); updateFavoriteCurrent(); $('#favoritesTitle')?.focus(); };
$('#favoritesSearch').addEventListener('input', () => renderFavorites());
$('#favoriteSelected').onclick = () => favoriteResult(FavoritesState.add(queue.filter(token => selectedTokens.has(token)).map(token => tracks.get(token))));
$('#favoriteCurrent').onclick = () => {
  const track = tracks.get(currentToken);
  if (!track) return;
  toggleTrackFavorite(track);
};
if ($('#stageFavoriteBtn')) $('#stageFavoriteBtn').onclick = () => $('#favoriteCurrent').click();
const addCurrentToPlaylist = () => {
  const track = tracks.get(currentToken);
  if (track) openPlaylistDialog('add', [track]);
};
if ($('#playlistCurrent')) $('#playlistCurrent').onclick = addCurrentToPlaylist;
if ($('#stagePlaylistBtn')) $('#stagePlaylistBtn').onclick = addCurrentToPlaylist;
if ($('#stageQueueBtn')) $('#stageQueueBtn').onclick = () => { renderQueue(); setPanel('queuePanel'); };
window.addEventListener('storage', event => {
  if (event.key === null || event.key === AlbumFavorites.storageKey) albumBrowser.refreshSaved();
  if (event.key === null || event.key === FavoritesState.storageKey || event.key === PlaylistState.storageKey) {
    if (document.body.dataset.view === 'favorites') renderFavorites();
    else syncNavCounts();
    updateFavoriteCurrent();
  }
});

function showSearchMessage(title, message) {
  $('#resultsHead').hidden = true;
  $('#placeholder').hidden = false;
  $('#placeholder h2').textContent = title;
  $('#placeholder p').textContent = message;
}

function runSearch(sourceOverride = null) {
  const q = $('#searchInput').value.trim();
  if (!q) return;
  if ($('#songView').hidden) switchSearchMode(false);
  if (typeof onlineSearchDraft === 'string') onlineSearchDraft = q;
  rememberSearch(q);
  setView('search');
  $('#searchInput').value = q;
  if (searchES) { searchES.close(); searchES = null; }
  sourceRetries.forEach(es => es.close());
  sourceRetries.clear();
  searchQuery = q;

  queue = [];
  searchRows.clear(); expandedVersions.clear(); downloadedSearchTokens.clear();
  visibleSearchTokens = []; resultGroups = []; focusedResultToken = null;
  $('#searchFilters').hidden = true;
  $('#searchFilterEmpty').hidden = true;
  if ($('#searchFilterCount')) $('#searchFilterCount').textContent = '';
  selectedTokens.clear();
  pruneTracks();
  updateSelection();
  sourceStates.clear();
  $('#results').innerHTML = '';
  $('#pageTitle').textContent = q;
  $('.results-wrap').scrollTop = 0;
  $('#placeholder').hidden = true;
  $('#resultsHead').hidden = false;
  $('#searchBtn').disabled = true;

  const srcs = sourceOverride || activeSources();
  srcs.forEach(id => setSourceState(id, 'busy', '等待响应'));
  const pending = new Set(srcs);
  let finished = false;
  setStatus(true, '搜索中…');

  const url = `/api/search?q=${encodeURIComponent(q)}&sources=${srcs.join(',')}`;
  const es = new EventSource(url);
  searchES = es;

  es.addEventListener('result', (ev) => {
    if (searchES !== es) return;
    const t = JSON.parse(ev.data);
    tracks.set(t.token, t);
    queue.push(t.token);
    addRow(t);
    updateSelection();
    setStatus(true, `已找到 ${queue.length} 个版本…`);
  });
  es.addEventListener('source_start', (ev) => {
    if (searchES !== es) return;
    setSourceState(JSON.parse(ev.data).source, 'busy', '搜索中');
  });
  es.addEventListener('source_done', (ev) => {
    if (searchES !== es) return;
    const d = JSON.parse(ev.data);
    pending.delete(d.source);
    setSourceState(d.source, d.timed_out || d.error_count ? 'warning' : 'done',
      `${d.count || 0} 首${d.timed_out ? ' · 超时' : d.error_count ? ' · 部分请求失败' : ' · 完成'}`);
  });
  es.addEventListener('source_error', (ev) => {
    if (searchES !== es) return;
    const d = JSON.parse(ev.data);
    pending.delete(d.source);
    setSourceState(d.source, 'error', sourceErrorMessage(d));
  });
  es.addEventListener('done', () => {
    if (searchES !== es) return;
    finished = true;
    es.close(); searchES = null;
    $('#searchBtn').disabled = false;
    renderSearchResults();
    scheduleDownloadMarkers();
    if (queue.length === 0) {
      const failed = [...sourceStates.values()].some(s => ['error', 'warning'].includes(s.state));
      showSearchMessage(failed ? '部分来源未能完成搜索' : '没有找到结果',
        failed ? '查看上方来源状态，稍后重试或换个音乐来源。' : '换个关键词，或启用更多音乐来源再试试。');
      setStatus(sourceRetries.size > 0, sourceRetries.size ? '重试中…' : '');
    } else {
      setStatus(sourceRetries.size > 0, `共 ${queue.length} 个版本`);
    }
  });
  es.onerror = () => {
    if (finished || searchES !== es) return;
    pending.forEach(id => setSourceState(id, 'error', '连接中断'));
    es.close(); searchES = null;
    $('#searchBtn').disabled = false;
    if (queue.length > 0) renderSearchResults();
    setStatus(sourceRetries.size > 0, queue.length ? `共 ${queue.length} 个版本` : '');
    if (queue.length === 0) showSearchMessage('连接暂时中断', '可重试失败来源，或切换音乐来源后再试。');
  };
}

function retrySource(id) {
  if (!searchQuery || sourceRetries.has(id) || !['error', 'warning'].includes(sourceStates.get(id)?.state)) return;
  const es = new EventSource(`/api/search?q=${encodeURIComponent(searchQuery)}&sources=${encodeURIComponent(id)}`);
  sourceRetries.set(id, es);
  setSourceState(id, 'busy', '重试中');
  setStatus(true, `已找到 ${queue.length} 个版本…`);
  const current = () => sourceRetries.get(id) === es;
  const finish = () => {
    if (!current()) return;
    es.close(); sourceRetries.delete(id);
    renderSourceStates();
    setStatus(Boolean(searchES) || sourceRetries.size > 0, queue.length ? `共 ${queue.length} 个版本` : '');
    scheduleDownloadMarkers();
  };
  es.addEventListener('result', ev => {
    if (!current()) return;
    const t = JSON.parse(ev.data);
    if (t.source_id !== id) return;
    if (queue.some(token => {
      const old = tracks.get(token);
      return token === t.token || (t.identity && old?.source_id === id && old.identity === t.identity);
    })) return;
    tracks.set(t.token, t); queue.push(t.token);
    $('#placeholder').hidden = true;
    $('#resultsHead').hidden = false;
    addRow(t); updateSelection();
    setStatus(true, `已找到 ${queue.length} 个版本…`);
  });
  es.addEventListener('source_done', ev => {
    if (!current()) return;
    const d = JSON.parse(ev.data);
    if (d.source !== id) return;
    setSourceState(id, d.timed_out || d.error_count ? 'warning' : 'done',
      `${d.count || 0} 首${d.timed_out ? ' · 超时' : d.error_count ? ' · 部分请求失败' : ' · 完成'}`);
  });
  es.addEventListener('source_error', ev => {
    if (current()) setSourceState(id, 'error', sourceErrorMessage(JSON.parse(ev.data)));
  });
  es.addEventListener('done', () => {
    if (!current()) return;
    if (sourceStates.get(id)?.state === 'busy') setSourceState(id, 'error', '未收到来源结果');
    finish();
    if (!queue.length && !searchES && !sourceRetries.size) showSearchMessage('没有找到结果', '可重试失败来源，或换个关键词。');
  });
  es.onerror = () => {
    if (!current()) return;
    setSourceState(id, 'error', '连接中断'); finish();
  };
}

function sourceErrorMessage(error) {
  return error.code === 'initialization_failed'
    ? '初始化失败，请检查缓存目录权限或更新应用'
    : '连接失败，请重试';
}

function setSourceState(id, state, text) {
  sourceStates.set(id, { state, text });
  const chip = [...document.querySelectorAll('.chip')].find(chip => chip.dataset.id === id);
  if (chip) {
    const label = sources.find(source => source.id === id)?.label || id;
    chip.dataset.health = state;
    chip.title = `${label} · ${state === 'busy' ? '搜索中' : '最近一次搜索：' + text}`;
    chip.querySelector('.source-health').textContent = state === 'busy' ? '…' : state === 'done' ? '可用' : '异常';
  }
  renderSourceStates();
}

function renderSourceStates() {
  const wrap = $('#sourceStatusList');
  for (const child of [...wrap.children]) {
    if (!sourceStates.has(child.dataset.source)) child.remove();
  }
  sourceStates.forEach(({ state, text }, id) => {
    let status = [...wrap.children].find(child => child.dataset.source === id);
    if (!status) {
      status = document.createElement('span');
      status.dataset.source = id;
      status.tabIndex = -1;
      const label = document.createElement('span');
      label.setAttribute('role', 'status');
      label.setAttribute('aria-atomic', 'true');
      status.appendChild(label);
      wrap.appendChild(status);
    }
    status.className = 'source-state ' + state;
    const label = status.firstElementChild;
    const message = `${sources.find(s => s.id === id)?.label || id} · ${text}`;
    if (label.textContent !== message) label.textContent = message;
    let retry = status.querySelector('button');
    const retrying = sourceRetries.has(id);
    if (['error', 'warning'].includes(state) || retrying) {
      if (!retry) {
        retry = document.createElement('button');
        retry.type = 'button';
        retry.onclick = () => retrySource(id);
        status.appendChild(retry);
      }
      retry.textContent = retrying ? '重试中…' : '重试';
      retry.setAttribute('aria-label', `重试 ${sources.find(s => s.id === id)?.label || id}`);
      // Keep focus during streaming updates; retrySource guards repeated actions.
      retry.setAttribute('aria-disabled', String(retrying));
    } else if (retry) {
      if (document.activeElement === retry) status.focus();
      retry.remove();
    }
  });
  wrap.hidden = sourceStates.size === 0;
}

function pruneTracks() {
  const keep = new Set([...queue, ...activeQueue, ...libraryQueue, ...downloadingTokens, ...batchTokens, ...formatTokens, currentToken]);
  for (const token of tracks.keys()) { if (!keep.has(token)) tracks.delete(token); }
}

function updateSelection() {
  const count = queue.filter(token => selectedTokens.has(token)).length;
  const visibleSelected = visibleSearchTokens.filter(token => selectedTokens.has(token)).length;
  const hiddenSelected = count - visibleSelected;
  $('#searchHeadActions').hidden = queue.length === 0;
  $('#resultsToolbar').hidden = count === 0;
  $('#selectionCount').textContent = count ? `已选 ${count} 首${hiddenSelected ? `（含 ${hiddenSelected} 首隐藏）` : ''}` : `${visibleSearchTokens.length} 个可选版本`;
  $('#selectionCount').dataset.selected = String(count > 0);
  $('#selectAll').checked = visibleSearchTokens.length > 0 && visibleSelected === visibleSearchTokens.length;
  $('#selectAll').indeterminate = visibleSelected > 0 && visibleSelected < visibleSearchTokens.length;
  $('#selectAll').disabled = visibleSearchTokens.length === 0;
  $('#downloadSelected').disabled = !count || batchDownloading;
  $('#favoriteSelected').disabled = !count;
  $('#playlistSelected').disabled = !count;
  $('#clearSelection').hidden = !count;
  $('#downloadSelected').textContent = batchDownloading ? '正在添加…' : '下载所选';
}

$('#selectAll').onchange = e => {
  visibleSearchTokens.forEach(token => e.target.checked ? selectedTokens.add(token) : selectedTokens.delete(token));
  document.querySelectorAll('.row').forEach(row => { row.querySelector('.row-select').checked = selectedTokens.has(row.dataset.token); });
  updateSelection();
};
$('#clearSelection').onclick = () => {
  selectedTokens.clear();
  searchRows.forEach(row => { row.querySelector('.row-select').checked = false; });
  updateSelection();
};
async function downloadSelected() {
  if (batchDownloading || downloadPlanning) return;
  const tokens = queue.filter(token => selectedTokens.has(token));
  if (!tokens.length) return;
  batchDownloading = true;
  tokens.forEach(token => batchTokens.add(token));
  updateSelection();
  let started = 0;
  let format = null;
  try {
    format = formatPreference.value === 'ask' ? await chooseDownloadFormat(tokens) : formatPreference.value;
    if (!format) return;
    const plan = await planDownloads(tokens, format);
    if (!plan) return;
    for (const item of plan.items) {
      if (item.status === 'active') { setPanel('dlDrawer'); await restoreDownloads(); continue; }
      if (item.status !== 'ready' && !(item.status === 'existing' && plan.duplicate && item.can_download !== false)) continue;
      if (await startDownload(item.token, null, format, plan.duplicate)) { started++; selectedTokens.delete(item.token); }
    }
  } finally {
    batchTokens.clear();
    batchDownloading = false;
    document.querySelectorAll('.row').forEach(row => { row.querySelector('.row-select').checked = selectedTokens.has(row.dataset.token); });
    updateSelection();
    pruneTracks();
    if (started) toast(`已添加 ${started} / ${tokens.length} 首；已保存或不可下载项未重复添加`);
  }
}
$('#downloadSelected').onclick = downloadSelected;
$('#playAll').onclick = () => {
  const tokens = resultGroups.map(group => group.items[0].token);
  if (tokens.length) play(tokens[0], tokens);
};

function searchFilters() {
  return { lossless: $('#filterLossless').checked, downloaded: $('#filterDownloaded').checked,
    preview: $('#filterPreview').checked };
}

function scheduleSearchRender() {
  if (searchRenderFrame !== null) return;
  searchRenderFrame = requestAnimationFrame(() => { searchRenderFrame = null; renderSearchResults(); });
}

function renderSearchResults() {
  const filters = searchFilters();
  resultGroups = SearchModel.groups(queue.map(token => tracks.get(token)).filter(Boolean), filters, downloadedSearchTokens);
  const focused = document.activeElement;
  const focusedRow = focused?.closest('.row');
  visibleSearchTokens = [];
  searchRows.forEach(row => { row.hidden = true; });
  let index = 0;
  const list = $('#results');
  for (const group of resultGroups) {
    group.items.forEach((track, variant) => {
      const row = searchRows.get(track.token);
      if (!row) return;
      const expanded = expandedVersions.has(group.id);
      row.hidden = variant > 0 && !expanded;
      row.classList.toggle('variant-row', variant > 0);
      row.classList.toggle('variant-last', variant > 0 && variant === group.items.length - 1);
      row.classList.toggle('keyboard-current', track.token === focusedResultToken);
      let button = row.querySelector('.version-toggle');
      if (variant || group.items.length < 2) { button?.remove(); button = null; }
      if (!variant && group.items.length > 1) {
        if (!button) {
          button = document.createElement('button');
          button.type = 'button'; button.className = 'version-toggle';
          row.querySelector('.r-title').appendChild(button);
        }
        button.textContent = `${group.items.length} 版本 ${expanded ? '▴' : '▾'}`;
        button.setAttribute('aria-expanded', String(expanded));
        button.title = '默认优先无损，其次已知码率；展开可选择其他来源与版本';
        button.setAttribute('aria-label', `${expanded ? '收起' : '展开'} ${track.song_name} 的 ${group.items.length} 个版本`);
        button.onclick = () => {
          expanded ? expandedVersions.delete(group.id) : expandedVersions.add(group.id);
          renderSearchResults();
          searchRows.get(track.token)?.querySelector('.version-toggle')?.focus();
        };
      }
      if (!row.hidden) visibleSearchTokens.push(track.token);
      if (list.children[index] !== row) list.insertBefore(row, list.children[index] || null);
      index++;
    });
  }
  if (focused?.isConnected && !focused.closest('[hidden]') && document.activeElement !== focused) focused.focus({ preventScroll: true });
  else if (focusedRow) {
    const group = resultGroups.find(group => group.items.some(track => track.token === focusedRow.dataset.token));
    const primary = group && searchRows.get(group.items[0].token);
    if (focused.classList.contains('version-toggle') && primary) (primary.querySelector('.version-toggle') || primary).focus();
    else $('#searchFilterCount').focus();
  }
  const matching = resultGroups.reduce((sum, group) => sum + group.items.length, 0);
  $('#searchFilters').hidden = queue.length === 0;
  $('#searchFilterCount').textContent = `${resultGroups.length} 首歌曲 · ${matching} / ${queue.length} 个版本`;
  $('#clearSearchFilters').hidden = !Object.values(filters).some(Boolean);
  $('#searchFilterEmpty').hidden = queue.length === 0 || matching > 0;
  $('#resultsHead').hidden = matching === 0;
  $('#playAll').disabled = !resultGroups.length;
  $('#playAll').title = '每首歌播放一个默认版本';
  const anySize = visibleSearchTokens.some(token => tracks.get(token)?.file_size);
  const anyAlbum = visibleSearchTokens.some(token => tracks.get(token)?.album);
  list.classList.toggle('no-size', !anySize); $('#resultsHead').classList.toggle('no-size', !anySize);
  list.classList.toggle('no-album', !anyAlbum); $('#resultsHead').classList.toggle('no-album', !anyAlbum);
  updateSelection();
}
for (const id of ['filterLossless', 'filterDownloaded', 'filterPreview']) {
  $('#' + id).onchange = renderSearchResults;
}
$('#clearSearchFilters').onclick = () => {
  for (const id of ['filterLossless', 'filterDownloaded', 'filterPreview']) $('#' + id).checked = false;
  renderSearchResults();
};

function setStatus(busy, text) {
  const el = $('#searchStatus');
  el.innerHTML = (busy ? '<span class="spin"></span>' : '') + (text || '');
}

/* ------------------------------------------------------------------ */
/* result rows                                                         */
/* ------------------------------------------------------------------ */
function addRow(t) {
  const li = document.createElement('li');
  li.className = 'row';
  li.dataset.token = t.token;
  li.tabIndex = -1;
  const cover = t.cover_url
    ? `<img src="/api/cover/${t.token}" alt="" width="42" height="42" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='grid'"><span class="ph" style="display:none" aria-hidden="true">♪</span>`
    : `<span class="ph" aria-hidden="true">♪</span>`;
  const qualityText = SearchModel.quality(t);
  const qualityBadge = qualityText
    ? `<span class="badge-pill ${t.lossless ? 'badge-lossless' : 'badge-quality'}">${esc(qualityText)}</span>`
    : '';
  li.innerHTML = `
    <label class="row-selection"><input class="row-select" type="checkbox" aria-label="选择 ${esc(t.song_name)}"></label>
    <div class="r-cover">
      ${cover}
      <span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>
    </div>
    <div class="r-title">
      <div class="name" title="${esc(t.song_name)}">${esc(t.song_name)}</div>
      <div class="artist">${esc(t.singers)}</div>
      <div class="track-download-meta">${qualityBadge}<span class="track-source-inline">${esc(t.source_label || t.source)}</span><span class="preview-label">${t.preview ? '试听片段' : t.preview_suspected ? '短音频 · 可能为片段' : ''}</span><span class="download-state"></span></div>
    </div>
    <div class="r-album" title="${esc(t.album)}">${esc(t.album) || '—'}</div>
    <div class="r-dur">${esc(t.duration) || '—'}</div>
    <div class="r-size ${t.lossless ? 'lossless' : ''}">${esc(t.file_size) || '—'}</div>
    <div class="r-src"><span class="tag" title="${esc(t.source_label || t.source)}">${esc(t.source_label || t.source)}</span></div>
    <div class="r-act">
      <button class="a-play" type="button" title="播放" aria-label="播放 ${esc(t.song_name)}">${ICON_PLAY}</button>
      <button class="a-next" type="button" title="下一首播放" aria-label="下一首播放 ${esc(t.song_name)}">${ICON_QUEUE}</button>
      <button class="a-dl" type="button" title="下载" aria-label="下载 ${esc(t.song_name)}">${ICON_DL}</button>
      <button class="a-more" type="button" title="更多操作" aria-label="更多操作 ${esc(t.song_name)}">⋯</button>
    </div>`;
  if (t.album_ref && t.album) {
    const link = document.createElement('button');
    link.type = 'button';
    link.className = 'r-album album-link';
    link.textContent = t.album;
    link.title = `查看专辑 ${t.album}`;
    link.setAttribute('aria-label', link.title);
    link.onclick = event => {
      const opener = event.currentTarget;
      switchSearchMode(true);
      onlineSearchDraft = $('#searchInput').value = t.album;
      albumBrowser.open(t.album_ref, opener, () => switchSearchMode(false));
    };
    li.querySelector('.r-album').replaceWith(link);
    const inline = link.cloneNode(true);
    inline.className = 'album-link inline-album';
    inline.onclick = link.onclick;
    li.querySelector('.r-title').append(inline);
  }
  li.querySelector('.a-play').onclick = (e) => { e.stopPropagation(); play(t.token); };
  li.querySelector('.a-dl').onclick = (e) => { e.stopPropagation(); requestDownload(t.token, e.currentTarget); };
  li.querySelector('.a-next').onclick = () => enqueueNext(t.token);
  li.querySelector('.a-more').onclick = (e) => { e.stopPropagation(); openTrackMenu(t.token, e, e.currentTarget); };
  li.addEventListener('focusin', () => { focusedResultToken = t.token; });
  li.oncontextmenu = event => { event.preventDefault(); openTrackMenu(t.token, event, li); };
  li.querySelector('.row-select').onchange = e => {
    e.target.checked ? selectedTokens.add(t.token) : selectedTokens.delete(t.token);
    updateSelection();
  };
  li.ondblclick = e => { if (!e.target.closest('button, input, label')) play(t.token); };
  $('#results').appendChild(li);
  searchRows.set(t.token, li);
  scheduleSearchRender();
  scheduleDownloadMarkers();
}

const ICON_PLAY = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>`;
const ICON_DL = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M12 3v10m0 0l-4-4m4 4l4-4M5 19h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_FOLDER = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M3 6h7l2 2h9v10H3z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/></svg>`;
const ICON_TRASH = `<svg viewBox="0 0 24 24" width="16" height="16"><path d="M4 7h16M9 7V4h6v3m-9 0 1 13h10l1-13M10 11v5m4-5v5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_QUEUE = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M4 6h16M4 11h9M4 16h7m6-3v8m-4-4h8" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`;
const esc = (s) => (s || '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

/* ------------------------------------------------------------------ */
/* playback + Web Audio visualizer                                     */
/* ------------------------------------------------------------------ */
let audioCtx = null, analyser = null, gainNode = null, srcNode = null, vizData = null, vizRAF = null;
const mediaControls = MediaControls.connect(audio, {
  play: () => { if (audio.paused && !playbackController) $('#playBtn').click(); },
  pause: () => { if (!audio.paused || playbackController) $('#playBtn').click(); },
  stop: () => { cancelPlaybackRequest(); audio.pause(); if (audio.readyState) audio.currentTime = 0; pendingResume = null; saveSession(); },
  previous: () => step(-1), next: () => step(1)
});

function ensureAudioGraph() {
  if (audioCtx) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  audioCtx = new AC();
  srcNode = audioCtx.createMediaElementSource(audio);
  analyser = audioCtx.createAnalyser();
  gainNode = audioCtx.createGain();
  gainNode.gain.value = Number($('#volTrack').getAttribute('aria-valuenow')) / 100;
  analyser.fftSize = 128;
  analyser.smoothingTimeConstant = 0.8;
  srcNode.connect(analyser);
  analyser.connect(gainNode);
  gainNode.connect(audioCtx.destination);
  vizData = new Uint8Array(analyser.frequencyBinCount);
  syncViz();
}

function cancelPlaybackRequest() {
  ++playbackRequest;
  playbackController?.abort();
  playbackController = null;
}

function skipUnavailableAlbumTrack(t) {
  if (t.skipRemaining <= 0 || !SessionState.albumContentId(t)) return;
  const order = shuffleEnabled ? shuffleOrder : activeQueue;
  const next = nextToken(order, currentToken, 1, repeatMode);
  if (next && next !== currentToken && SessionState.albumContentId(tracks.get(next))) {
    play(next, null, false, Math.min(t.skipRemaining - 1, order.length - 2));
  }
}

async function play(token, playQueue = null, refresh = false, skipRemaining = 0) {
  const t = tracks.get(token);
  if (!t) return;
  if (currentToken === token && audio.currentTime > 0 && (refresh || rememberPosition.checked)) {
    pendingResume = { token, position: audio.currentTime };
  } else if (currentToken !== token) pendingResume = null;
  cancelPlaybackRequest();
  const requestId = playbackRequest;
  if (!refresh) {
    refreshAttempted = false;
    t.skipRemaining = skipRemaining;
  }
  if (playQueue !== null) activeQueue = [...new Set(playQueue)].filter(id => tracks.has(id));
  else if (!activeQueue.includes(token)) activeQueue = [...queue];
  if (!activeQueue.includes(token)) activeQueue.push(token);
  if (playQueue !== null || !shuffleOrder.includes(token)) resetShuffle(token);
  currentToken = token;
  ensureAudioGraph();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  saveSession();
  t.resolveError = '';
  playingFile = null;
  showNoLyrics();
  renderQueue();
  if (!libraryLoaded && libraryLoading) {
    playbackController = new AbortController();
    syncPlayIcon(true);
    while (libraryLoading && requestId === playbackRequest) await libraryReady;
    if (requestId !== playbackRequest) return;
    playbackController = null;
  }
  // Retry a failed local stream through the original source at most once.
  playingFile = refresh ? null : findLocal(t);
  if (t.local && !playingFile) {
    t.resolveError = '文件已更改或移走，请从本地音乐重新选择';
    showNowPlaying(token, t);
    syncPlayIcon(false); toast(t.resolveError); renderQueue();
    return;
  }
  if (!playingFile && (t.pendingResolution || refresh)) {
    t.pendingResolution = true;
    showNowPlaying(token, t);
    const controller = new AbortController();
    playbackController = controller;
    $('#npArtist').textContent = '正在重新连接…';
    syncPlayIcon(true);
    try {
      const resolved = await SessionState.resolveRemote(t, controller.signal);
      if (requestId !== playbackRequest) return;
      // Keep the release and its recording identity even if the song search
      // presents this recording under another compilation.
      const release = SessionState.albumContentId(t) ? {
        identity: t.identity, album: t.album, song_name: t.song_name, singers: t.singers,
        resolved_identity: resolved.identity
      } : null;
      Object.assign(t, resolved, release, { token, playback_token: resolved.token, pendingResolution: false });
      if (release && !refresh) playingFile = findLocal(t);
    } catch (error) {
      if (requestId !== playbackRequest) return;
      t.resolveError = error.name === 'AbortError' ? '' : error.message;
      if (t.resolveError) toast(t.resolveError);
      $('#npArtist').textContent = t.resolveError || t.singers;
      syncPlayIcon(false);
      renderQueue();
      if (t.resolveError && t.skipRemaining) skipUnavailableAlbumTrack(t);
      return;
    } finally {
      if (requestId === playbackRequest) playbackController = null;
    }
  }
  const displayFile = playingFile && SessionState.albumContentId(t)
    ? { ...playingFile, album: t.album, song_name: t.song_name, singers: t.singers } : playingFile;
  showNowPlaying(token, displayFile || t);
  const cacheQuery = cacheToggle.checked
    ? `?cache=1&cache_max_mb=${cacheLimit.value}`
    : '';
  audio.src = playingFile ? `${playingFile.stream_url}?version=${encodeURIComponent(playingFile.restore_key)}`
    : `/api/stream/${t.playback_token || token}${cacheQuery}`;
  audio.play().catch(error => {
    if (requestId === playbackRequest && error.name !== 'AbortError' && !audio.error) {
      syncPlayIcon(false);
      toast('请点击播放继续');
    }
  });
  if (playingFile) showLyrics(playingFile.lyric);
  else loadLyrics(token, t.playback_token || token);
  renderQueue();
}

function updateDownloadCurrent() {
  const dlBtn = $('#downloadCurrent'), stageBtn = $('#stageDownloadBtn');
  if (!dlBtn) return;
  const track = tracks.get(currentToken);
  if (!track || (track.pendingResolution && !playingFile)) {
    dlBtn.disabled = true;
    dlBtn.classList.remove('is-downloaded');
    dlBtn.querySelector('.ic-dl-ready')?.removeAttribute('hidden');
    dlBtn.querySelector('.ic-dl-done')?.setAttribute('hidden', '');
    dlBtn.setAttribute('aria-label', '下载当前歌曲');
    if (stageBtn) { stageBtn.disabled = true; stageBtn.textContent = '下载此版本'; }
    return;
  }
  const activeToken = track.playback_token || currentToken;
  const saved = Boolean(track.local || findLocal(track) || downloadedSearchTokens.has(currentToken) || downloadedSearchTokens.has(activeToken));
  dlBtn.disabled = false;
  dlBtn.classList.toggle('is-downloaded', saved);
  dlBtn.querySelector('.ic-dl-ready')?.toggleAttribute('hidden', saved);
  dlBtn.querySelector('.ic-dl-done')?.toggleAttribute('hidden', !saved);
  dlBtn.setAttribute('aria-label', `${saved ? '查看已保存音乐' : '下载'} ${track.song_name || '当前歌曲'}`);
  if (stageBtn) {
    stageBtn.disabled = false;
    stageBtn.textContent = saved ? '✓ 已在本地音乐' : '下载此版本';
  }
}

function applyStageAmbient(img) {
  const ambient = $('#stageAmbient');
  if (!ambient) return;
  if (!img) {
    ambient.style.background = 'radial-gradient(circle at 28% 36%, color-mix(in oklab, var(--accent) 42%, transparent), transparent 68%)';
    return;
  }
  try {
    const sample = document.createElement('canvas');
    sample.width = sample.height = 8;
    const sctx = sample.getContext('2d');
    sctx.drawImage(img, 0, 0, 8, 8);
    const data = sctx.getImageData(0, 0, 8, 8).data;
    let r = 0, g = 0, b = 0, n = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] < 128) continue;
      r += data[i]; g += data[i + 1]; b += data[i + 2]; n++;
    }
    if (n) {
      ambient.style.background = `radial-gradient(circle at 28% 36%, rgb(${Math.round(r / n)} ${Math.round(g / n)} ${Math.round(b / n)} / .48), transparent 68%)`;
      return;
    }
  } catch {}
  ambient.style.background = 'radial-gradient(circle at 28% 36%, color-mix(in oklab, var(--accent) 42%, transparent), transparent 68%)';
}

function showNowPlaying(token, t) {
  updateFavoriteCurrent();
  if (typeof updateDownloadCurrent === 'function') updateDownloadCurrent();
  $('#player').dataset.empty = 'false';
  $('#npTitle').textContent = t.song_name;
  const sourceText = t.local ? '本地音乐' : (t.source_label || t.source || '');
  $('#npArtist').textContent = [t.singers, sourceText].filter(Boolean).join(' · ');

  const qualityLabel = typeof SearchModel !== 'undefined' ? SearchModel.quality(t) : String(t.ext || '').toUpperCase();
  const isLossless = Boolean(t.lossless || String(t.ext || '').toLowerCase() === 'flac');
  for (const selector of ['#npQuality', '#stageQuality']) {
    const badge = $(selector);
    if (!badge) continue;
    badge.hidden = !qualityLabel;
    badge.textContent = selector === '#npQuality' ? (isLossless ? 'FLAC' : (String(t.ext || '').toUpperCase() || qualityLabel)) : qualityLabel;
    badge.className = `badge-pill ${isLossless ? 'badge-lossless' : 'badge-quality'}${selector === '#npQuality' ? ' np-quality' : ''}`;
  }
  if ($('#stageTitle')) $('#stageTitle').textContent = t.song_name || '未在播放';
  if ($('#stageArtist')) $('#stageArtist').textContent = [t.singers, t.album].filter(Boolean).join(' · ') || '未知艺人';
  if ($('#stageSource')) $('#stageSource').textContent = t.local ? '本地音乐文件' : (sourceText ? `来源：${sourceText}` : '正在播放');

  const artwork = t.local ? t.cover_url : t.cover_url ? `/api/cover/${t.playback_token || token}` : '';
  mediaControls.metadata(t, artwork);
  const cv = $('#npCover'), stageCv = $('#stageCover');
  cv.innerHTML = `<div class="np-cover-fallback">♪</div>`;
  if (stageCv) stageCv.innerHTML = `<div class="np-cover-fallback">♪</div>`;
  applyStageAmbient(null);
  if (t.cover_url) {
    const img = new Image(56, 56);
    img.alt = t.album || t.song_name;
    img.onload = () => {
      if (currentToken === token) {
        cv.innerHTML = ''; cv.appendChild(img);
        if (stageCv) {
          const big = img.cloneNode();
          big.removeAttribute('width'); big.removeAttribute('height');
          stageCv.innerHTML = ''; stageCv.appendChild(big);
        }
        applyStageAmbient(img);
      }
    };
    img.src = artwork;
  }

  document.querySelectorAll('.row.playing,.library-item.playing,.favorite-item.playing').forEach(r => r.classList.remove('playing'));
  const row = document.querySelector(`[data-token="${token}"]`);
  if (row) row.classList.add('playing');
  if (t.local && t.token && t.token !== token) document.querySelector(`[data-token="${t.token}"]`)?.classList.add('playing');
  const activeFavKey = typeof FavoritesState === 'object' ? FavoritesState.key(tracks.get(token)) : '';
  if (activeFavKey) {
    document.querySelectorAll('.favorite-item').forEach(item => {
      if (item.dataset.favoriteKey === activeFavKey) item.classList.add('playing');
    });
  }
}

function resetShuffle(first = currentToken) {
  shuffleOrder = activeQueue.filter(token => token !== first);
  for (let i = shuffleOrder.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffleOrder[i], shuffleOrder[j]] = [shuffleOrder[j], shuffleOrder[i]];
  }
  if (activeQueue.includes(first)) shuffleOrder.unshift(first);
}

function nextToken(order, token, dir, mode, automatic = false) {
  if (!order.length) return null;
  if (automatic && mode === 'one' && order.includes(token)) return token;
  const index = order.indexOf(token);
  const next = index + dir;
  if (next >= 0 && next < order.length) return order[next];
  return mode === 'all' ? order[(next + order.length) % order.length] : null;
}

function step(dir, automatic = false) {
  if (!currentToken) return;
  const order = shuffleEnabled ? shuffleOrder : activeQueue;
  const next = nextToken(order, currentToken, dir, repeatMode, automatic);
  if (next) play(next, null, false, automatic && repeatMode !== 'one' ? order.length - 1 : 0);
}

function enqueueNext(token) {
  if (!tracks.has(token) || token === currentToken) return;
  activeQueue = activeQueue.filter(id => id !== token);
  activeQueue.splice(Math.max(0, activeQueue.indexOf(currentToken) + 1), 0, token);
  shuffleOrder = shuffleOrder.filter(id => id !== token);
  shuffleOrder.splice(Math.max(0, shuffleOrder.indexOf(currentToken) + 1), 0, token);
  renderQueue();
  toast('已加入下一首播放');
}

function removeFromQueue(token) {
  if (token === currentToken) return;
  activeQueue = activeQueue.filter(id => id !== token);
  shuffleOrder = shuffleOrder.filter(id => id !== token);
  renderQueue();
  pruneTracks();
}

function renderQueue() {
  albumBrowser.syncRows();
  localAlbums.syncPlaying();
  saveSession();
  const list = $('#queueList');
  list.replaceChildren();
  const order = shuffleEnabled ? shuffleOrder : activeQueue;
  $('#queueCount').textContent = order.length;
  if ($('#dockQueueCount')) $('#dockQueueCount').textContent = order.length;
  if (!order.length) { list.innerHTML = '<li class="dl-empty">队列还是空的<br>播放一首歌曲，或将它加入下一首。</li>'; return; }
  order.forEach(token => {
    const t = tracks.get(token);
    if (!t) return;
    const item = document.createElement('li');
    item.className = 'queue-item' + (token === currentToken ? ' current' : '');
    item.innerHTML = `<button class="queue-play" aria-label="播放 ${esc(t.song_name)}"><span>${esc(t.song_name)}</span><small>${esc(t.resolveError || t.singers)}</small></button>${t.resolveError && !t.local ? '<button class="queue-research" type="button">重新查找</button>' : ''}<button class="queue-remove" aria-label="从队列移除 ${esc(t.song_name)}" ${token === currentToken ? 'disabled title="当前曲目会保留"' : ''}>${ICON_TRASH}</button>`;
    item.querySelector('.queue-play').onclick = () => play(token);
    const research = item.querySelector('.queue-research');
    if (research) research.onclick = () => {
      $('#searchInput').value = `${t.song_name} ${t.singers}`.trim();
      runSearch();
    };
    item.querySelector('.queue-remove').onclick = () => removeFromQueue(token);
    list.appendChild(item);
  });
}

$('#shuffleBtn').onclick = () => {
  shuffleEnabled = !shuffleEnabled;
  if (shuffleEnabled) resetShuffle();
  $('#shuffleBtn').setAttribute('aria-pressed', String(shuffleEnabled));
  $('#stageShuffleBtn')?.setAttribute('aria-pressed', String(shuffleEnabled));
  renderQueue();
};
if ($('#stageShuffleBtn')) $('#stageShuffleBtn').onclick = () => $('#shuffleBtn').click();
$('#repeatBtn').onclick = () => {
  repeatMode = { off: 'all', all: 'one', one: 'off' }[repeatMode];
  syncRepeatMode();
  saveSession();
  toast({ off: '顺序播放', all: '列表循环', one: '单曲循环' }[repeatMode]);
};
if ($('#stageRepeatBtn')) $('#stageRepeatBtn').onclick = () => $('#repeatBtn').click();
function syncRepeatMode() {
  const label = { off: '顺序播放', all: '列表循环', one: '单曲循环' }[repeatMode];
  for (const btn of [$('#repeatBtn'), $('#stageRepeatBtn')]) {
    if (!btn) continue;
    btn.setAttribute('aria-label', label);
    btn.title = label;
    btn.dataset.mode = repeatMode;
    btn.setAttribute('aria-pressed', String(repeatMode !== 'off'));
  }
}
$('#queueToggle').onclick = () => { renderQueue(); setPanel($('#queuePanel').classList.contains('open') ? null : 'queuePanel'); };
$('#clearQueue').onclick = () => {
  activeQueue = currentToken ? [currentToken] : [];
  resetShuffle(); renderQueue(); pruneTracks();
};
$('#clearAllQueue').onclick = () => {
  clearLocalPlayback();
  activeQueue = []; shuffleOrder = [];
  renderQueue(); pruneTracks();
};

$('#playBtn').onclick = () => {
  if (!currentToken) { const first = activeQueue[0] || queue[0]; if (first) play(first); return; }
  if (playbackController) {
    cancelPlaybackRequest(); syncPlayIcon(false);
    $('#npArtist').textContent = tracks.get(currentToken)?.singers || '';
    return;
  }
  if (!audio.getAttribute('src') || (!playingFile && tracks.get(currentToken)?.pendingResolution)) { play(currentToken); return; }
  if (audio.paused) { if (audioCtx?.state === 'suspended') audioCtx.resume(); audio.play().catch(() => toast('无法播放该曲目')); }
  else audio.pause();
};
$('#prevBtn').onclick = $('#stagePrevBtn').onclick = () => step(-1);
$('#nextBtn').onclick = $('#stageNextBtn').onclick = () => step(1);
$('#stagePlayBtn').onclick = () => $('#playBtn').click();
$('#downloadCurrent').onclick = $('#stageDownloadBtn').onclick = () => {
  const track = tracks.get(currentToken);
  if (!track) return;
  const activeToken = track.playback_token || currentToken;
  const inLocal = Boolean(track.local || findLocal(track));
  if (inLocal) { setPanel(null); openLibrary(); return; }
  if (!tracks.has(activeToken)) tracks.set(activeToken, track);
  requestDownload(activeToken, $('#downloadCurrent'));
};
audio.addEventListener('ended', () => { pendingResume = null; saveSession(); step(1, true); });
audio.addEventListener('play', () => syncPlayIcon(true));
audio.addEventListener('pause', () => { syncPlayIcon(Boolean(playbackController)); saveSession(); });
audio.addEventListener('error', () => {
  const t = tracks.get(currentToken);
  if (!t || !audio.error || !audio.getAttribute('src') || playbackController) return;
  if (playingFile) {
    playingFile = null;
    loadLibrary();
  }
  if (!t.local && !refreshAttempted) {
    refreshAttempted = true;
    play(currentToken, null, true);
  } else {
    t.pendingResolution = true;
    t.resolveError = t.local ? '文件无法播放，请从本地音乐重新选择' : '重新连接后仍无法播放，请重试或重新查找';
    syncPlayIcon(false); toast(t.resolveError); renderQueue();
    if (t.skipRemaining) skipUnavailableAlbumTrack(t);
  }
});

function syncPlayIcon(playing) {
  $('.ic-play').toggleAttribute('hidden', playing);
  $('.ic-pause').toggleAttribute('hidden', !playing);
  $('.stage-ic-play')?.toggleAttribute('hidden', playing);
  $('.stage-ic-pause')?.toggleAttribute('hidden', !playing);
  $('#playBtn').setAttribute('aria-label', playing ? '暂停' : '播放');
  $('#stagePlayBtn')?.setAttribute('aria-label', playing ? '暂停' : '播放');
  document.body.classList.toggle('audio-playing', playing);
  if (currentToken) mediaControls.state(playing && !audio.paused);
  else mediaControls.clear();
  if (typeof syncViz === 'function') syncViz();
}

/* time + seek */
audio.addEventListener('loadedmetadata', () => {
  const dur = fmt(audio.duration);
  $('#durTime').textContent = dur;
  if ($('#stageDurTime')) $('#stageDurTime').textContent = dur;
  if (pendingResume?.token === currentToken) {
    const position = pendingResume.position; pendingResume = null;
    if (Number.isFinite(audio.duration) && position < audio.duration - 2) audio.currentTime = position;
  }
  mediaControls.position();
});
audio.addEventListener('seeked', () => { mediaControls.position(); saveSession(); });
audio.addEventListener('ratechange', () => mediaControls.position());
audio.addEventListener('timeupdate', () => {
  const d = audio.duration || 0, c = audio.currentTime || 0;
  const curText = fmt(c), durText = fmt(d);
  $('#curTime').textContent = curText;
  if ($('#stageCurTime')) $('#stageCurTime').textContent = curText;
  if ($('#stageDurTime')) $('#stageDurTime').textContent = durText;
  const p = d ? (c / d) * 100 : 0;
  $('#seekFill').style.width = p + '%';
  $('#seekKnob').style.left = p + '%';
  $('#seekTrack').setAttribute('aria-valuenow', String(Math.round(p)));
  $('#seekTrack').setAttribute('aria-valuetext', `${curText} / ${durText}`);
  if ($('#stageSeekFill')) $('#stageSeekFill').style.width = p + '%';
  if ($('#stageSeekKnob')) $('#stageSeekKnob').style.left = p + '%';
  if ($('#stageSeekTrack')) {
    $('#stageSeekTrack').setAttribute('aria-valuenow', String(Math.round(p)));
    $('#stageSeekTrack').setAttribute('aria-valuetext', `${curText} / ${durText}`);
  }
  syncLyric(c);
  if (Date.now() - lastPositionSave > 5000) {
    lastPositionSave = Date.now(); saveSession(); mediaControls.position();
  }
});
function fmt(s) { if (!isFinite(s)) return '0:00'; s = Math.floor(s); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }

dragControl($('#seekTrack'), (ratio) => { if (!audio.duration) return false; audio.currentTime = ratio * audio.duration; });
if ($('#stageSeekTrack')) dragControl($('#stageSeekTrack'), (ratio) => { if (!audio.duration) return false; audio.currentTime = ratio * audio.duration; });
let preMuteVolume = volume || .75;
const volFill = $('#volFill');
volFill.style.width = (volume * 100) + '%';
$('#volTrack').setAttribute('aria-valuenow', String(Math.round(volume * 100)));
function applyVolume(ratio, persist = true) {
  volume = ratio;
  if (ratio > 0) preMuteVolume = ratio;
  if (gainNode) gainNode.gain.value = ratio;
  volFill.style.width = (ratio * 100) + '%';
  $('#volTrack').setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  $('#volMuteBtn')?.setAttribute('aria-pressed', String(ratio === 0));
  if (persist) writePreference('soundtrack-volume', String(ratio));
}
$('#volMuteBtn')?.addEventListener('click', () => {
  applyVolume(volume > 0 ? 0 : (preMuteVolume || .75));
});
dragControl($('#volTrack'), (ratio) => applyVolume(ratio));
window.addEventListener('pagehide', saveSession);

function dragControl(track, onSet) {
  const set = (ratio) => {
    if (onSet(ratio) === false) return;
    track.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
  };
  const handle = (e) => {
    const rect = track.getBoundingClientRect();
    const x = (e.touches ? e.touches[0].clientX : e.clientX) - rect.left;
    set(Math.min(1, Math.max(0, x / rect.width)));
  };
  let dragging = false;
  const down = (e) => { dragging = true; handle(e); e.preventDefault(); };
  track.addEventListener('mousedown', down);
  track.addEventListener('touchstart', down, { passive: false });
  window.addEventListener('mousemove', (e) => dragging && handle(e));
  window.addEventListener('touchmove', (e) => dragging && handle(e), { passive: false });
  window.addEventListener('mouseup', () => dragging = false);
  window.addEventListener('touchend', () => dragging = false);
  window.addEventListener('touchcancel', () => dragging = false);
  track.addEventListener('keydown', e => {
    const value = Number(track.getAttribute('aria-valuenow')) / 100;
    if (!['ArrowLeft', 'ArrowDown', 'ArrowRight', 'ArrowUp', 'Home', 'End'].includes(e.key) || e.altKey) return;
    e.preventDefault();
    set(e.key === 'Home' ? 0 : e.key === 'End' ? 1 : Math.max(0, Math.min(1,
      value + (['ArrowLeft', 'ArrowDown'].includes(e.key) ? -.05 : .05))));
  });
}

/* visualizer */
let vizColor = '#b82742';
function refreshVizColor() {
  const canvas = $('#viz');
  if (!canvas || typeof getComputedStyle !== 'function') return;
  const resolved = getComputedStyle(canvas).color;
  if (resolved) vizColor = resolved;
}
function stopViz() {
  if (vizRAF) { cancelAnimationFrame(vizRAF); vizRAF = null; }
}
function drawVizFrame(active) {
  const canvas = $('#viz');
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const W = 240 * dpr, H = 44 * dpr;
  if (canvas.width !== W || canvas.height !== H) { canvas.width = W; canvas.height = H; }
  ctx.clearRect(0, 0, W, H);
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  const bars = 32;
  let data;
  if (active && analyser && !audio.paused) { analyser.getByteFrequencyData(vizData); data = vizData; }
  ctx.fillStyle = vizColor || '#b82742';
  const gap = 3 * dpr, bw = (W - gap * (bars - 1)) / bars;
  for (let i = 0; i < bars; i++) {
    const v = data ? (data[Math.floor(i * data.length / bars)] / 255) : 0.08;
    const bh = Math.max(3 * dpr, v * H);
    const x = i * (bw + gap), y = (H - bh) / 2;
    const r = Math.min(bw / 2, 2.5 * dpr);
    roundRect(ctx, x, y, bw, bh, r); ctx.fill();
  }
}
function syncViz() {
  const panelOpen = Boolean($('#lyricsPanel')?.classList.contains('open'));
  const reduced = Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
  if (!panelOpen || audio.paused || reduced) {
    stopViz();
    if (panelOpen) { refreshVizColor(); drawVizFrame(false); }
    return;
  }
  refreshVizColor();
  if (vizRAF) return;
  const render = () => {
    if (!$('#lyricsPanel')?.classList.contains('open') || audio.paused
      || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      vizRAF = null;
      return;
    }
    vizRAF = requestAnimationFrame(render);
    drawVizFrame(true);
  };
  render();
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

/* ------------------------------------------------------------------ */
/* lyrics (synced LRC)                                                 */
/* ------------------------------------------------------------------ */
let lyricLines = [];   // {t, text}
let lyricActive = -1;

function showNoLyrics() {
  lyricLines = []; lyricActive = -1;
  $('#lyricsScroll').innerHTML = '<div class="empty">暂无歌词</div>';
}

function showLyrics(lyric) {
  lyricLines = parseLRC(lyric);
  lyricActive = -1;
  const scroll = $('#lyricsScroll');
  if (!lyricLines.length) { showNoLyrics(); return; }
  scroll.innerHTML = '';
  lyricLines.forEach((line, index) => {
    const item = document.createElement('button');
    item.type = 'button';
    item.className = 'lr';
    item.dataset.i = index;
    item.textContent = line.text;
    item.onclick = () => { if (audio.duration) audio.currentTime = line.t; };
    scroll.appendChild(item);
  });
}

async function loadLyrics(token, playbackToken = token) {
  const requestId = playbackRequest;
  lyricLines = []; lyricActive = -1;
  const scroll = $('#lyricsScroll');
  scroll.innerHTML = '<div class="empty">加载歌词…</div>';
  try {
    const { lyric } = await fetch(`/api/lyric/${playbackToken}`).then(r => r.json());
    if (currentToken === token && requestId === playbackRequest) showLyrics(lyric);
  } catch {
    if (currentToken === token && requestId === playbackRequest) scroll.innerHTML = '<div class="empty">暂无歌词</div>';
  }
}
function parseLRC(text) {
  if (!text) return [];
  const out = [];
  for (const line of text.split('\n')) {
    const times = [...line.matchAll(/\[(\d{1,2}):(\d{2})(?:[.:](\d{1,3}))?\]/g)];
    const content = line.replace(/\[[^\]]*\]/g, '').trim();
    if (!content) continue;
    for (const m of times) {
      const t = (+m[1]) * 60 + (+m[2]) + (m[3] ? (+('0.' + m[3])) : 0);
      out.push({ t, text: content });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}
function syncLyric(c) {
  if (!lyricLines.length) return;
  let idx = -1;
  for (let i = 0; i < lyricLines.length; i++) { if (lyricLines[i].t <= c + 0.2) idx = i; else break; }
  if (idx === lyricActive) return;
  lyricActive = idx;
  const scroll = $('#lyricsScroll');
  scroll.querySelectorAll('.lr.active').forEach(e => e.classList.remove('active'));
  const el = scroll.querySelector(`.lr[data-i="${idx}"]`);
  if (el) {
    el.classList.add('active');
    if ($('#lyricsPanel').classList.contains('open')) {
      const top = Math.max(0, el.offsetTop - scroll.clientHeight / 2 + el.clientHeight / 2);
      scroll.scrollTo({ top, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }
  }
}
function setPanel(name) {
  let focusTarget = null;
  const inspector = $('#inspectorDrawer');
  const inspectorOpen = name === 'dlDrawer' || name === 'queuePanel';
  const inspectorClose = inspectorOpen ? $('#inspectorClose') : null;
  if (inspector) {
    const wasDl = $('#dlDrawer').classList.contains('open');
    const wasQueue = $('#queuePanel').classList.contains('open');
    const restoreInspectorFocus = inspector.contains(document.activeElement);
    inspector.classList.toggle('open', inspectorOpen);
    inspector.inert = !inspectorOpen;
    if (inspectorOpen && !wasDl && !wasQueue) {
      // Make the close button focusable on the first frame without ending the slide.
      inspector.getAnimations?.().find(animation => animation.transitionProperty === 'visibility')?.finish();
    }
    $('#dlTab')?.setAttribute('aria-selected', String(name === 'dlDrawer'));
    $('#queueTab')?.setAttribute('aria-selected', String(name === 'queuePanel'));
    if (!name && restoreInspectorFocus) {
      focusTarget = wasDl ? $('#downloadsButton') : (wasQueue ? $('#queueToggle') : null);
    }
  }
  [['lyricsPanel', 'lyricsToggle', 'lyricsClose'], ['dlDrawer', 'downloadsButton', 'dlClose'], ['queuePanel', 'queueToggle', 'queueClose'], ['cachePanel', 'cacheManage', 'cacheClose']].forEach(([id, trigger, close]) => {
    const open = name === id;
    const panel = $('#' + id);
    const restoreFocus = !open && panel.contains(document.activeElement);
    panel.classList.toggle('open', open);
    panel.inert = !open;
    if (inspector && (id === 'dlDrawer' || id === 'queuePanel')) panel.hidden = !open;
    $('#' + trigger).classList.toggle('on', open);
    $('#' + trigger).setAttribute('aria-expanded', String(open));
    if (restoreFocus && !name) focusTarget = $('#' + trigger);
    if (open) focusTarget = inspectorClose || $('#' + close);
  });
  $('#npCoverBtn')?.setAttribute('aria-expanded', String(name === 'lyricsPanel'));
  $('#mobileDownloadsButton')?.classList.toggle('on', name === 'dlDrawer');
  $('#mobileDownloadsButton')?.setAttribute('aria-expanded', String(name === 'dlDrawer'));
  focusTarget?.focus();
  if (name === 'lyricsPanel') {
    const scroll = $('#lyricsScroll');
    const active = scroll?.querySelector?.('.lr.active');
    if (active) {
      const top = Math.max(0, active.offsetTop - scroll.clientHeight / 2 + active.clientHeight / 2);
      scroll.scrollTo?.({ top, behavior: 'auto' });
    }
  }
  if (typeof syncViz === 'function') syncViz();
}
function handlePanelFocus(event) {
  if (event.target.closest('dialog, #player')) return;
  const panel = document.querySelector('.lyrics-panel.open, .inspector-drawer.open, .dl-drawer.open, .queue-panel.open, .cache-panel.open');
  if (!panel || panel.contains(event.target)) return;
  const controls = event.target.getAttribute('aria-controls');
  if (controls === panel.id || (panel.id === 'inspectorDrawer' && ['dlDrawer', 'queuePanel'].includes(controls))) return;
  // These drawers are non-modal. Tabbing back into the workspace reveals it
  // instead of leaving keyboard focus behind an opaque drawer on a phone.
  setPanel(null);
}
document.addEventListener('focusin', handlePanelFocus);
const toggleLyricsStage = () => setPanel($('#lyricsPanel').classList.contains('open') ? null : 'lyricsPanel');
$('#lyricsToggle').onclick = toggleLyricsStage;
$('#npCoverBtn').onclick = toggleLyricsStage;
$('#npTextTrigger').onclick = () => {
  if (window.matchMedia('(max-width: 640px)').matches) toggleLyricsStage();
};
$('#lyricsClose').onclick = () => setPanel(null);
if ($('#inspectorClose')) $('#inspectorClose').onclick = () => setPanel(null);
document.querySelectorAll('[data-switch-panel]').forEach(tab => {
  tab.onclick = () => {
    if (tab.getAttribute('aria-selected') === 'true') return;
    const target = tab.dataset.switchPanel;
    if (target === 'queuePanel') renderQueue();
    setPanel(target);
    tab.focus();
    if (target === 'dlDrawer') { loadLibrary(); restoreDownloads(); }
  };
});
document.querySelectorAll('.inspector-tabs').forEach(tablist => {
  tablist.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    const switcher = tablist.querySelector('[role="tab"][aria-selected="false"]');
    if (!switcher) return;
    event.preventDefault();
    switcher.click();
  });
});

/* ------------------------------------------------------------------ */
/* downloads                                                           */
/* ------------------------------------------------------------------ */
let dlCount = 0;
const fab = $('#downloadsButton');
const toggleDownloadsDrawer = () => {
  setPanel($('#dlDrawer').classList.contains('open') ? null : 'dlDrawer');
  if ($('#dlDrawer').classList.contains('open')) { loadLibrary(); restoreDownloads(); }
};
fab.onclick = toggleDownloadsDrawer;
if ($('#mobileDownloadsButton')) $('#mobileDownloadsButton').onclick = toggleDownloadsDrawer;

async function relinkQueue(changes) {
  const aliases = new Map();
  for (const [i, token] of activeQueue.entries()) {
    const replacement = changes.get(FavoritesState.key(tracks.get(token)));
    if (!replacement) continue;
    const alias = `moved-${libraryRequestId}-${i}`;
    tracks.set(alias, { ...replacement, token: alias, pendingResolution: true });
    aliases.set(token, alias);
  }
  const update = token => aliases.get(token) || token;
  activeQueue = activeQueue.map(update);
  shuffleOrder = shuffleOrder.map(update);
  currentToken = update(currentToken);
  if (pendingResume) pendingResume.token = update(pendingResume.token);
  saveSession();
  await loadLibrary();
  await restoreDownloads();
  updateFavoriteCurrent();
}

function loadLibrary() {
  libraryReady = readLibrary();
  return libraryReady;
}

async function readLibrary() {
  const requestId = ++libraryRequestId;
  libraryLoading = true;
  $('#refreshLibrary').disabled = true;
  renderLibrary();
  try {
    const response = await fetch('/api/library');
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (requestId !== libraryRequestId) return;
    $('#downloadDir').textContent = data.directory;
    $('#libraryDirectory').textContent = data.directory;
    const validLocal = new Set(data.tracks.map(t => t.token));
    for (const token of libraryQueue) {
      if (!validLocal.has(token)) {
        if (currentToken === token) clearLocalPlayback();
        activeQueue = activeQueue.filter(id => id !== token);
        shuffleOrder = shuffleOrder.filter(id => id !== token);
        tracks.delete(token);
      }
    }
    reconcileLocalQueue(data.tracks);
    libraryQueue = [];
    data.tracks.forEach(t => {
      tracks.set(t.token, t);
      libraryQueue.push(t.token);
    });
    findLocal = SessionState.localLookup(data.tracks);
    libraryLoaded = true;
    libraryErrorMessage = '';
    renderQueue();
    pruneTracks();
    scheduleDownloadMarkers();
  } catch {
    if (requestId !== libraryRequestId) return;
    libraryErrorMessage = libraryLoaded ? '读取目录失败，当前显示上次读取的文件。请点击“刷新文件”重试。' : '读取目录失败，请点击“刷新文件”重试。';
  } finally {
    if (requestId === libraryRequestId) {
      libraryLoading = false;
      $('#refreshLibrary').disabled = false;
      renderLibrary();
      if (document.body.dataset.view === 'favorites') renderFavorites();
    }
  }
}

function reconcileLocalQueue(items) {
  const keys = new Set(items.map(t => `${t.relative}\n${t.restore_key}`));
  if (playingFile && !keys.has(`${playingFile.relative}\n${playingFile.restore_key}`)) clearLocalPlayback();
  for (const [token, t] of tracks) {
    if (!t.local || keys.has(`${t.relative}\n${t.restore_key}`)) continue;
    if (currentToken === token) clearLocalPlayback();
    activeQueue = activeQueue.filter(id => id !== token);
    shuffleOrder = shuffleOrder.filter(id => id !== token);
    tracks.delete(token);
  }
}

function selectLibraryTracks(items, query, format, sort) {
  const fold = value => String(value || '').normalize('NFKC').toLocaleLowerCase();
  const words = fold(query).trim().split(/\s+/).filter(Boolean);
  const selected = items.filter(t => {
    if (format && originalFormat(t) !== format) return false;
    const text = fold([t.song_name, t.singers, t.album, t.source_label].join(' '));
    return words.every(word => text.includes(word));
  });
  const compareText = (a, b) => String(a || '').localeCompare(String(b || ''), 'zh-CN', { numeric: true });
  return selected.sort((a, b) => {
    let result = sort === 'title' ? compareText(a.song_name, b.song_name)
      : sort === 'artist' ? compareText(a.singers, b.singers) : (b.modified || 0) - (a.modified || 0);
    return result || compareText(a.song_name, b.song_name) || compareText(a.relative, b.relative);
  });
}

function visibleLibraryTracks() {
  return selectLibraryTracks(libraryQueue.map(token => tracks.get(token)).filter(Boolean),
    $('#librarySearch').value, $('#libraryFormat').value, $('#librarySort').value);
}

function renderLibrary() {
  const list = $('#libraryList');
  const query = $('#librarySearch').value;
  const visible = localAlbums.active ? [] : visibleLibraryTracks();
  const playQueue = visible.map(t => t.token);
  const filtered = Boolean(query.trim() || $('#libraryFormat').value);
  $('#libraryCount').textContent = libraryLoading ? '正在读取…'
    : `${visible.length} / ${libraryQueue.length} 首${filtered ? ' · 已筛选' : ''}`;
  $('#clearLibraryFilters').hidden = !filtered;
  $('#playLibrary').disabled = !visible.length;
  $('#libraryError').hidden = !libraryErrorMessage;
  $('#libraryError').textContent = libraryErrorMessage;
  list.replaceChildren();
  if (typeof syncNavCounts === 'function') syncNavCounts();
  if (typeof updateDownloadCurrent === 'function') updateDownloadCurrent();
  if (localAlbums.active) {
    localAlbums.render(libraryQueue.map(token => tracks.get(token)).filter(Boolean), query);
    return;
  }
  if (!visible.length) {
    const message = libraryLoading && !libraryLoaded ? '正在读取本地音乐…'
      : !libraryLoaded && libraryErrorMessage ? '暂时无法显示本地音乐'
      : !libraryQueue.length ? '还没有本地音乐。下载完成后会出现在这里。'
      : '没有符合条件的歌曲，试试其他关键词或清除筛选。';
    list.innerHTML = `<li class="dl-empty">${message}</li>`;
    return;
  }
  visible.forEach(t => {
      const li = document.createElement('li');
      li.className = 'library-item' + (desktopReady ? ' desktop' : '') + (currentToken === t.token || playingFile?.token === t.token ? ' playing' : '');
      li.dataset.token = t.token;
      const extText = String(t.ext || '').toUpperCase();
      const isFlac = extText === 'FLAC';
      const cover = t.cover_url
        ? `<img src="${esc(t.cover_url)}" alt="" width="42" height="42" loading="lazy" onerror="this.style.display='none';this.nextElementSibling.style.display='grid'"><span class="ph" style="display:none" aria-hidden="true">♪</span>`
        : `<span class="ph" aria-hidden="true">♪</span>`;
      li.innerHTML = `
        <div class="r-cover">
          ${cover}
          <span class="eq" aria-hidden="true"><i></i><i></i><i></i></span>
        </div>
        <div class="library-meta">
          <div class="library-name" title="${esc(t.song_name)}">${esc(t.song_name)}</div>
          <div class="library-sub">${esc([t.singers, t.album, t.source_label || t.source].filter(Boolean).join(' · ')) || '本地音频'}</div>
        </div>
        <div class="library-badges">
          <span class="badge-pill ${isFlac ? 'badge-lossless' : 'badge-quality'}">${esc(extText)}</span>
          <span class="view-count">${mb(t.file_size_bytes)}</span>
        </div>
        <div class="library-row-actions">
          <div class="library-actions">
            <button class="library-export" type="button" aria-label="导出 MP3 ${esc(t.song_name)}" ${t.ext === 'mp3' ? 'hidden' : ''}>导出 MP3</button>
            <a class="library-save" href="${esc(t.stream_url)}?download=1" aria-label="保存到设备 ${esc(t.song_name)}" download ${desktopReady ? 'hidden' : ''}>保存到设备</a>
          </div>
          <div class="library-icon-btns">
            <button class="library-play" type="button" aria-label="播放 ${esc(t.song_name)}">${ICON_PLAY}</button>
            <button class="library-more" type="button" title="更多操作" aria-label="更多操作 ${esc(t.song_name)}">⋯</button>
            <button class="library-reveal" type="button" aria-label="在文件夹中显示 ${esc(t.song_name)}" ${desktopReady ? '' : 'hidden'}>${ICON_FOLDER}</button>
            <button class="library-delete" type="button" title="移至废纸篓" aria-label="移至废纸篓 ${esc(t.song_name)}">${ICON_TRASH}</button>
          </div>
        </div>`;
      li.querySelector('.library-play').onclick = () => play(t.token, playQueue);
      li.querySelector('.library-more').onclick = e => { e.stopPropagation(); openTrackMenu(t.token, e, e.currentTarget); };
      li.oncontextmenu = event => { event.preventDefault(); openTrackMenu(t.token, event, li); };
      li.querySelector('.library-export').onclick = e => exportLocalMp3(t, e.currentTarget);
      li.querySelector('.library-reveal').onclick = async () => {
        try {
          const revealed = await window.pywebview.api.reveal_downloaded_file(t.relative);
          if (!revealed) throw new Error();
        } catch {
          toast('无法定位文件');
        }
      };
      li.querySelector('.library-delete').onclick = async (e) => {
        const button = e.currentTarget;
        if (!await confirmMusicTrash(t.song_name)) return;
        button.disabled = true;
        try {
          const playing = tracks.get(currentToken);
          if (playingFile?.relative === t.relative || (playing?.local && playing.relative === t.relative)) clearLocalPlayback();
          const response = await fetch(t.delete_url, { method: 'DELETE', headers: { 'If-Match': t.restore_key } });
          const result = response.status === 204 ? {} : await response.json();
          if (!response.ok) throw new Error(result.error || '无法移至废纸篓，文件已保留');
          reconcileLocalQueue([...tracks.values()].filter(item => item.local && item.relative !== t.relative));
          libraryQueue = libraryQueue.filter(token => tracks.has(token));
          renderQueue();
          await loadLibrary();
          toast(result.warning || '已移至废纸篓：' + t.song_name);
        } catch (error) {
          button.disabled = false;
          toast(error.message || '无法移至废纸篓');
        }
      };
      li.ondblclick = (e) => { if (!e.target.closest('button, a')) play(t.token, playQueue); };
      list.appendChild(li);
  });
  if (typeof syncNavCounts === 'function') syncNavCounts();
}

$('#librarySearch').oninput = renderLibrary;
$('#libraryFormat').onchange = $('#librarySort').onchange = renderLibrary;
$('#refreshLibrary').onclick = loadLibrary;
$('#clearLibraryFilters').onclick = () => {
  $('#librarySearch').value = '';
  if ((document.body.dataset.view || '') === 'library') $('#searchInput').value = '';
  $('#libraryFormat').value = '';
  renderLibrary();
  $('#searchInput').focus();
};
$('#playLibrary').onclick = () => {
  const tokens = visibleLibraryTracks().map(t => t.token);
  if (tokens.length) play(tokens[0], tokens);
};

function clearLocalPlayback() {
  cancelPlaybackRequest();
  pendingResume = null;
  mediaControls.clear();
  if (tracks.get(currentToken)?.local) {
    activeQueue = activeQueue.filter(token => token !== currentToken);
    shuffleOrder = shuffleOrder.filter(token => token !== currentToken);
  }
  playingFile = null;
  audio.pause();
  audio.removeAttribute('src');
  audio.load();
  currentToken = null;
  updateFavoriteCurrent();
  if (typeof updateDownloadCurrent === 'function') updateDownloadCurrent();
  $('#player').dataset.empty = 'true';
  $('#npTitle').textContent = '未在播放';
  $('#npArtist').textContent = '选择一首歌开始';
  if ($('#npQuality')) $('#npQuality').hidden = true;
  $('#npCover').innerHTML = '<div class="np-cover-fallback">♪</div>';
  if ($('#stageCover')) $('#stageCover').innerHTML = '<div class="np-cover-fallback">♪</div>';
  if ($('#stageTitle')) $('#stageTitle').textContent = '未在播放';
  if ($('#stageArtist')) $('#stageArtist').textContent = '选择一首歌开始';
  if ($('#stageQuality')) $('#stageQuality').hidden = true;
  if ($('#stageSource')) $('#stageSource').textContent = '正在播放';
  if (typeof applyStageAmbient === 'function') applyStageAmbient(null);
  $('#curTime').textContent = $('#durTime').textContent = '0:00';
  if ($('#stageCurTime')) $('#stageCurTime').textContent = '0:00';
  if ($('#stageDurTime')) $('#stageDurTime').textContent = '0:00';
  $('#seekFill').style.width = $('#seekKnob').style.left = '0%';
  $('#seekTrack').setAttribute('aria-valuenow', '0');
  $('#seekTrack').setAttribute('aria-valuetext', '0:00 / 0:00');
  if ($('#stageSeekFill')) $('#stageSeekFill').style.width = '0%';
  if ($('#stageSeekKnob')) $('#stageSeekKnob').style.left = '0%';
  if ($('#stageSeekTrack')) {
    $('#stageSeekTrack').setAttribute('aria-valuenow', '0');
    $('#stageSeekTrack').setAttribute('aria-valuetext', '0:00 / 0:00');
  }
  syncPlayIcon(false);
  document.querySelectorAll('.row.playing,.library-item.playing,.favorite-item.playing').forEach(r => r.classList.remove('playing'));
  showNoLyrics();
  renderQueue();
}

function invalidateLibrary() {
  ++libraryRequestId; // Ignore any response started against the previous directory.
  if (playingFile || tracks.get(currentToken)?.local) clearLocalPlayback();
  findLocal = SessionState.localLookup([]);
  const local = new Set([...tracks].filter(([, t]) => t.local).map(([token]) => token));
  activeQueue = activeQueue.filter(token => !local.has(token));
  shuffleOrder = shuffleOrder.filter(token => !local.has(token));
  for (const token of local) tracks.delete(token);
  libraryQueue = [];
  libraryLoaded = false;
  libraryLoading = false;
  libraryErrorMessage = '';
  renderLibrary();
  renderQueue();
}

window.addEventListener('pywebviewready', async () => {
  desktopReady = true;
  updateLeaveWarning();
  document.querySelectorAll('.library-item').forEach(item => item.classList.add('desktop'));
  document.querySelectorAll('.library-reveal').forEach(button => { button.hidden = false; });
  document.querySelectorAll('.library-save').forEach(link => { link.hidden = true; });
  const button = $('#chooseDownloadDir');
  button.hidden = false;
  try {
    $('#downloadDir').textContent = await window.pywebview.api.get_download_dir();
  } catch {}
});
$('#chooseDownloadDir').onclick = async () => {
  try {
    const path = await window.pywebview.api.choose_download_dir();
    if (!path) return;
    invalidateLibrary();
    $('#downloadDir').textContent = path;
    $('#libraryDirectory').textContent = path;
    await loadLibrary();
    toast('下载目录已更新');
  } catch {
    toast('无法选择下载目录');
  }
};

function originalFormat(track) {
  return String(track?.ext || '').toLowerCase().replace(/^\./, '');
}

$('#downloadFormatClose').onclick = $('#downloadFormatCancel').onclick = () => $('#downloadFormatDialog').close('cancel');

async function chooseDownloadFormat(tokens) {
  const dialog = $('#downloadFormatDialog');
  if (dialog.open || !tokens.length || tokens.some(token => !tracks.has(token))) return null;
  const songs = tokens.map(token => tracks.get(token));
  const hasFlac = songs.every(song => originalFormat(song) === 'flac');
  const needsConversion = songs.some(song => originalFormat(song) !== 'mp3');
  const mp3 = $('#downloadFormatMp3'), flac = $('#downloadFormatFlac');
  $('#downloadFormatFlacOption').hidden = !hasFlac;
  flac.disabled = !hasFlac;
  mp3.checked = true;
  flac.checked = false;
  mp3.disabled = needsConversion;
  $('#downloadFormatTrack').textContent = songs.length === 1
    ? `${songs[0].song_name} · ${songs[0].singers}` : `已选 ${songs.length} 首歌曲 · 使用同一种下载格式`;
  let capability = needsConversion ? null : true;
  const update = () => {
    $('#downloadFormatConfirm').disabled = mp3.checked && mp3.disabled;
    $('#downloadFormatHelp').textContent = flac.checked ? '直接下载原始 FLAC，保留音质。'
      : !needsConversion ? '直接下载原始 MP3，不重新编码。'
      : capability === null ? '正在检查本机转换工具…'
      : capability ? '非 MP3 音频将转换为 320 kbps MP3；转换不会提升原始音质。'
      : 'MP3 转换暂不可用，请在下载面板查看转换状态并重新检测。';
  };
  mp3.onchange = flac.onchange = update;
  update();
  tokens.forEach(token => formatTokens.add(token));
  dialog.returnValue = '';
  return new Promise(resolve => {
    let active = true;
    dialog.addEventListener('close', () => {
      active = false;
      tokens.forEach(token => formatTokens.delete(token));
      const format = flac.checked ? 'flac' : 'mp3';
      resolve(dialog.returnValue === 'download' && !(format === 'mp3' && mp3.disabled) ? format : null);
    }, { once: true });
    dialog.showModal();
    if (!needsConversion) return;
    fetch('/api/download/formats').then(response => {
      if (!response.ok) throw new Error();
      return response.json();
    }).then(data => {
      if (!active) return;
      capability = data.mp3_conversion === true;
      mp3.disabled = !capability;
      update();
    }).catch(() => {
      if (!active) return;
      capability = false;
      update();
    });
  });
}

async function locateFile(file) {
  if (desktopReady && file.relative) {
    try {
      if (await window.pywebview.api.reveal_downloaded_file(file.relative)) return;
    } catch {}
    toast('文件未找到，请刷新资料库');
    await loadLibrary();
    return;
  }
  const url = file.file_url || `/api/library/file/${file.relative.split('/').map(encodeURIComponent).join('/')}?download=1`;
  const link = document.createElement('a');
  link.href = url;
  link.download = '';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

function downloadPlanLabel(item) {
  if (item.status === 'existing') return `已下载 ${item.format.toUpperCase()} · 默认跳过`;
  if (item.status === 'active') return '任务进行中 · 不重复添加';
  if (item.status === 'unavailable') return item.error;
  if (item.similar?.length) return '本地有同名歌曲，版本未确认 · 继续下载会保留两份';
  if (item.local_source) return '从本地 FLAC 导出 MP3 · 保留原文件';
  return item.conversion ? '需转换为 MP3' : '直接保存原始音频';
}

async function confirmDownloadPlan(items, format) {
  const dialog = $('#downloadPlanDialog');
  if (dialog.open) return null;
  const ready = items.filter(item => item.status === 'ready');
  const existing = items.filter(item => item.status === 'existing');
  const active = items.filter(item => item.status === 'active');
  const unavailable = items.filter(item => item.status === 'unavailable');
  $('#downloadPlanTitle').textContent = items.length > 1 ? '批量下载预览' : existing.length ? '这首歌已经下载过' : '下载前确认';
  const summary = [[ready.filter(item => !item.conversion).length, '首直接保存'],
    [ready.filter(item => item.conversion).length, '首转换'], [existing.length, `首已有 ${format.toUpperCase()}`],
    [active.length, '首进行中'], [unavailable.length, '首不可下载']];
  $('#downloadPlanSummary').textContent = [`${items.length} 首`, ...summary.filter(([count]) => count).map(([count, label]) => `${count} ${label}`)].join(' · ');
  const list = $('#downloadPlanList');
  list.replaceChildren();
  for (const item of items) {
    const li = document.createElement('li');
    const file = item.existing?.[0] || item.similar?.[0];
    li.innerHTML = `<strong>${esc(item.song_name || '曲目已过期')}</strong><span>${esc(downloadPlanLabel(item))}</span>`;
    if (file) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'plan-file';
      button.textContent = desktopReady ? '显示已有文件 ↗' : '保存已有文件 ↗';
      button.title = `${file.ext.toUpperCase()} · ${mb(file.file_size_bytes)} · ${file.relative}`;
      button.onclick = () => locateFile(file);
      li.appendChild(button);
    }
    list.appendChild(li);
  }
  const primary = $('#downloadPlanConfirm');
  primary.value = ready.length ? 'skip' : existing.length ? 'view' : active.length ? 'tasks' : 'cancel';
  primary.textContent = ready.length ? `下载 ${ready.length} 首${existing.length ? '未保存歌曲' : ''}` : existing.length ? '查看已下载' : active.length ? '查看任务' : '关闭';
  $('#downloadPlanCopy').hidden = !existing.some(item => item.can_download !== false);
  $('#downloadPlanCopy').textContent = items.length === 1 ? '另存一份' : '包含已有歌曲，另存一份';
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close', async () => {
      const choice = dialog.returnValue;
      if (choice === 'view') {
        await openLibrary();
      }
      if (choice === 'tasks') { setPanel('dlDrawer'); await restoreDownloads(); }
      resolve(['skip', 'copy'].includes(choice) ? choice : null);
    }, { once: true });
    dialog.showModal();
  });
}
$('#downloadPlanClose').onclick = () => $('#downloadPlanDialog').close('cancel');

async function planDownloads(tokens, format) {
  if (downloadPlanning) return null;
  downloadPlanning = true;
  try {
    const response = await fetch('/api/download/plan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tokens, format })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '无法检查下载状态');
    const needsReview = data.items.length > 1 || data.items.some(item => ['existing', 'unavailable'].includes(item.status) || item.similar?.length);
    const choice = needsReview ? await confirmDownloadPlan(data.items, format) : 'skip';
    return choice ? { items: data.items, duplicate: choice === 'copy' } : null;
  } catch (err) {
    toast(err.message || '无法检查下载状态，请重试');
    return null;
  } finally {
    downloadPlanning = false;
  }
}

function scheduleDownloadMarkers() {
  clearTimeout(markerTimer);
  const requestId = ++markerRequestId;
  markerTimer = setTimeout(() => refreshDownloadMarkers(requestId), 250);
}

async function refreshDownloadMarkers(requestId) {
  if (!queue.length) return;
  const format = formatPreference.value === 'ask' ? 'mp3' : formatPreference.value;
  try {
    const response = await fetch('/api/download/plan', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tokens: queue.slice(0, 200), format })
    });
    if (!response.ok) return;
    const data = await response.json();
    if (requestId !== markerRequestId) return;
    const states = new Map(data.items.map(item => [item.token, item]));
    downloadedSearchTokens.clear();
    data.items.forEach(item => { if (item.status === 'existing') downloadedSearchTokens.add(item.token); });
    document.querySelectorAll('.row').forEach(row => {
      const item = states.get(row.dataset.token);
      if (!item) return;
      const text = item.status === 'existing' ? `✓ 已下载 ${format.toUpperCase()}` : item.status === 'active' ? '下载中' : item.local_source ? '本地可导出' : '';
      row.querySelector('.download-state').textContent = text;
      const dlBtn = row.querySelector('.a-dl');
      dlBtn.classList?.toggle('is-downloaded', item.status === 'existing');
      dlBtn.title = text || (formatPreference.value === 'ask' ? '选择下载格式' : `下载 ${format.toUpperCase()}`);
      const songName = tracks.get(row.dataset.token)?.song_name || item.song_name || '歌曲';
      const action = formatPreference.value === 'ask' ? '选择下载格式' : `下载 ${format.toUpperCase()}`;
      dlBtn.setAttribute('aria-label', `${action} ${songName}${text ? `，${text}` : ''}`);
    });
    if (typeof updateDownloadCurrent === 'function') updateDownloadCurrent();
    renderSearchResults();
  } catch {} // Preflight on click remains authoritative if background status fails.
}

async function exportLocalMp3(track, button) {
  button.disabled = true;
  pendingDownloadRequests++;
  updateLeaveWarning();
  try {
    const send = duplicate => fetch('/api/library/export', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ relative: track.relative, format: 'mp3', duplicate, organization: downloadOrganization() })
    });
    let response = await send(false);
    let data = await response.json();
    if (data.code === 'already_downloaded') {
      const choice = await confirmDownloadPlan([data], 'mp3');
      if (choice !== 'copy') return;
      response = await send(true);
      data = await response.json();
    }
    if (!response.ok) throw new Error(data.error || '导出失败');
    if (!downloadTasks.has(data.download_id)) {
      trackDownload(data.download_id, addDlItem({ ...track, song_name: `${track.song_name} · MP3` }));
    }
    setPanel('dlDrawer');
  } catch (err) {
    toast(err.message || '导出失败');
  } finally {
    button.disabled = false;
    pendingDownloadRequests--;
    updateLeaveWarning();
  }
}

let conversionRequestId = 0;
async function checkConversionTools(refresh = false) {
  const requestId = ++conversionRequestId;
  const status = $('#conversionStatus');
  status.textContent = '检测中…';
  $('#checkConversion').disabled = true;
  try {
    const response = await fetch('/api/download/formats' + (refresh ? '?refresh=1' : ''));
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (requestId !== conversionRequestId) return;
    status.textContent = data.mp3_conversion ? '已就绪' : '暂不可用';
    $('#conversionTroubleshooting').hidden = data.mp3_conversion;
    $('#conversionHelp').textContent = data.mp3_conversion
      ? (data.tool_source === 'bundled' ? '已内置转换功能，无需额外安装。' : '本机转换功能已就绪。') + '原始 MP3 直接保存，其他支持的音频可转为 MP3；转换不会提升音质。'
      : '转换工具缺失或无法运行；原始 MP3 和 FLAC 仍可直接保存。';
  } catch {
    if (requestId !== conversionRequestId) return;
    status.textContent = '检测失败，请重试';
    $('#conversionHelp').textContent = '暂时无法连接转换检测服务，请重新检测。';
    $('#conversionTroubleshooting').hidden = true;
  } finally {
    if (requestId === conversionRequestId) $('#checkConversion').disabled = false;
  }
}
$('#checkConversion').onclick = () => checkConversionTools(true);
$('.conversion-help').addEventListener('toggle', e => { if (e.target.open) checkConversionTools(); });

async function requestDownload(token, btn) {
  if (downloadingTokens.has(token)) { setPanel('dlDrawer'); return; }
  if (downloadPlanning || $('#downloadFormatDialog').open) return;
  formatTokens.add(token);
  try {
    const format = formatPreference.value === 'ask' ? await chooseDownloadFormat([token]) : formatPreference.value;
    if (!format) return;
    const plan = await planDownloads([token], format);
    if (!plan) return;
    const item = plan.items[0];
    if (item.status === 'active') { setPanel('dlDrawer'); await restoreDownloads(); return; }
    if (item.status === 'ready' || (item.status === 'existing' && plan.duplicate && item.can_download !== false)) {
      await startDownload(token, btn, format, plan.duplicate);
    }
  } finally {
    formatTokens.delete(token);
  }
}

async function startDownload(token, btn, format = 'mp3', duplicate = false) {
  const t = tracks.get(token);
  if (!t || downloadingTokens.has(token)) return false;
  downloadingTokens.add(token);
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    downloadingTokens.delete(token);
    if (btn) btn.classList.remove('busy');
  };
  if (btn) btn.classList.add('busy');
  pendingDownloadRequests++;
  updateLeaveWarning();
  try {
    const res = await fetch('/api/download', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, format, duplicate, organization: downloadOrganization() })
    }).then(r => r.json());
    if (res.error || !res.download_id) { toast(res.error || '下载启动失败'); release(); return false; }
    if (downloadTasks.has(res.download_id)) { release(); setPanel('dlDrawer'); return true; }
    const item = addDlItem({ ...t, song_name: `${t.song_name} · ${format.toUpperCase()}` });
    trackDownload(res.download_id, item, btn, release);
    setPanel('dlDrawer');
    return true;
  } catch {
    toast('下载启动失败'); release(); return false;
  } finally {
    pendingDownloadRequests--;
    updateLeaveWarning();
  }
}

function addDlItem(t) {
  const list = $('#dlList');
  const empty = list.querySelector('.dl-empty'); if (empty) empty.remove();
  const li = document.createElement('li');
  li.className = 'dl-item';
  li.innerHTML = `
    <div class="dl-top">
      <div class="dl-name">${esc(t.song_name)} · ${esc(t.singers)}</div>
      <button class="dl-delete" type="button" aria-label="删除 ${esc(t.song_name)} 下载任务">${ICON_TRASH}</button>
    </div>
    <div class="dl-bar"><i></i></div>
    <div class="dl-stat"><span class="prog">准备中…</span><span class="s"></span></div>
    <p class="dl-error" role="status" aria-atomic="true" hidden></p>
    <div class="dl-actions"><button class="dl-retry" type="button" hidden>重试</button><button class="dl-find" type="button" hidden>重新查找</button><button class="dl-open" type="button" hidden>${desktopReady ? '显示文件' : '保存到设备'}</button></div>`;
  list.prepend(li);
  dlCount++; fab.classList.add('has'); fab.querySelector('.badge').textContent = dlCount;
  return li;
}

function removeDlItem(item) {
  if (!item.isConnected) return;
  if (item.dataset.downloadId) downloadTasks.delete(item.dataset.downloadId);
  item.remove();
  refreshTaskCounts();
  if (typeof syncDownloadStream === 'function') syncDownloadStream();
}

function unfinishedDownloadCount() {
  return [...downloadTasks.values()].filter(task => !['done', 'error', 'cancelled', 'interrupted'].includes(task.status)).length;
}

function handleBeforeUnload(event) {
  if (desktopReady || (!unfinishedDownloadCount() && !pendingDownloadRequests)) return;
  event.preventDefault();
  event.returnValue = ''; // Browsers show their own text, not an application message.
}

function updateLeaveWarning() {
  const count = unfinishedDownloadCount();
  const active = count > 0 || pendingDownloadRequests > 0;
  const enabled = active && !desktopReady;
  if (enabled !== leaveWarningEnabled) {
    window[enabled ? 'addEventListener' : 'removeEventListener']('beforeunload', handleBeforeUnload);
    leaveWarningEnabled = enabled;
  }
  const prefix = count ? `还有 ${count} 项下载或转换未完成。` : pendingDownloadRequests ? '正在提交任务，请等待确认。' : '';
  const message = prefix + (desktopReady
    ? '退出声轨会中断未完成任务，重新打开后保留记录，需手动重新操作。已完成文件会保留；可最小化窗口继续等待。'
    : '关闭此页面不会停止已提交的任务，但请保持后台程序运行。停止后台后保留未完成记录，需手动重新操作。');
  const notice = $('#downloadExitNotice');
  if (notice.textContent !== message) notice.textContent = message;
  notice.dataset.active = String(active);
}

function refreshTaskCounts() {
  updateLeaveWarning();
  dlCount = [...downloadTasks.values()].filter(task => !['done', 'cancelled'].includes(task.status)).length;
  fab.querySelector('.badge').textContent = dlCount;
  fab.classList.toggle('has', dlCount > 0);
  if ($('#mobileDlBadge')) $('#mobileDlBadge').textContent = dlCount;
  $('#mobileDownloadsButton')?.classList.toggle('has', dlCount > 0);
  const activeCount = unfinishedDownloadCount();
  if ($('#dlProgressArc')) $('#dlProgressArc').style.strokeDashoffset = activeCount > 0 ? '18' : '56.5';
  $('#retryFailed').disabled = ![...downloadTasks.values()].some(task => task.status === 'error' && !task.record?.restored);
  for (const [id, message] of [['#dlList', '暂无下载任务'], ['#recentList', '完成后可在这里找到文件']]) {
    if (!$(id).querySelector('.dl-item')) $(id).innerHTML = `<li class="dl-empty">${message}</li>`;
  }
}

async function retryDownloadTask(id) {
  const task = downloadTasks.get(id);
  if (!task || task.status !== 'error' || task.record?.restored) return false;
  const button = task.item.querySelector('.dl-retry');
  if (button.disabled) return false;
  button.disabled = true;
  pendingDownloadRequests++;
  updateLeaveWarning();
  try {
    const response = await fetch(`/api/download/${id}/retry`, { method: 'POST' });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || '重试失败');
    const record = task.record;
    removeDlItem(task.item);
    if (!downloadTasks.has(data.download_id)) {
      trackDownload(data.download_id, addDlItem({ song_name: record.song_name || record.name, singers: record.singers || '' }));
    }
    return true;
  } catch (err) {
    task.item.querySelector('.dl-error').textContent = err.message;
    toast(err.message || '重试失败');
    return false;
  } finally {
    button.disabled = false;
    pendingDownloadRequests--;
    updateLeaveWarning();
  }
}

$('#retryFailed').onclick = async () => {
  const ids = [...downloadTasks].filter(([, task]) => task.status === 'error' && !task.record?.restored).map(([id]) => id);
  let started = 0;
  for (const id of ids) if (await retryDownloadTask(id)) started++;
  toast(`已重新添加 ${started} / ${ids.length} 项失败任务`);
};

async function restoreDownloads() {
  const terminal = new Map([...downloadTasks].filter(([, task]) => ['done', 'error', 'interrupted'].includes(task.status)));
  try {
    const response = await fetch('/api/downloads');
    if (!response.ok) throw new Error();
    const data = await response.json();
    $('#downloadHistoryNotice').hidden = !data.history_warning;
    $('#downloadHistoryNotice').textContent = data.history_warning || '';
    const present = new Set(data.tasks.map(record => record.download_id));
    for (const [id, task] of terminal) {
      if (!present.has(id) && downloadTasks.get(id) === task) removeDlItem(task.item);
    }
    for (const record of data.tasks.reverse()) {
      const existing = downloadTasks.get(record.download_id);
      if (existing) {
        // Active tasks use SSE; terminal tasks must refresh file availability and other-tab changes.
        if (terminal.get(record.download_id) === existing && (record.updated || 0) >= (existing.record.updated || 0)) {
          existing.restore(record);
        }
        continue;
      }
      const item = addDlItem({ song_name: record.song_name || record.name, singers: record.singers || '' });
      trackDownload(record.download_id, item, null, () => {}, record);
    }
  } catch {
    toast('任务列表读取失败，重新打开下载面板可重试');
  }
}

let downloadStream = null;
function closeDownloadStream() {
  if (!downloadStream) return;
  downloadStream.close();
  downloadStream = null;
}
function syncDownloadStream() {
  const active = [...downloadTasks.values()].filter(
    task => !['done', 'error', 'cancelled', 'interrupted'].includes(task.status)
  );
  if (!active.length) { closeDownloadStream(); return; }
  if (downloadStream) return;
  // Multiplex all active downloads over one SSE connection to avoid exhausting
  // the browser's 6-connection HTTP/1.1 per-origin pool during batch downloads.
  const es = new EventSource('/api/downloads/progress');
  downloadStream = es;
  es.addEventListener('progress', ev => {
    const data = JSON.parse(ev.data);
    downloadTasks.get(data.download_id)?.update?.(data);
  });
  es.addEventListener('removed', ev => {
    const data = JSON.parse(ev.data);
    downloadTasks.get(data.download_id)?.drop?.();
  });
  es.addEventListener('idle', () => {
    const stillActive = [...downloadTasks.values()].some(
      task => !['done', 'error', 'cancelled', 'interrupted'].includes(task.status)
    );
    if (!stillActive) closeDownloadStream();
  });
  es.onerror = () => {
    const stillActive = [...downloadTasks.values()].filter(
      task => !['done', 'error', 'cancelled', 'interrupted'].includes(task.status)
    );
    if (!stillActive.length) { closeDownloadStream(); return; }
    stillActive.forEach(task => task.onConnectionError?.());
  };
}

function trackDownload(id, item, btn, release = () => {}, initial = null) {
  let restoring = Boolean(initial);
  item.dataset.downloadId = id;
  const task = { item, status: initial?.status || 'queued', record: initial || {} };
  downloadTasks.set(id, task);
  item.querySelector('.dl-retry').onclick = () => retryDownloadTask(id);
  item.querySelector('.dl-delete').onclick = async (e) => {
    if (!['done', 'error', 'interrupted'].includes(task.status) && !await confirmDownloadCancel()) return;
    const button = e.currentTarget;
    button.disabled = true;
    try {
      const response = await fetch(`/api/download/${id}`, { method: 'DELETE' });
      if (!response.ok) throw new Error();
      if (response.status === 202) {
        item.querySelector('.prog').textContent = '取消中…';
        return;
      }
      release();
      removeDlItem(item);
      if (btn) btn.classList.remove('busy');
      toast('任务记录已移除，已完成音乐文件保留');
    } catch {
      button.disabled = false;
      toast('删除失败');
    }
  };
  const update = d => {
    if (task.status !== d.status) scheduleDownloadMarkers();
    task.status = d.status;
    task.record = d;
    refreshTaskCounts();
    item.classList.remove('error');
    const bar = item.querySelector('.dl-bar i');
    const prog = item.querySelector('.prog');
    const s = item.querySelector('.s');
    const remove = item.querySelector('.dl-delete');
    const removeLabel = ['done', 'error', 'interrupted'].includes(d.status) ? '移除记录，保留音乐文件' : '取消任务';
    remove.setAttribute('aria-label', removeLabel); remove.title = removeLabel;
    const find = item.querySelector('.dl-find');
    find.hidden = !d.restored;
    find.textContent = d.local ? '查看本地音乐' : '重新查找';
    find.onclick = () => {
      setPanel(null);
      if (d.local) { setView('library'); loadLibrary(); }
      else {
        $('#searchInput').value = [d.song_name || d.name, d.singers].filter(Boolean).join(' ');
        runSearch(sources.some(source => source.id === d.source_id) ? [d.source_id] : null);
      }
    };
    if (d.status === 'error' || d.status === 'interrupted') {
      item.querySelector('.dl-bar').hidden = Boolean(d.restored);
      item.classList.add('error'); prog.textContent = d.restored ? (d.status === 'error' ? '上次失败' : '已中断') : '失败';
      s.textContent = '';
      item.querySelector('.dl-error').hidden = false;
      const errorText = `${d.song_name || d.name || '歌曲'}：${d.message || '下载失败，请重试'}`;
      if (item.querySelector('.dl-error').textContent !== errorText) item.querySelector('.dl-error').textContent = errorText;
      item.querySelector('.dl-retry').hidden = Boolean(d.restored);
      item.querySelector('.dl-delete').disabled = false;
      release(); if (btn) btn.classList.remove('busy');
      if (typeof syncDownloadStream === 'function') syncDownloadStream();
      return;
    }
    if (d.status === 'cancelling') {
      prog.textContent = '取消中…';
      s.textContent = '';
      return;
    }
    if (d.status === 'cancelled') {
      removeDlItem(item);
      release();
      if (btn) btn.classList.remove('busy');
      toast('下载任务已删除');
      if (typeof syncDownloadStream === 'function') syncDownloadStream();
      return;
    }
    if (d.status === 'queued') {
      bar.style.width = '0';
      prog.textContent = '等待中…';
      s.textContent = '';
      return;
    }
    if (['checking', 'waiting_conversion', 'converting', 'tagging'].includes(d.status)) {
      const labels = { checking: '检测格式…', waiting_conversion: '等待转换…', converting: '转换为 MP3…', tagging: '保存歌曲信息…' };
      prog.textContent = labels[d.status];
      const pct = Math.floor(d.conversion_progress || 0);
      bar.style.width = (d.status === 'converting' ? pct : 0) + '%';
      s.textContent = d.status === 'converting' && pct ? `${pct}%` : '';
      return;
    }
    const total = d.total || 0, done = d.downloaded || 0;
    const pct = total ? Math.min(100, done / total * 100) : 0;
    bar.style.width = (total ? pct : 8) + '%';
    prog.textContent = mb(done) + (total ? ' / ' + mb(total) : '');
    if (d.status === 'downloading' && d.speed) s.textContent = mb(d.speed) + '/s';
    if (d.status === 'done') {
      prog.textContent = `已完成 · ${(d.format || '').toUpperCase()} · ${mb(d.downloaded || 0)}`;
      s.textContent = '';
      item.querySelector('.dl-bar').hidden = true;
      item.querySelector('.dl-delete').setAttribute('aria-label', '移除此完成记录，保留音乐文件');
      const open = item.querySelector('.dl-open');
      open.hidden = !d.file_url;
      open.textContent = desktopReady && d.relative ? '显示文件' : '保存到设备';
      open.onclick = () => locateFile(d);
      const list = $('#recentList');
      list.querySelector('.dl-empty')?.remove();
      list.prepend(item);
      refreshTaskCounts();
      release();
      if (!restoring) loadLibrary();
      if (btn) btn.classList.remove('busy');
      if (!restoring) toast('下载完成：' + (d.name || ''));
      if (typeof syncDownloadStream === 'function') syncDownloadStream();
    }
  };
  task.update = update;
  task.drop = () => {
    release(); removeDlItem(item);
    if (btn) btn.classList.remove('busy');
    toast('任务已移除');
    if (typeof syncDownloadStream === 'function') syncDownloadStream();
  };
  task.onConnectionError = () => {
    item.classList.add('error');
    item.querySelector('.prog').textContent = '进度连接中断，正在重连';
    item.querySelector('.s').textContent = '请勿重复下载';
  };
  task.restore = record => {
    restoring = true;
    update(record);
    restoring = false;
  };
  if (initial) update(initial);
  restoring = false;
  refreshTaskCounts();
  scheduleDownloadMarkers();
  if (typeof syncDownloadStream === 'function') syncDownloadStream();
}
function mb(b) { return (b / 1048576).toFixed(1) + 'MB'; }

/* ------------------------------------------------------------------ */
/* misc                                                                */
/* ------------------------------------------------------------------ */
let toastTimer = null;
function toast(msg) {
  const el = $('#toast'); el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('show'), 2600);
}
function handleShortcuts(e) {
  if (e.target.closest('dialog')) return;
  if (e.key === 'ContextMenu' || e.shiftKey && e.key === 'F10') {
    const row = e.target.closest('.row') || e.target.closest('.library-item');
    if (row) { e.preventDefault(); openTrackMenu(row.dataset.token, e, row); return; }
  }
  if (e.key === 'Escape') { closeTrackMenu(); setPanel(null); }
  const currentView = typeof document !== 'undefined' ? document.body?.dataset?.view : 'search';
  if ((e.metaKey || e.ctrlKey) && e.key?.toLowerCase() === 'k') {
    e.preventDefault();
    if (!['search', 'library', 'favorites'].includes(currentView)) setView('search');
    $('#searchInput').focus(); $('#searchInput').select?.(); return;
  }
  if (e.target.closest('input, select, textarea, [contenteditable="true"]')) return;
  if (e.altKey && ['ArrowRight', 'ArrowLeft'].includes(e.code)) {
    e.preventDefault();
    step(e.code === 'ArrowRight' ? 1 : -1);
    return;
  }
  if (e.target.closest('button, a, summary, [role="slider"]')) return;
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  if (e.key === '/') {
    e.preventDefault();
    if (!['search', 'library', 'favorites'].includes(currentView)) setView('search');
    $('#searchInput').focus(); return;
  }
  if (e.key === '?') { e.preventDefault(); openShortcutHelp(); return; }
  const panelOpen = typeof document !== 'undefined'
    && Boolean(document.querySelector?.('.lyrics-panel.open, .inspector-drawer.open, .dl-drawer.open, .queue-panel.open, .cache-panel.open'));
  if (!panelOpen && (currentView === 'search' || !currentView) && !$('#songView')?.hidden) {
    if (['ArrowUp', 'ArrowDown'].includes(e.key) && visibleSearchTokens.length) {
      e.preventDefault();
      const index = visibleSearchTokens.indexOf(focusedResultToken);
      const next = Math.max(0, Math.min(visibleSearchTokens.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)));
      focusedResultToken = visibleSearchTokens[next];
      document.querySelectorAll('.row.keyboard-current').forEach(row => row.classList.remove('keyboard-current'));
      const row = searchRows.get(focusedResultToken); row?.classList.add('keyboard-current');
      row?.focus({ preventScroll: true }); row?.scrollIntoView({ block: 'nearest' }); return;
    }
    if (visibleSearchTokens.includes(focusedResultToken)) {
      if (e.key === 'Enter') { e.preventDefault(); play(focusedResultToken); return; }
      if (e.key?.toLowerCase() === 'd' && !e.repeat) { e.preventDefault(); requestDownload(focusedResultToken); return; }
      if (e.key?.toLowerCase() === 'f' && !e.repeat) {
        e.preventDefault(); toggleTrackFavorite(tracks.get(focusedResultToken)); return;
      }
    }
  }
  if (e.code === 'Space') { e.preventDefault(); $('#playBtn').click(); }
}
document.addEventListener('keydown', handleShortcuts);

function toggleTrackFavorite(track) {
  if (!track) return;
  const state = FavoritesState.read();
  favoriteResult(state.error ? state : state.items.some(item => FavoritesState.key(item) === FavoritesState.key(track))
    ? FavoritesState.remove(track) : FavoritesState.add([track]));
}

let menuToken = null, menuOpener = null;
function closeTrackMenu(restoreFocus = true) {
  if ($('#trackMenu').hidden) return;
  $('#trackMenu').hidden = true;
  if (restoreFocus && menuOpener?.isConnected && !menuOpener.hidden) menuOpener.focus();
}
function openTrackMenu(token, event, opener) {
  const track = tracks.get(token);
  if (!track) return;
  const menu = $('#trackMenu');
  menuToken = token; menuOpener = opener;
  $('#trackMenuTitle').textContent = `${track.song_name} · ${track.singers}`;
  $('#trackMenuSources').replaceChildren(); $('#trackMenuSources').hidden = true;
  menu.querySelector('[data-track-action="research"]').setAttribute('aria-expanded', 'false');
  const state = FavoritesState.read();
  const favorite = menu.querySelector('[data-track-action="favorite"]');
  favorite.textContent = state.items.some(item => FavoritesState.key(item) === FavoritesState.key(track)) ? '取消收藏' : '收藏';
  favorite.disabled = !FavoritesState.key(track) || Boolean(state.error);
  const playlistBtn = menu.querySelector('[data-track-action="playlist"]');
  if (playlistBtn) {
    const plError = typeof PlaylistState === 'object' ? Boolean(PlaylistState.read().error) : false;
    playlistBtn.disabled = !FavoritesState.key(track) || plError;
  }
  const downloadBtn = menu.querySelector('[data-track-action="download"]');
  if (downloadBtn) downloadBtn.hidden = Boolean(track.local);
  menu.hidden = false;
  const rect = opener.getBoundingClientRect();
  menu.style.left = Math.max(8, Math.min(event.clientX || rect.left, innerWidth - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(8, Math.min(event.clientY || rect.top, innerHeight - menu.offsetHeight - 8)) + 'px';
  const firstBtn = [...menu.querySelectorAll('button')].find(btn => !btn.hidden && !btn.disabled);
  (firstBtn || menu.querySelector('button'))?.focus();
}
$('#trackMenu').onclick = async event => {
  const action = event.target.closest('button')?.dataset.trackAction;
  const track = tracks.get(menuToken), token = menuToken;
  if (!track || !action) return;
  if (action === 'research') {
    const list = $('#trackMenuSources'); list.replaceChildren(); list.hidden = false;
    event.target.setAttribute('aria-expanded', 'true');
    for (const source of sources.filter(source => source.id !== track.source_id)) {
      const button = document.createElement('button'); button.type = 'button';
      button.setAttribute('role', 'menuitem'); button.textContent = source.label;
      button.onclick = () => { closeTrackMenu(false); $('#searchInput').value = `${track.song_name} ${track.singers}`.trim(); runSearch([source.id]); };
      list.appendChild(button);
    }
    const menu = $('#trackMenu');
    menu.style.top = Math.max(8, Math.min(parseFloat(menu.style.top), innerHeight - menu.offsetHeight - 8)) + 'px';
    list.querySelector('button')?.focus();
    return;
  }
  closeTrackMenu(false);
  if (action === 'play') play(token);
  if (action === 'next') enqueueNext(token);
  if (action === 'download') await requestDownload(token);
  if (action === 'favorite') toggleTrackFavorite(track);
  if (action === 'playlist') {
    if (menuOpener?.isConnected) menuOpener.focus();
    openPlaylistDialog('add', [track]);
  }
  if (action === 'copy') {
    try { await navigator.clipboard.writeText(`${track.song_name} - ${track.singers}`); toast('已复制歌名与歌手'); }
    catch { toast('复制失败，请选择歌名后复制'); }
  }
  if (document.activeElement === document.body && menuOpener?.isConnected) menuOpener.focus();
};
$('#trackMenu').addEventListener('keydown', event => {
  if (!['ArrowUp', 'ArrowDown', 'Home', 'End', 'Escape', 'Tab'].includes(event.key)) return;
  if (event.key === 'Tab') { closeTrackMenu(false); return; }
  event.preventDefault(); event.stopPropagation();
  if (event.key === 'Escape') { closeTrackMenu(); return; }
  const buttons = [...$('#trackMenu').querySelectorAll('button')].filter(button => !button.disabled && !button.closest('[hidden]'));
  const index = buttons.indexOf(document.activeElement);
  buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
});
document.addEventListener('pointerdown', event => { if (!event.target.closest('#trackMenu')) closeTrackMenu(false); });
document.addEventListener('focusin', event => { if (!event.target.closest('#trackMenu')) closeTrackMenu(false); });
$('.results-wrap').addEventListener('scroll', () => closeTrackMenu(false));
window.addEventListener('resize', () => closeTrackMenu(false));

function openShortcutHelp() {
  if (!$('#shortcutsDialog').open) $('#shortcutsDialog').showModal();
}
$('#shortcutHelp').onclick = $('#settingsShortcuts').onclick = openShortcutHelp;
$('#shortcutsClose').onclick = () => $('#shortcutsDialog').close();

let updateChecking = false;
const autoUpdate = $('#autoUpdate');
autoUpdate.checked = readPreference('soundtrack-auto-update') !== '0';
autoUpdate.onchange = () => writePreference('soundtrack-auto-update', autoUpdate.checked ? '1' : '0');
async function checkForUpdate(check = true, refresh = false) {
  if (updateChecking) return;
  updateChecking = true;
  $('#checkUpdate').disabled = true;
  $('#updateStatus').textContent = check ? '正在检查更新…' : '正在读取版本…';
  const download = $('#updateDownload'), release = $('#releaseLink');
  const releasesUrl = 'https://github.com/LiuKay/musicdl-soundtrack/releases';
  let data = {};
  try {
    const query = check ? (refresh ? '?check=1&refresh=1' : '?check=1') : '';
    const response = await fetch('/api/version' + query, { signal: AbortSignal.timeout(15000), cache: 'no-store' });
    if (!response.ok) throw Error();
    data = await response.json();
    if (!data?.current) throw Error();
    $('#appVersion').textContent = `v${data.current}`;
  } catch {
    data = { status: 'unavailable' };
  } finally {
    updateChecking = false;
    $('#checkUpdate').disabled = false;
  }
  const available = data.status === 'available';
  $('#updateDot').hidden = !available;
  $('#settingsButton').setAttribute('aria-label', available ? `偏好设置，有新版 v${data.latest}` : '偏好设置');
  release.href = available && data.url ? data.url : releasesUrl;
  release.textContent = available ? '查看更新说明 ↗' : '前往发布页 ↗';
  download.hidden = $('#updateHelp').hidden = !(available && data.download_url);
  if (!download.hidden) {
    download.href = data.download_url;
    download.textContent = `下载 ${data.platform} 版 ↗`;
  } else download.removeAttribute('href');
  $('#updateStatus').textContent = available ? `发现新版本 v${data.latest}，当前为 v${data.current}。`
    : data.status === 'current' ? '已是最新版本。'
    : data.status === 'unavailable' ? '暂时无法检查更新，请稍后重试或前往发布页。' : '可手动检查更新。';
  if (available) toast(`声轨 v${data.latest} 已发布，可在偏好设置中查看`);
}
$('#checkUpdate').onclick = () => checkForUpdate(true, true);

/* ------------------------------------------------------------------ */
/* color-scheme preference (system / light / dark)                     */
/* ------------------------------------------------------------------ */
const themeStorageKey = 'soundtrack-color-scheme';
const themePreference = $('#themePreference');
const darkMedia = window.matchMedia('(prefers-color-scheme: dark)');

function syncSystemThemeLabel() {
  const opt = $('#themeSystemOption');
  if (opt) opt.textContent = `跟随系统（当前${darkMedia.matches ? '深色' : '浅色'}）`;
}

function applyThemePreference(mode, persist = false) {
  const valid = mode === 'light' || mode === 'dark' ? mode : 'system';
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.content = valid === 'system' ? 'light dark' : valid;
  if (themePreference) themePreference.value = valid;
  if (persist) {
    try {
      if (valid === 'system') localStorage.removeItem(themeStorageKey);
      else localStorage.setItem(themeStorageKey, valid);
    } catch {
      toast('无法保存主题偏好，当前会话仍可使用');
    }
  }
  if (typeof refreshVizColor === 'function') {
    refreshVizColor();
    if (typeof syncViz === 'function') syncViz();
  }
}

syncSystemThemeLabel();
applyThemePreference(readPreference(themeStorageKey));
if (themePreference) {
  themePreference.onchange = () => applyThemePreference(themePreference.value, true);
}
darkMedia.addEventListener('change', () => {
  syncSystemThemeLabel();
  refreshVizColor();
  syncViz();
});
window.addEventListener('storage', event => {
  if (event.key === null || event.key === themeStorageKey) {
    applyThemePreference(readPreference(themeStorageKey));
  }
});

showNoLyrics();
syncNavCounts();
updateDownloadCurrent();
updateLeaveWarning();
restoreSession();
loadSources();
loadLibrary();
restoreDownloads();
checkConversionTools();
checkForUpdate(autoUpdate.checked);
