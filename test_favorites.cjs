const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('static/favorites.js', 'utf8');
const app = fs.readFileSync('static/app.js', 'utf8');
const track = { song_name: 'Song (Live)', singers: 'Singer', album: 'Album', ext: 'flac', source_id: 'A', identity: 'live-lossless' };
function storage(initial = null) {
  let raw = initial;
  return { getItem: () => raw, setItem: (_, value) => { raw = value; } };
}
function state(localStorage = storage()) {
  return vm.runInNewContext(source + '\nFavoritesState', { localStorage });
}
function helper(name, context) {
  return vm.runInNewContext(`(${app.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0]})`, context);
}

test('favorites survive reload without persisting temporary URLs, tokens or credentials', () => {
  const store = storage(), favorites = state(store);
  assert.equal(favorites.add([{ ...track, token: 'SECRET', stream_url: 'SECRET', cookies: 'SECRET', lyric: 'SECRET', relative: 'SECRET' }]).added, 1);
  assert.doesNotMatch(store.getItem(), /SECRET/);
  assert.equal(state(store).read().items[0].song_name, track.song_name);
});
test('local favorites retain file identity but omit remote identity, URLs and absolute paths', () => {
  const store = storage(), favorites = state(store);
  favorites.add([{ ...track, local: true, relative: 'Album/song.wav', restore_key: 'file-version',
    path: '/private/SECRET', stream_url: 'SECRET', cover_url: 'SECRET' }]);
  const item = favorites.read().items[0];
  assert.equal(item.relative, 'Album/song.wav');
  assert.equal(item.restore_key, 'file-version');
  assert.equal(item.identity, undefined);
  assert.equal(item.source_id, undefined);
  assert.doesNotMatch(store.getItem(), /SECRET/);
});
test('duplicate favorites keep distinct provider, quality and local file versions', () => {
  const favorites = state();
  const local = { ...track, local: true, relative: 'song.mp3', restore_key: 'first' };
  assert.equal(favorites.add([track, track, { ...track, identity: 'mp3' }, { ...track, source_id: 'B' }, local, { ...local, restore_key: 'replaced' }]).added, 5);
  assert.equal(favorites.add([track]).added, 0);
  assert.equal(favorites.remove(track).items.length, 4);
  assert.equal(favorites.remove(track).removed, 0);
});
test('invalid and overlong identities are skipped without truncating into a different identity', () => {
  const favorites = state();
  const result = favorites.add([{}, { ...track, identity: '' }, { ...track, identity: 'a'.repeat(501) }, { ...track, source_id: 'A&B' }, { ...track, local: true }]);
  assert.equal(result.added, 0);
  assert.equal(result.skipped, 5);
});
function playlists(store = storage()) {
  return vm.runInNewContext(source + '\nPlaylistState', { localStorage: store, crypto: require('node:crypto') });
}
test('existing v1 favorites grow past 200 without eviction or migration', () => {
  const store = storage(JSON.stringify({ version: 1, items: [track] }));
  const result = state(store).add(Array.from({ length: 250 }, (_, i) => ({ ...track, identity: String(i) })));
  assert.equal(result.added, 250);
  assert.equal(state(store).read().items[250].identity, track.identity);
});

test('named playlists share metadata, preserve batch order and keep distinct versions', () => {
  const store = storage(), lists = playlists(store);
  const batch = Array.from({ length: 400 }, (_, i) => ({ ...track, identity: String(i), token: 'SECRET' }));
  const local = { ...track, local: true, relative: 'Album/song.wav', restore_key: 'version', path: 'SECRET' };
  const first = lists.change('create', '', '  Road  ', [...batch, batch[0], local, {}]);
  assert.equal(first.added, 401);
  assert.equal(first.skipped, 1);
  const second = lists.change('create', '', 'Home', [batch[3], local, track]);
  assert.equal(lists.change('add', second.id, '', [track]).added, 0);
  assert.doesNotMatch(store.getItem(), /SECRET/);
  assert.equal(JSON.parse(store.getItem()).tracks.length, 402);
  const saved = playlists(store).read().lists;
  assert.equal(saved[0].name, 'Road');
  assert.equal(saved[0].items[399].identity, '399');
  assert.equal(saved[1].items[1].relative, local.relative);
  assert.equal(lists.combined(saved).length, 402);
  assert.equal(lists.combined(saved)[401].identity, track.identity);
});

test('renaming, removing and deleting affect only the selected list, even across tabs', () => {
  const store = storage(), first = playlists(store), second = playlists(store);
  const a = first.change('create', '', 'A', [track]).id;
  const b = second.change('create', '', 'B', [track]).id;
  for (const name of ['', ' ', 'A', '我的收藏', '全部歌单', 'x'.repeat(101)]) {
    assert.ok(first.change('rename', b, name).error);
    assert.ok(first.change('create', '', name).error);
  }
  first.change('rename', a, 'New');
  second.change('remove', b, '', [track]);
  assert.equal(first.read().lists[0].items.length, 1);
  assert.equal(first.read().lists[1].items.length, 0);
  second.change('delete', a);
  assert.equal(JSON.parse(store.getItem()).tracks.length, 0);
  assert.ok(first.change('add', a, '', [track]).error);
  assert.equal(first.read().lists[0].name, 'B');
});

test('broken playlist references, quota errors and unsupported versions never overwrite data', () => {
  const list = { id: 'id', name: 'A', items: [0] };
  const valid = { version: 1, lists: [list], tracks: [track] };
  for (const data of [null, { ...valid, version: 2 }, { ...valid, lists: [list, list] },
    { ...valid, tracks: [null] }, { ...valid, lists: [] }, { ...valid, lists: [{ ...list, items: [0, 0] }] },
    { ...valid, lists: [{ ...list, items: [1] }] }]) {
    const raw = JSON.stringify(data), store = storage(raw);
    assert.ok(playlists(store).change('create', '', 'New').error);
    assert.equal(store.getItem(), raw);
  }
  const store = storage(JSON.stringify(valid));
  store.setItem = () => { throw Error('quota'); };
  assert.ok(playlists(store).change('delete', 'id').error);
  assert.equal(store.getItem(), JSON.stringify(valid));
});

test('playlist actions never rewrite the original favorites key', () => {
  const values = new Map();
  const store = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  state(store).add([track]);
  const saved = values.get(state(store).storageKey);
  const lists = playlists(store);
  lists.change('delete', lists.change('create', '', 'A', [track]).id);
  assert.equal(values.get(state(store).storageKey), saved);
});

test('corrupt, unknown version and malformed records are preserved without writes', () => {
  for (const raw of ['{', 'null', '{"version":2,"items":[]}', '{"version":1,"items":[null]}']) {
    const store = storage(raw), favorites = state(store);
    assert.ok(favorites.read().error);
    assert.ok(favorites.add([track]).error);
    assert.ok(favorites.remove(track).error);
    assert.equal(store.getItem(), raw);
  }
});
test('quota and blocked storage do not report success or lose previously saved records', () => {
  const store = storage(), favorites = state(store);
  favorites.add([track]);
  const original = store.getItem();
  store.setItem = () => { throw Error('quota'); };
  for (const result of [favorites.add([{ ...track, identity: 'other' }]), favorites.remove(track)]) {
    assert.ok(result.error);
    assert.equal(result.items.length, 1);
    assert.equal(result.added, 0);
    assert.equal(store.getItem(), original);
  }
  assert.ok(state({ getItem() { throw Error(); } }).add([track]).error);
});
test('sequential changes in separate tabs read current storage before writing', () => {
  const store = storage(), first = state(store), second = state(store);
  first.add([track]);
  second.add([{ ...track, identity: 'other' }]);
  first.remove(track);
  assert.equal(second.read().items.length, 1);
  assert.equal(second.read().items[0].identity, 'other');
});
test('favorites filtering matches combined metadata and preserves saved ordering', () => {
  const items = [track, { ...track, singers: 'Other' }];
  const filter = helper('filteredFavorites', { $: () => ({ value: 'live singer' }) });
  assert.deepEqual(Array.from(filter(items)), [track]);
  assert.equal(items.length, 2);
});
test('local-only playlists combine keyword filtering with availability and play only visible originals', () => {
  const nodes = new Map();
  const node = () => ({ dataset: {}, children: [], append(...items) { this.children.push(...items); },
    replaceChildren() { this.children = []; }, setAttribute() {} });
  const $ = id => { if (!nodes.has(id)) nodes.set(id, node()); return nodes.get(id); };
  const items = [track, { ...track, identity: 'online' }, { ...track, identity: 'other', singers: 'Other' }];
  const calls = [];
  const render = helper('renderFavorites', {
    $, FavoritesState: state(), PlaylistState: { read: () => ({ lists: [] }) },
    currentCollection: () => ({ items }), playlistId: 'commute', currentToken: null, sources: [],
    libraryLoaded: true, libraryErrorMessage: '', document: { createElement: node, createDocumentFragment: node },
    findLocal: item => item.identity === 'online' ? null : { ext: 'mp3' },
    filteredFavorites: helper('filteredFavorites', { $ }), playFavorites: selected => calls.push([...selected])
  });
  $('#favoritesLocalOnly').checked = true;
  $('#favoritesSearch').value = 'singer';
  render();
  assert.match($('#favoritesCount').textContent, /1 \/ 3 首 · 2 首本地可用/);
  assert.equal($('#clearFavoritesFilter').hidden, false);
  $('#playFavorites').onclick();
  assert.deepEqual(calls[0], [track]);
  const row = $('#favoritesList').children[0].children[0];
  assert.equal(row.children[1].children[1].children[0].textContent, 'MP3');
  assert.equal(track.ext, 'flac');
  $('#favoritesSearch').value = '';
  render();
  $('#playFavorites').onclick();
  assert.deepEqual(calls[1], [track, items[2]]);
  $('#favoritesLocalOnly').checked = false;
  render();
  $('#playFavorites').onclick();
  assert.deepEqual(calls[2], items);
});

test('playing favorites creates a separate queue of unresolved safe aliases and reuses pending tracks', () => {
  const tracks = new Map(), calls = [];
  const play = helper('playFavorites', { tracks, FavoritesState: state(), SessionState: { albumContentId: () => '' }, play: (...args) => calls.push(args) });
  play([track, { ...track, identity: 'other' }], 1);
  assert.equal(tracks.size, 2);
  assert.equal(calls[0][0], calls[0][1][1]);
  const first = tracks.values().next().value;
  assert.equal(first.pendingResolution, true);
  assert.doesNotMatch(first.token, /["<>\s]/);
  first.resolveError = 'Source offline';
  play([track]);
  assert.equal(tracks.get(first.token), first);
  assert.equal(first.resolveError, 'Source offline');
});
test('player favorite control reflects saved state and becomes unavailable after clearing playback', () => {
  const favorites = state(), tracks = new Map([['playing', track]]), attrs = new Map();
  const button = { setAttribute: (key, value) => attrs.set(key, value) };
  const update = helper('updateFavoriteCurrent', { tracks, currentToken: 'playing', FavoritesState: favorites, $: () => button });
  update();
  assert.equal(attrs.get('aria-pressed'), 'false');
  assert.equal(button.disabled, false);
  favorites.add([track]); update();
  assert.equal(attrs.get('aria-pressed'), 'true');
  assert.match(attrs.get('aria-label'), /取消收藏 Song/);
  tracks.clear(); update();
  assert.equal(button.disabled, true);
  assert.equal(attrs.get('aria-pressed'), 'false');
});
test('playlist creation falls back cleanly when crypto.randomUUID is unavailable', () => {
  const store1 = storage();
  const lists1 = vm.runInNewContext(source + '\nPlaylistState', {
    localStorage: store1,
    crypto: { getRandomValues: buf => require('node:crypto').randomFillSync(buf) }
  });
  const created1 = lists1.change('create', '', 'Fallback Crypto', [track]);
  assert.ok(!created1.error);
  assert.match(created1.id, /^[a-zA-Z0-9-]{1,100}$/);
  assert.equal(lists1.read().lists[0].name, 'Fallback Crypto');

  const store2 = storage();
  const lists2 = vm.runInNewContext(source + '\nPlaylistState', { localStorage: store2 });
  const created2 = lists2.change('create', '', 'Fallback No Crypto', [track]);
  assert.ok(!created2.error);
  assert.match(created2.id, /^[a-zA-Z0-9-]{1,100}$/);
  assert.equal(lists2.read().lists[0].name, 'Fallback No Crypto');
});
test('playlist move reorders tracks in place and ignores boundary moves', () => {
  const store = storage(), lists = playlists(store);
  const t1 = { ...track, identity: '1', song_name: 'One' };
  const t2 = { ...track, identity: '2', song_name: 'Two' };
  const t3 = { ...track, identity: '3', song_name: 'Three' };
  const id = lists.change('create', '', 'Order', [t1, t2, t3]).id;
  lists.change('move', id, '', [t1, -1]);
  assert.deepEqual(Array.from(lists.read().lists[0].items.map(i => i.identity)), ['1', '2', '3']);
  lists.change('move', id, '', [t3, -1]);
  assert.deepEqual(Array.from(lists.read().lists[0].items.map(i => i.identity)), ['1', '3', '2']);
  lists.change('move', id, '', [t1, 1]);
  assert.deepEqual(Array.from(lists.read().lists[0].items.map(i => i.identity)), ['3', '1', '2']);
});
test('backup export and import merge favorites and playlists safely without leaking secrets', () => {
  const values = new Map();
  const store = { getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v) };
  const ctx1 = vm.runInNewContext(source + '\n({ FavoritesState, PlaylistState })', {
    localStorage: store, crypto: require('node:crypto')
  });
  const t2 = { ...track, identity: '2', song_name: 'Second', token: 'SECRET' };
  ctx1.FavoritesState.add([track, t2]);
  ctx1.PlaylistState.change('create', '', 'Road', [track, t2]);
  const exported = ctx1.PlaylistState.exportBackup();
  assert.equal(exported.version, 1);
  assert.doesNotMatch(JSON.stringify(exported), /SECRET/);

  const values2 = new Map();
  const store2 = { getItem: k => values2.get(k) ?? null, setItem: (k, v) => values2.set(k, v) };
  const ctx2 = vm.runInNewContext(source + '\n({ FavoritesState, PlaylistState })', {
    localStorage: store2, crypto: require('node:crypto')
  });
  ctx2.PlaylistState.change('create', '', 'Road', [track]);
  const res = ctx2.PlaylistState.importBackup(JSON.stringify(exported));
  assert.equal(res.error, '');
  assert.equal(res.favoritesAdded, 2);
  assert.equal(res.playlistsUpdated, 1);
  assert.equal(res.tracksAdded, 1);
  assert.equal(ctx2.FavoritesState.read().items[0].identity, '2');
  assert.deepEqual(Array.from(ctx2.PlaylistState.read().lists[0].items.map(i => i.identity)), ['live-lossless', '2']);
  assert.ok(ctx2.PlaylistState.importBackup('{bad json').error);
  assert.ok(ctx2.PlaylistState.importBackup('{"version":2}').error);
});

test('album bookmarks round trip separately from songs, by source, type and release ID', () => {
  function collections() {
    const map = new Map();
    return vm.runInNewContext(source + '\n({AlbumFavorites, PlaylistState})', {
      localStorage: { getItem: k => map.get(k) ?? null, setItem: (k, v) => map.set(k, v) }
    });
  }
  const item = { source: 'migu', kind: '5', id: '600927015009000944', title: '专辑',
    cover: 'https://SECRET', token: 'SECRET', tracks: [{ identity: 'SECRET' }] };
  const a = collections(), b = collections();
  assert.equal(a.AlbumFavorites.change([item, item, { ...item, kind: '2003' }]).added, 2);
  const backup = a.PlaylistState.exportBackup();
  assert.doesNotMatch(JSON.stringify(backup), /SECRET/);
  assert.equal(b.PlaylistState.importBackup(backup).albumsAdded, 2);
  assert.equal(b.PlaylistState.importBackup(backup).albumsAdded, 0);
  assert.equal(b.PlaylistState.importBackup({ version: 1, favorites: [] }).albumsAdded, 0);
  assert.ok(b.PlaylistState.importBackup({ version: 1, albums: [{ ...item, id: 123 }] }).error);
  b.AlbumFavorites.change([item], true);
  assert.deepEqual(Array.from(b.AlbumFavorites.read().items, t => t.kind), ['2003']);
});
