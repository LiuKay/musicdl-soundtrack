// Dependency-free regression checks for the redesigned interface helpers.
// Run: node --test test_ui.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(process.env.UI_SOURCE || 'static/app.js', 'utf8');

const SessionState = vm.runInNewContext(fs.readFileSync('static/session.js', 'utf8') + '\nSessionState');
const libraryContext = () => ({ SessionState, localAlbums: { active: false }, document: { body: { dataset: {} } }, playingFile: null });

function element() {
  const attributes = new Map();
  const classes = new Set();
  return {
    attributes, hidden: false, inert: true, textContent: '', style: {}, listeners: {}, dataset: {},
    classList: {
      add(name) { classes.add(name); },
      remove(name) { classes.delete(name); },
      toggle(name, value) { if (value) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); }
    },
    setAttribute(name, value) { attributes.set(name, String(value)); },
    getAttribute(name) { return attributes.get(name); },
    removeAttribute(name) { attributes.delete(name); },
    toggleAttribute(name, value) { if (value) attributes.set(name, ''); else attributes.delete(name); },
    contains() { return false; },
    focus() {},
    addEventListener(name, fn) { this.listeners[name] = fn; },
    getBoundingClientRect() { return { left: 0, width: 100 }; }
  };
}

function helper(name, context = {}) {
  const match = source.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`));
  assert.ok(match, `${name} is present`);
  return vm.runInNewContext(`(${match[0]})`, { ...libraryContext(), findLocal: SessionState.localLookup([]), pendingDownloadRequests: 0, updateLeaveWarning() {}, downloadOrganization: () => ({ layout: 'source', naming: 'title-artist' }), ...context });
}

function cacheContext(fetch, confirm = () => true) {
  const nodes = Object.fromEntries(['clearCache', 'refreshCache', 'cacheUsage', 'cacheStatus'].map(id => ['#' + id, element()]));
  const messages = [];
  const context = vm.createContext({ $: id => nodes[id], cacheLoading: false, fetch, confirmCacheCleanup: confirm,
    cacheSize: helper('cacheSize'), toast: value => messages.push(value) });
  vm.runInContext(source.match(/async function loadCache\([^]*?\n\}/)[0], context);
  return { context, nodes, messages };
}

function conversionContext(fetch) {
  const nodes = Object.fromEntries(['conversionStatus', 'conversionHelp', 'conversionTroubleshooting',
    'checkConversion'].map(id => ['#' + id, element()]));
  const context = vm.createContext({ $: id => nodes[id], conversionRequestId: 0, fetch });
  vm.runInContext(source.match(/async function checkConversionTools\([^]*?\n\}/)[0], context);
  return { context, nodes };
}

test('bundled conversion is ready without installation advice; recheck forces a fresh probe', async () => {
  const { context, nodes } = conversionContext(async url => {
    assert.equal(url, '/api/download/formats?refresh=1');
    return { ok: true, json: async () => ({ mp3_conversion: true, tool_source: 'bundled' }) };
  });
  await context.checkConversionTools(true);
  assert.equal(nodes['#conversionStatus'].textContent, '已就绪');
  assert.match(nodes['#conversionHelp'].textContent, /无需额外安装/);
  assert.equal(nodes['#conversionTroubleshooting'].hidden, true);
  assert.equal(nodes['#checkConversion'].disabled, false);
});

test('conversion tool failure and service failure have distinct recovery guidance', async () => {
  const { context, nodes } = conversionContext(async () => ({ ok: true,
    json: async () => ({ mp3_conversion: false, tool_source: 'missing' }) }));
  await context.checkConversionTools();
  assert.equal(nodes['#conversionStatus'].textContent, '暂不可用');
  assert.equal(nodes['#conversionTroubleshooting'].hidden, false);
  context.fetch = async () => { throw Error('offline'); };
  await context.checkConversionTools();
  assert.equal(nodes['#conversionStatus'].textContent, '检测失败，请重试');
  assert.equal(nodes['#conversionTroubleshooting'].hidden, true);
  assert.equal(nodes['#checkConversion'].disabled, false);
});

test('late conversion status cannot overwrite the latest check', async () => {
  let finish;
  const { context, nodes } = conversionContext(() => new Promise(resolve => { finish = resolve; }));
  const previous = context.checkConversionTools();
  context.fetch = async () => ({ ok: true, json: async () => ({ mp3_conversion: true, tool_source: 'bundled' }) });
  await context.checkConversionTools(true);
  finish({ ok: true, json: async () => ({ mp3_conversion: false }) });
  await previous;
  assert.equal(nodes['#conversionStatus'].textContent, '已就绪');
  assert.equal(nodes['#conversionTroubleshooting'].hidden, true);
});

test('cache cleanup cancellation sends no request or state change', async () => {
  const { context, nodes } = cacheContext(() => assert.fail('no request after cancel'), () => false);
  await context.loadCache(true);
  assert.equal(context.cacheLoading, false);
  assert.equal(nodes['#cacheUsage'].textContent, '');
});

test('cache confirmation resets previous consent and only accepts an explicit clear', async () => {
  const dialog = element();
  dialog.showModal = () => { dialog.open = true; };
  const confirmCleanup = helper('confirmCacheCleanup', { $: () => dialog });
  for (const choice of ['', 'cancel', 'clear']) {
    dialog.open = false;
    dialog.returnValue = 'clear';
    const result = confirmCleanup();
    assert.equal(dialog.returnValue, '');
    assert.equal(await confirmCleanup(), false);
    dialog.returnValue = choice;
    dialog.open = false;
    dialog.listeners.close();
    assert.equal(await result, choice === 'clear');
  }
});

test('cache loading blocks duplicate actions and reports retained files after cleanup', async () => {
  let resolve;
  let calls = 0;
  const { context, nodes, messages } = cacheContext((url, options) => {
    calls++; assert.equal(url, '/api/cache'); assert.equal(options.method, 'DELETE');
    return new Promise(done => { resolve = done; });
  });
  const pending = context.loadCache(true);
  await context.loadCache(); await context.loadCache(true);
  assert.equal(calls, 1);
  assert.equal(nodes['#clearCache'].disabled, true);
  resolve({ ok: true, json: async () => ({ bytes: 2048, files: 1, partial_bytes: 1024, active_jobs: 1,
    removable_files: 1, removed: 2, freed_bytes: 4096, failed: 1 }) });
  await pending;
  assert.equal(nodes['#cacheUsage'].textContent, '2.0 KB');
  assert.match(messages[0], /释放 4.0 KB/);
  assert.match(messages[0], /1 个文件未能清理/);
  assert.match(messages[0], /正在缓存的歌曲已保留/);
  assert.equal(nodes['#clearCache'].disabled, false);
  assert.equal(context.cacheLoading, false);
});

test('cache errors disable deletion but allow refreshing again', async () => {
  const { context, nodes } = cacheContext(async () => ({ ok: false, json: async () => ({ error: '目录无法访问' }) }));
  await context.loadCache();
  assert.equal(nodes['#cacheStatus'].textContent, '目录无法访问');
  assert.equal(nodes['#clearCache'].disabled, true);
  assert.equal(nodes['#refreshCache'].disabled, false);
  context.fetch = async () => ({ ok: true, json: async () => ({ bytes: 0, files: 0, partial_bytes: 0, active_jobs: 0, removable_files: 0 }) });
  await context.loadCache();
  assert.equal(nodes['#cacheUsage'].textContent, '0 B');
  assert.equal(nodes['#clearCache'].disabled, true);
});

function leaveWarningContext() {
  const notice = element();
  const listeners = new Map();
  const context = vm.createContext({ downloadTasks: new Map(), pendingDownloadRequests: 0,
    desktopReady: false, leaveWarningEnabled: false, $: () => notice,
    window: { addEventListener: (name, fn) => listeners.set(name, fn),
      removeEventListener: name => listeners.delete(name) } });
  for (const name of ['unfinishedDownloadCount', 'handleBeforeUnload', 'updateLeaveWarning']) {
    vm.runInContext(source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0], context);
  }
  return { context, notice, listeners };
}

test('leave warning covers every active stage but not completed, failed or cancelled tasks', () => {
  const { context, notice, listeners } = leaveWarningContext();
  for (const status of ['queued', 'downloading', 'checking', 'waiting_conversion', 'converting', 'tagging', 'cancelling']) {
    context.downloadTasks.set('job', { status }); context.updateLeaveWarning();
    assert.equal(listeners.has('beforeunload'), true);
    assert.match(notice.textContent, /还有 1 项/);
    assert.match(notice.textContent, /保持后台程序运行/);
  }
  for (const status of ['done', 'error', 'cancelled', 'interrupted']) {
    context.downloadTasks.set('job', { status }); context.updateLeaveWarning();
    assert.equal(listeners.has('beforeunload'), false);
    assert.equal(notice.dataset.active, 'false');
  }
});

test('pending submissions warn immediately and desktop bridge prevents duplicate browser dialogs', () => {
  const { context, notice, listeners } = leaveWarningContext();
  context.pendingDownloadRequests = 1; context.updateLeaveWarning();
  const event = { preventDefault() { this.prevented = true; } };
  listeners.get('beforeunload')(event);
  assert.equal(event.prevented, true);
  assert.equal(event.returnValue, '');
  assert.match(notice.textContent, /正在提交/);
  context.desktopReady = true; context.updateLeaveWarning();
  assert.equal(listeners.has('beforeunload'), false);
  assert.match(notice.textContent, /退出声轨会中断/);
  assert.match(notice.textContent, /已完成文件会保留/);
  const desktopEvent = { preventDefault() { assert.fail('desktop uses native confirmation'); } };
  context.handleBeforeUnload(desktopEvent);
});

test('failed download submissions remove the leave guard without leaving phantom work', async () => {
  const { context, listeners } = leaveWarningContext();
  let reject;
  Object.assign(context, { tracks: new Map([['song', {}]]), downloadingTokens: new Set(),
    downloadOrganization: () => ({ layout: 'source', naming: 'title-artist' }),
    fetch: () => new Promise((_, fail) => { reject = fail; }), toast() {} });
  vm.runInContext(source.match(/async function startDownload\([^]*?\n\}/)[0], context);
  const pending = context.startDownload('song', null);
  assert.equal(listeners.has('beforeunload'), true);
  reject(Error('offline')); await pending;
  assert.equal(context.pendingDownloadRequests, 0);
  assert.equal(listeners.has('beforeunload'), false);
});

function revealHandler(reveal, toast = () => {}) {
  const match = source.match(/li\.querySelector\('\.library-reveal'\)\.onclick = (async \([^)]*\) => \{[^]*?\n      \});/);
  assert.ok(match, 'library reveal handler is present');
  return vm.runInNewContext(`(${match[1]})`, {
    t: { relative: 'Migu/歌曲.mp3' }, toast,
    window: { pywebview: { api: { reveal_downloaded_file: reveal } } }
  });
}

test('reveal button stays enabled while desktop call is pending', async () => {
  let finish;
  const handler = revealHandler(() => new Promise(resolve => { finish = resolve; }));
  const button = { disabled: false };
  const event = { currentTarget: button };
  const pending = handler(event);
  const disabledDuringCall = button.disabled;
  event.currentTarget = null; // DOM clears currentTarget after synchronous dispatch.
  finish(true);
  await pending;
  assert.equal(disabledDuringCall, false);
  assert.equal(button.disabled, false);
});

test('reveal supports repeated clicks without locking the button', async () => {
  const calls = [];
  const handler = revealHandler(async relative => { calls.push(relative); return true; });
  const button = { disabled: false };
  for (let i = 0; i < 2; i++) {
    const event = { currentTarget: button };
    const pending = handler(event);
    event.currentTarget = null;
    await pending;
  }
  assert.deepEqual(calls, ['Migu/歌曲.mp3', 'Migu/歌曲.mp3']);
  assert.equal(button.disabled, false);
});

test('reveal failures show feedback and leave the button usable', async () => {
  for (const reveal of [async () => false, async () => { throw Error('bridge failure'); }]) {
    const messages = [];
    const handler = revealHandler(reveal, message => messages.push(message));
    const button = { disabled: false };
    const event = { currentTarget: button };
    const pending = handler(event);
    event.currentTarget = null;
    await pending;
    assert.deepEqual(messages, ['无法定位文件']);
    assert.equal(button.disabled, false);
  }
});

test('initialization failures are not mislabeled as network failures', () => {
  const message = helper('sourceErrorMessage');
  assert.match(message({ code: 'initialization_failed' }), /初始化失败/);
  assert.match(message({}), /连接失败/);
});

test('play and pause SVGs use hidden attributes, never display both', () => {
  const nodes = Object.fromEntries(['.ic-play', '.ic-pause', '#playBtn'].map(id => [id, element()]));
  const sync = helper('syncPlayIcon', { $: id => nodes[id], document: { body: element() },
    mediaControls: { state() {}, clear() {} }, currentToken: 'song', audio: { paused: false } });
  sync(true);
  assert.equal(nodes['.ic-play'].attributes.has('hidden'), true);
  assert.equal(nodes['.ic-pause'].attributes.has('hidden'), false);
  assert.equal(nodes['#playBtn'].getAttribute('aria-label'), '暂停');
  sync(false);
  assert.equal(nodes['.ic-play'].attributes.has('hidden'), false);
  assert.equal(nodes['.ic-pause'].attributes.has('hidden'), true);
});

test('drawers are mutually exclusive and closed drawers are inert', () => {
  const nodes = Object.fromEntries(['lyricsPanel', 'lyricsToggle', 'lyricsClose', 'dlDrawer', 'downloadsButton', 'dlClose', 'queuePanel', 'queueToggle', 'queueClose', 'cachePanel', 'cacheManage', 'cacheClose'].map(id => ['#' + id, element()]));
  const setPanel = helper('setPanel', { $: id => nodes[id], document: { activeElement: null } });
  for (const id of ['lyricsPanel', 'dlDrawer', 'queuePanel', 'cachePanel']) {
    setPanel(id);
    assert.equal(nodes['#' + id].inert, false);
    assert.equal(nodes['#' + id].classList.contains('open'), true);
    const other = id === 'lyricsPanel' ? 'dlDrawer' : 'lyricsPanel';
    assert.equal(nodes['#' + other].inert, true);
  }
  setPanel(null);
  assert.equal(nodes['#lyricsPanel'].inert, true);
  assert.equal(nodes['#dlDrawer'].inert, true);
  assert.equal(nodes['#downloadsButton'].getAttribute('aria-expanded'), 'false');
});

test('drawer close restores focus to its trigger', () => {
  const nodes = Object.fromEntries(['lyricsPanel', 'lyricsToggle', 'lyricsClose', 'dlDrawer', 'downloadsButton', 'dlClose', 'queuePanel', 'queueToggle', 'queueClose', 'cachePanel', 'cacheManage', 'cacheClose'].map(id => ['#' + id, element()]));
  let focused;
  nodes['#lyricsPanel'].contains = () => true;
  nodes['#lyricsToggle'].focus = () => { focused = 'lyricsToggle'; };
  helper('setPanel', { $: id => nodes[id], document: { activeElement: {} } })(null);
  assert.equal(focused, 'lyricsToggle');
});

test('switching drawers focuses only the new drawer after all visibility changes', () => {
  const ids = ['lyricsPanel', 'lyricsToggle', 'lyricsClose', 'dlDrawer', 'downloadsButton', 'dlClose', 'queuePanel', 'queueToggle', 'queueClose', 'cachePanel', 'cacheManage', 'cacheClose'];
  const nodes = Object.fromEntries(ids.map(id => ['#' + id, element()]));
  const focused = [];
  const document = { activeElement: nodes['#lyricsClose'] };
  nodes['#lyricsPanel'].contains = node => node === nodes['#lyricsClose'];
  for (const id of ids) nodes['#' + id].focus = () => { focused.push(id); document.activeElement = nodes['#' + id]; };
  helper('setPanel', { $: id => nodes[id], document })('dlDrawer');
  assert.deepEqual(focused, ['dlClose']);
  assert.equal(nodes['#lyricsPanel'].inert, true);
});

test('inspector stays open across tabs and restores focus to the active pane’s trigger', () => {
  const ids = ['inspectorDrawer', 'inspectorClose', 'dlTab', 'queueTab', 'dlDrawer', 'downloadsButton',
    'queuePanel', 'queueToggle', 'lyricsPanel', 'lyricsToggle', 'cachePanel', 'cacheManage'];
  const nodes = Object.fromEntries(ids.map(id => ['#' + id, element()]));
  const $ = id => nodes[id];
  const document = { activeElement: null };
  for (const node of Object.values(nodes)) node.focus = () => { document.activeElement = node; };
  const inspector = $('#inspectorDrawer');
  inspector.contains = node => [$('#inspectorClose'), $('#dlTab'), $('#queueTab')].includes(node);
  let visible = false;
  inspector.getAnimations = () => [
    { transitionProperty: 'transform', finish() { assert.fail('keep the slide animation running'); } },
    { transitionProperty: 'visibility', finish() { visible = true; } }
  ];
  $('#inspectorClose').focus = () => { if (visible) document.activeElement = $('#inspectorClose'); };
  const setPanel = helper('setPanel', { $, document });
  function checkPanel(name, focusId) {
    setPanel(name);
    assert.equal(inspector.classList.contains('open'), Boolean(name));
    assert.equal(inspector.inert, !name);
    for (const [id, tab] of [['dlDrawer', '#dlTab'], ['queuePanel', '#queueTab']]) {
      const pane = $('#' + id);
      assert.equal(pane.classList.contains('open'), name === id);
      assert.equal(pane.hidden, name !== id);
      assert.equal(pane.inert, name !== id);
      assert.equal($(tab).getAttribute('aria-selected'), String(name === id));
    }
    assert.equal(document.activeElement, $(focusId));
  }
  checkPanel('dlDrawer', '#inspectorClose');
  $('#queueTab').focus();
  checkPanel('queuePanel', '#inspectorClose');
  checkPanel(null, '#queueToggle');
  visible = false;
  checkPanel('dlDrawer', '#inspectorClose');
  checkPanel(null, '#downloadsButton');
});

test('Space preserves native summary and link behavior without toggling playback', () => {
  const shortcuts = helper('handleShortcuts', { $: () => ({ click() { assert.fail('not a playback shortcut'); } }) });
  for (const tag of ['summary', 'a']) shortcuts({ code: 'Space', preventDefault() { assert.fail('keep native key action'); },
    target: { closest: selector => selector.split(',').map(value => value.trim()).includes(tag) } });
});

test('focus returning to the workspace dismisses an overlapping non-modal drawer', () => {
  const closed = [];
  const panel = { id: 'dlDrawer', contains: target => target.inside };
  const focus = helper('handlePanelFocus', { document: { querySelector: () => panel }, setPanel: name => closed.push(name) });
  const target = extra => ({ closest: () => null, getAttribute: () => null, ...extra });
  focus({ target: target({ inside: true }) });
  focus({ target: target({ getAttribute: () => 'dlDrawer' }) });
  focus({ target: target({ closest: () => ({}) }) }); // Player or native dialog.
  assert.equal(closed.length, 0);
  focus({ target: target({}) });
  assert.deepEqual(closed, [null]);
});

test('focus on either pane trigger keeps the shared inspector open until click', () => {
  const closed = [];
  const inspector = { ...element(), id: 'inspectorDrawer' };
  const focus = helper('handlePanelFocus', {
    document: { querySelector: selector => selector.includes('.inspector-drawer.open') ? inspector : null },
    setPanel: name => closed.push(name)
  });
  const target = { ...element(), closest: () => null };
  for (const id of ['dlDrawer', 'queuePanel']) {
    target.setAttribute('aria-controls', id);
    focus({ target });
  }
  assert.deepEqual(closed, []);
  target.setAttribute('aria-controls', 'lyricsPanel');
  focus({ target });
  assert.deepEqual(closed, [null]);
});

test('source status updates keep the retry button focused and move focus predictably on completion', () => {
  const document = { activeElement: null };
  const node = tag => {
    const value = { ...element(), tag, children: [], parent: null,
      replaceChildren() { this.children = []; },
      appendChild(child) { this.children.push(child); child.parent = this; },
      querySelector(tag) { return this.children.find(child => child.tag === tag) || null; },
      remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
      focus() { document.activeElement = this; }
    };
    Object.defineProperty(value, 'firstElementChild', { get() { return this.children[0]; } });
    return value;
  };
  document.createElement = node;
  const wrap = node('div'), states = new Map([['A', { state: 'error', text: '失败' }]]), retries = new Map();
  const render = helper('renderSourceStates', { $: () => wrap, document, sourceStates: states, sourceRetries: retries,
    sources: [{ id: 'A', label: '来源 A' }], retrySource() {} });
  render();
  const status = wrap.children[0], button = status.querySelector('button');
  button.focus(); retries.set('A', {}); states.set('A', { state: 'busy', text: '重试中' }); render();
  assert.equal(wrap.children[0], status, 'streaming updates must retain the existing source node');
  assert.equal(document.activeElement, button);
  assert.equal(status.querySelector('button'), button);
  assert.equal(button.getAttribute('aria-disabled'), 'true');
  states.set('B', { state: 'done', text: '完成' }); render();
  assert.equal(document.activeElement, button, 'another source must not steal focus');
  retries.delete('A'); states.set('A', { state: 'done', text: '完成' }); render();
  assert.equal(document.activeElement, status);
  assert.equal(status.querySelector('button'), null);
  assert.equal(status.firstElementChild.getAttribute('role'), 'status');
});

test('download labels keep the song name when preflight only returns an error', async () => {
  const marker = element(), button = element();
  const row = { dataset: { token: 'expired' }, querySelector: selector => selector === '.a-dl' ? button : marker };
  const refresh = helper('refreshDownloadMarkers', { queue: ['expired'], markerRequestId: 1,
    downloadedSearchTokens: new Set(), renderSearchResults() {},
    tracks: new Map([['expired', { song_name: '夜空（Live）' }]]), formatPreference: { value: 'ask' },
    document: { querySelectorAll: () => [row] },
    fetch: async () => ({ ok: true, json: async () => ({ items: [{ token: 'expired', status: 'unavailable' }] }) })
  });
  await refresh(1);
  assert.equal(button.getAttribute('aria-label'), '选择下载格式 夜空（Live）');
});

test('sliders support keyboard steps and clamp at the endpoints', () => {
  const slider = element();
  let value;
  slider.setAttribute('aria-valuenow', '75');
  helper('dragControl', { window: { addEventListener() {} } })(slider, ratio => { value = ratio; });
  const press = key => slider.listeners.keydown({ key, preventDefault() {} });
  press('ArrowRight'); assert.equal(value, .8);
  press('Home'); assert.equal(value, 0);
  press('ArrowLeft'); assert.equal(value, 0);
  press('End'); assert.equal(value, 1);
  press('ArrowUp'); assert.equal(value, 1);
});

test('search empty/error messages show the placeholder and hide the table header', () => {
  const nodes = Object.fromEntries(['#resultsHead', '#placeholder', '#placeholder h2', '#placeholder p'].map(id => [id, element()]));
  helper('showSearchMessage', { $: id => nodes[id] })('连接暂时中断', '请重新搜索');
  assert.equal(nodes['#resultsHead'].hidden, true);
  assert.equal(nodes['#placeholder'].hidden, false);
  assert.equal(nodes['#placeholder h2'].textContent, '连接暂时中断');
});

test('Alt track shortcuts still work with a button or slider focused', () => {
  const steps = [];
  const shortcuts = helper('handleShortcuts', { step: value => steps.push(value) });
  for (const tag of ['button', '[role="slider"]']) {
    let prevented = false;
    shortcuts({ code: 'ArrowRight', altKey: true,
      target: { closest: selector => selector.includes(tag) },
      preventDefault() { prevented = true; } });
    assert.equal(prevented, true);
  }
  assert.deepEqual(steps, [1, 1]);
});

test('Space on a button keeps its native activation instead of toggling playback', () => {
  let played = false;
  const shortcuts = helper('handleShortcuts', { $: () => ({ click() { played = true; } }) });
  shortcuts({ code: 'Space', target: { closest: selector => selector.includes('button') } });
  assert.equal(played, false);
});

test('searching again preserves tracks referenced by the current playback queue', () => {
  const tracks = new Map([['old-a', { song_name: 'A' }], ['old-b', { song_name: 'B' }]]);
  const nodes = new Map();
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, { ...element(), value: 'new search', innerHTML: '' });
    return nodes.get(id);
  };
  helper('runSearch', {
    searchRows: new Map(), expandedVersions: new Set(), downloadedSearchTokens: new Set(),
    $, tracks, queue: ['old-a', 'old-b'], activeQueue: ['old-a', 'old-b'], currentToken: 'old-a', searchES: null,
    activeSources: () => ['MiguMusicClient'], setStatus() {}, setView() {}, rememberSearch() {},
    EventSource: function() { this.addEventListener = () => {}; },
    selectedTokens: new Set(), sourceStates: new Map(), sourceRetries: new Map(), searchQuery: '',
    pruneTracks() {}, updateSelection() {}, setSourceState() {}, renderSourceStates() {}
  })();
  assert.equal(tracks.has('old-b'), true, 'the next song must remain playable');
});

function searchRetryContext() {
  const streams = [], nodes = new Map();
  const context = vm.createContext({
    searchES: null, sourceRetries: new Map(), searchQuery: 'original query',
    searchRows: new Map(), expandedVersions: new Set(), downloadedSearchTokens: new Set(), renderSearchResults() {},
    queue: ['kept'], tracks: new Map([['kept', { token: 'kept', source_id: 'A', identity: 'one' }]]),
    selectedTokens: new Set(['kept']), activeQueue: ['kept'], sources: [{ id: 'A' }, { id: 'B' }],
    sourceStates: new Map([['A', { state: 'warning' }], ['B', { state: 'error' }]]),
    $: id => { if (!nodes.has(id)) nodes.set(id, { ...element(), value: 'edited input' }); return nodes.get(id); },
    EventSource: function(url) {
      this.url = url; this.listeners = {}; this.closed = false;
      this.addEventListener = (name, fn) => { this.listeners[name] = fn; };
      this.close = () => { this.closed = true; };
      this.emit = (name, data = {}) => this.listeners[name]?.({ data: JSON.stringify(data) });
      streams.push(this);
    },
    setSourceState(id, state, text) { context.sourceStates.set(id, { state, text }); },
    setStatus() {}, renderSourceStates() {}, scheduleDownloadMarkers() {}, addRow() {},
    updateSelection() {}, showSearchMessage() {}, sourceErrorMessage: () => 'failed',
    rememberSearch() {}, setView() {}, pruneTracks() {}, activeSources: () => ['A', 'B']
  });
  for (const name of ['runSearch', 'retrySource']) vm.runInContext(source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0], context);
  return { context, streams, nodes };
}

test('source retry uses the original query and preserves selection and playback while deduplicating', () => {
  const { context, streams } = searchRetryContext();
  context.retrySource('A'); context.retrySource('A');
  assert.equal(streams.length, 1);
  assert.match(streams[0].url, /q=original%20query&sources=A/);
  streams[0].emit('result', { token: 'duplicate', source_id: 'A', identity: 'one' });
  streams[0].emit('result', { token: 'new', source_id: 'A', identity: 'two' });
  assert.deepEqual([...context.queue], ['kept', 'new']);
  assert.deepEqual([...context.selectedTokens], ['kept']);
  assert.deepEqual([...context.activeQueue], ['kept']);
  streams[0].emit('source_done', { source: 'A', count: 2 }); streams[0].emit('done');
  assert.equal(context.sourceStates.get('A').state, 'done');
  assert.equal(context.sourceStates.get('B').state, 'error');
  assert.equal(context.sourceRetries.size, 0);
});

test('parallel retries remain independent and a new search invalidates all old events', () => {
  const { context, streams } = searchRetryContext();
  context.retrySource('A'); context.retrySource('B');
  streams[0].onerror();
  assert.equal(context.sourceStates.get('A').state, 'error');
  assert.equal(context.sourceStates.get('B').state, 'busy');
  context.runSearch();
  assert.equal(streams[1].closed, true);
  streams[1].emit('result', { token: 'late', source_id: 'B', identity: 'late' });
  streams[1].emit('source_done', { source: 'B' });
  assert.equal(context.queue.length, 0);
  assert.equal(context.sourceStates.get('B').state, 'busy');
  assert.equal(context.searchQuery, 'edited input');
});

test('main search completion counts results added by source retry before other sources finish', () => {
  const { context, streams } = searchRetryContext();
  const statuses = [];
  context.setStatus = (busy, text) => statuses.push([busy, text]);
  context.runSearch();
  streams[0].emit('source_error', { source: 'A' }); context.retrySource('A');
  streams[1].emit('result', { token: 'retried', source_id: 'A', identity: 'new' });
  streams[0].emit('done');
  assert.deepEqual(statuses.at(-1), [true, '共 1 个版本']);
  streams[1].emit('source_done', { source: 'A', count: 1 }); streams[1].emit('done');
  assert.deepEqual(statuses.at(-1), [false, '共 1 个版本']);
});

test('music trash dialog resets consent and accepts only the explicit Trash action', async () => {
  const dialog = element(), title = element();
  dialog.showModal = () => { dialog.open = true; };
  const confirm = helper('confirmMusicTrash', { $: id => id === '#musicTrashDialog' ? dialog : title });
  for (const choice of ['', 'cancel', 'trash']) {
    dialog.returnValue = 'trash';
    const answer = confirm('<song>');
    assert.equal(dialog.returnValue, '');
    assert.match(title.textContent, /<song>/);
    dialog.returnValue = choice; dialog.open = false; dialog.listeners.close();
    assert.equal(await answer, choice === 'trash');
  }
});

test('trash confirmation retains the clicked button after DOM event dispatch ends', async () => {
  let resolveConsent;
  const calls = [], button = element();
  const handler = source.match(/li\.querySelector\('\.library-delete'\)\.onclick = (async \(e\) => \{[^]*?\n      \});/)[1];
  const click = vm.runInNewContext(`(${handler})`, {
    t: { song_name: 'Song', delete_url: '/delete/song', relative: 'song.wav', restore_key: 'identity' },
    confirmMusicTrash: () => new Promise(resolve => { resolveConsent = resolve; }),
    tracks: new Map(), currentToken: null, playingFile: null, libraryQueue: [], reconcileLocalQueue() {}, renderQueue() {},
    loadLibrary: async () => {}, toast() {}, fetch: async (url, options) => {
      calls.push([url, options.headers['If-Match']]); return { ok: true, status: 204 };
    }
  });
  const event = { currentTarget: button };
  const pending = click(event);
  event.currentTarget = null; // Browsers clear this when synchronous dispatch ends.
  resolveConsent(true); await pending;
  assert.deepEqual(calls, [['/delete/song', 'identity']]);
});

test('restored interruptions offer lookup instead of stale retry or progress streaming', () => {
  const nodes = new Map(), lookups = [];
  const item = { ...element(), querySelector: id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); } };
  const tasks = new Map(), input = {};
  helper('trackDownload', {
    downloadTasks: tasks, refreshTaskCounts() {}, scheduleDownloadMarkers() {},
    EventSource() { assert.fail('interrupted tasks cannot resume SSE'); },
    setPanel() {}, $: () => input, sources: [{ id: 'A' }], runSearch: srcs => lookups.push([...srcs])
  })('interrupted', item, null, () => {}, { status: 'interrupted', restored: true, source_id: 'A', song_name: 'Song', singers: 'Artist' });
  assert.equal(nodes.get('.dl-retry').hidden, true);
  assert.equal(nodes.get('.dl-find').hidden, false);
  assert.equal(nodes.get('.prog').textContent, '已中断');
  assert.match(nodes.get('.dl-delete').getAttribute('aria-label'), /移除记录/);
  nodes.get('.dl-find').onclick();
  assert.equal(input.value, 'Song Artist');
  assert.deepEqual(lookups, [['A']]);
});

test('track pruning retains search, playback, current song and active batch references', () => {
  const tracks = new Map(['search', 'play', 'current', 'download', 'batch', 'library', 'format', 'stale'].map(t => [t, {}]));
  helper('pruneTracks', { tracks, queue: ['search'], activeQueue: ['play'], libraryQueue: ['library'],
    currentToken: 'current', downloadingTokens: new Set(['download']), batchTokens: new Set(['batch']), formatTokens: new Set(['format']) })();
  assert.equal(tracks.has('stale'), false);
  assert.equal(tracks.size, 7);
});

test('repeat off stops, repeat all wraps, and repeat one applies only to automatic advance', () => {
  const next = helper('nextToken');
  assert.equal(next(['a', 'b'], 'b', 1, 'off'), null);
  assert.equal(next(['a', 'b'], 'b', 1, 'all'), 'a');
  assert.equal(next(['a', 'b'], 'a', -1, 'all'), 'b');
  assert.equal(next(['a', 'b'], 'a', 1, 'one', true), 'a');
  assert.equal(next(['a', 'b'], 'a', 1, 'one', false), 'b');
  assert.equal(next([], 'a', 1, 'all'), null);
});

test('shuffle produces a permutation with the current track first', () => {
  const context = vm.createContext({ activeQueue: ['a', 'b', 'c', 'd'], currentToken: 'c', shuffleOrder: [] });
  const fn = source.match(/function resetShuffle\([^]*?\n\}/)[0];
  vm.runInContext(fn + '\nresetShuffle();', context);
  assert.equal(context.shuffleOrder[0], 'c');
  assert.deepEqual([...context.shuffleOrder].sort(), ['a', 'b', 'c', 'd']);
  assert.deepEqual(context.activeQueue, ['a', 'b', 'c', 'd']);
});

test('next-up moves a queued track without duplicates and preserves shuffle priority', () => {
  const context = vm.createContext({ tracks: new Map(['a', 'b', 'c'].map(t => [t, {}])),
    activeQueue: ['a', 'b', 'c'], shuffleOrder: ['a', 'c', 'b'], currentToken: 'a', renderQueue() {}, toast() {} });
  vm.runInContext(source.match(/function enqueueNext\([^]*?\n\}/)[0] + '\nenqueueNext("c");', context);
  assert.deepEqual([...context.activeQueue], ['a', 'c', 'b']);
  assert.deepEqual([...context.shuffleOrder], ['a', 'c', 'b']);
});

test('batch selection becomes indeterminate when additional results stream in', () => {
  const nodes = new Map();
  helper('updateSelection', { $: id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); },
    queue: ['a', 'b'], visibleSearchTokens: ['a', 'b'], selectedTokens: new Set(['a']), batchDownloading: false })();
  assert.equal(nodes.get('#selectAll').indeterminate, true);
  assert.equal(nodes.get('#selectAll').checked, false);
  assert.equal(nodes.get('#downloadSelected').disabled, false);
});

test('duplicate active downloads are ignored and failed starts unlock retry', async () => {
  const tokens = new Set(['busy']);
  let requests = 0;
  const start = helper('startDownload', { tracks: new Map([['busy', {}], ['new', {}]]), downloadingTokens: tokens,
    fetch: async () => { requests++; throw Error('offline'); }, toast() {} });
  assert.equal(await start('busy'), false);
  assert.equal(requests, 0);
  assert.equal(await start('new'), false);
  assert.equal(tokens.has('new'), false);
  assert.equal(requests, 1);
});

test('batch download snapshots selection, handles failures, and releases protection', async () => {
  const selected = new Set(['a', 'b']);
  const batch = new Set();
  const started = [];
  const context = vm.createContext({ queue: ['a', 'b'], selectedTokens: selected, batchTokens: batch, batchDownloading: false,
    downloadPlanning: false, formatPreference: { value: 'ask' },
    planDownloads: async tokens => ({ items: tokens.map(token => ({ token, status: 'ready' })), duplicate: false }),
    chooseDownloadFormat: async () => 'mp3',
    updateSelection() {}, pruneTracks() {}, toast() {}, document: { querySelectorAll: () => [] },
    startDownload: async token => { assert.equal(batch.size, 2); started.push(token); return token === 'a'; }
  });
  const fn = source.match(/async function downloadSelected\([^]*?\n\}/)[0];
  await vm.runInContext(fn + '\ndownloadSelected();', context);
  assert.deepEqual(started, ['a', 'b']);
  assert.deepEqual([...selected], ['b']);
  assert.equal(batch.size, 0);
  assert.equal(context.batchDownloading, false);
});

function formatDialogHarness(exts, capability = true) {
  const nodes = new Map();
  const $ = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const dialog = $('#downloadFormatDialog');
  dialog.showModal = () => { dialog.open = true; };
  const tokens = exts.map((_, i) => String(i));
  const formatTokens = new Set();
  const choose = helper('chooseDownloadFormat', {
    $, tracks: new Map(exts.map((ext, i) => [String(i), { ext, song_name: 'Song', singers: 'Artist' }])),
    originalFormat: helper('originalFormat'), formatTokens,
    fetch: async () => ({ ok: true, json: async () => ({ mp3_conversion: capability }) })
  });
  const close = value => {
    dialog.returnValue = value; dialog.open = false; dialog.listeners.close();
  };
  return { $, choose, tokens, close, formatTokens };
}

test('FLAC is offered only for wholly original FLAC selections', async () => {
  for (const [exts, visible] of [[['flac'], true], [['.FLAC', 'flac'], true], [['mp3'], false], [['flac', 'mp3'], false], [['wav'], false]]) {
    const h = formatDialogHarness(exts);
    const result = h.choose(h.tokens);
    assert.equal(h.$('#downloadFormatFlacOption').hidden, !visible);
    assert.equal(h.formatTokens.size, exts.length);
    h.close('cancel');
    assert.equal(await result, null);
    assert.equal(h.formatTokens.size, 0);
  }
});

test('native MP3 remains enabled without conversion tools and cancel starts nothing', async () => {
  const h = formatDialogHarness(['mp3'], false);
  const result = h.choose(h.tokens);
  assert.equal(h.$('#downloadFormatMp3').disabled, false);
  assert.equal(h.$('#downloadFormatConfirm').disabled, false);
  h.close('download');
  assert.equal(await result, 'mp3');
  let started = false;
  await helper('requestDownload', {
    downloadPlanning: false, formatTokens: new Set(), formatPreference: { value: 'ask' }, $: () => ({ open: false }),
    downloadingTokens: new Set(), chooseDownloadFormat: async () => null,
    startDownload: async () => { started = true; }
  })('track');
  assert.equal(started, false);
});

test('missing conversion tools disable MP3 but leave native FLAC usable', async () => {
  const h = formatDialogHarness(['flac'], false);
  const result = h.choose(h.tokens);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.$('#downloadFormatMp3').disabled, true);
  assert.equal(h.$('#downloadFormatFlac').disabled, false);
  h.$('#downloadFormatMp3').checked = false;
  h.$('#downloadFormatFlac').checked = true;
  h.$('#downloadFormatFlac').onchange();
  assert.equal(h.$('#downloadFormatConfirm').disabled, false);
  h.close('download');
  assert.equal(await result, 'flac');
});

test('batch cancel retains selection and does not enqueue downloads', async () => {
  const selected = new Set(['a']);
  const batch = new Set();
  await helper('downloadSelected', {
    queue: ['a'], selectedTokens: selected, batchTokens: batch, batchDownloading: false,
    downloadPlanning: false, formatPreference: { value: 'ask' },
    chooseDownloadFormat: async () => null, updateSelection() {}, pruneTracks() {},
    document: { querySelectorAll: () => [] },
    startDownload() { assert.fail('cancel must not download'); }
  })();
  assert.equal(selected.has('a'), true);
  assert.equal(batch.size, 0);
});

test('download request carries the selected format', async () => {
  let payload;
  await helper('startDownload', {
    tracks: new Map([['song', {}]]), downloadingTokens: new Set(), toast() {},
    fetch: async (_, options) => { payload = JSON.parse(options.body); return { json: async () => ({ error: 'test' }) }; }
  })('song', null, 'flac');
  assert.deepEqual(payload, { token: 'song', format: 'flac', duplicate: false,
    organization: { layout: 'source', naming: 'title-artist' } });
});

test('dialog keyboard input never triggers playback shortcuts', () => {
  helper('handleShortcuts', { step() { assert.fail('must not change track'); } })({
    code: 'ArrowRight', altKey: true, target: { closest: selector => selector === 'dialog' }
  });
});

test('download tracking multiplexes batch tasks over one SSE stream and keeps duplicate guard through connection loss', () => {
  const streams = [];
  let releases = 0;
  const tasks = new Map();
  const makeItem = () => {
    const nodes = new Map();
    return { item: { ...element(), querySelector: id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); } }, nodes };
  };
  const ctx = vm.createContext({
    downloadTasks: tasks, downloadStream: null, pendingDownloadRequests: 0,
    updateLeaveWarning() {}, refreshTaskCounts() {}, scheduleDownloadMarkers() {},
    fetch() {}, toast() {}, mb: value => String(value), removeDlItem() {}, loadLibrary() {},
    $: () => ({ querySelector: () => null, prepend() {} }),
    desktopReady: false,
    EventSource: function(url) {
      this.url = url; this.listeners = {}; this.closed = false;
      this.addEventListener = (name, fn) => { this.listeners[name] = fn; };
      this.close = () => { this.closed = true; };
      streams.push(this);
    }
  });
  for (const name of ['closeDownloadStream', 'syncDownloadStream', 'trackDownload']) {
    vm.runInContext(source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0], ctx);
  }
  const items = Array.from({ length: 8 }, () => makeItem());
  items.forEach(({ item }, index) => ctx.trackDownload(`job-${index}`, item, null, () => releases++));
  assert.equal(streams.length, 1);
  assert.equal(streams[0].url, '/api/downloads/progress');
  streams[0].onerror();
  assert.equal(releases, 0);
  assert.match(items[0].nodes.get('.prog').textContent, /重连/);
  assert.match(items[7].nodes.get('.prog').textContent, /重连/);
  for (let i = 0; i < 8; i++) {
    streams[0].listeners.progress({ data: JSON.stringify({ download_id: `job-${i}`, status: 'done', format: 'mp3', downloaded: 100 }) });
  }
  assert.equal(releases, 8);
  assert.equal(streams[0].closed, true);
});

test('an old download release cannot unlock a newer retry of the same track', async () => {
  const tokens = new Set();
  const releases = [];
  const start = helper('startDownload', { tracks: new Map([['a', {}]]), downloadingTokens: tokens,
    downloadTasks: new Map(), setPanel() {},
    fetch: async () => ({ json: async () => ({ download_id: 'job' }) }), toast() {},
    addDlItem: () => ({}), trackDownload: (id, item, btn, release) => releases.push(release) });
  await start('a'); releases[0]();
  await start('a'); releases[0]();
  assert.equal(tokens.has('a'), true);
  releases[1]();
  assert.equal(tokens.has('a'), false);
});

test('a slow older library response cannot overwrite the latest library', async () => {
  const responses = [];
  const nodes = new Map();
  const load = helper('readLibrary', { libraryRequestId: 0, libraryQueue: [], activeQueue: [], shuffleOrder: [], tracks: new Map(),
    libraryLoading: false, libraryLoaded: false, libraryErrorMessage: '', renderLibrary() {}, pruneTracks() {}, scheduleDownloadMarkers() {},
    $: id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); }, renderQueue() {}, reconcileLocalQueue() {},
    fetch: () => new Promise(resolve => responses.push(resolve)) });
  const old = load();
  const recent = load();
  responses[1]({ ok: true, json: async () => ({ directory: 'new', tracks: [] }) });
  await recent;
  responses[0]({ ok: true, json: async () => ({ directory: 'old', tracks: [] }) });
  await old;
  assert.equal(nodes.get('#downloadDir').textContent, 'new');
});

test('default MP3 download bypasses format selection but still performs duplicate preflight', async () => {
  const calls = [];
  const protectedTokens = new Set();
  await helper('requestDownload', {
    downloadingTokens: new Set(), downloadPlanning: false, formatTokens: protectedTokens,
    formatPreference: { value: 'mp3' }, $: () => ({ open: false }),
    chooseDownloadFormat() { assert.fail('default format should not prompt'); },
    planDownloads: async (tokens, format) => {
      assert.equal(protectedTokens.has('song'), true);
      calls.push(['plan', [...tokens], format]);
      return { items: [{ token: 'song', status: 'ready' }], duplicate: false };
    },
    startDownload: async (...args) => calls.push(['start', ...args])
  })('song', null);
  assert.deepEqual(calls, [['plan', ['song'], 'mp3'], ['start', 'song', null, 'mp3', false]]);
  assert.equal(protectedTokens.size, 0);
});

test('batch defaults skip existing and unavailable files while submitting ready tracks', async () => {
  const selected = new Set(['saved', 'native', 'blocked']);
  const started = [];
  await helper('downloadSelected', {
    queue: [...selected], selectedTokens: selected, batchTokens: new Set(), batchDownloading: false,
    downloadPlanning: false, formatPreference: { value: 'mp3' }, updateSelection() {}, pruneTracks() {}, toast() {},
    document: { querySelectorAll: () => [] },
    planDownloads: async () => ({ duplicate: false, items: [
      { token: 'saved', status: 'existing' }, { token: 'native', status: 'ready' },
      { token: 'blocked', status: 'unavailable' }
    ] }),
    startDownload: async token => { started.push(token); return true; }
  })();
  assert.deepEqual(started, ['native']);
  assert.deepEqual([...selected], ['saved', 'blocked']);
});

test('preflight failure never starts a download and releases its planning lock', async () => {
  const context = vm.createContext({ downloadPlanning: false,
    fetch: async () => ({ ok: false, json: async () => ({ error: 'cannot inspect files' }) }),
    toast() {}, confirmDownloadPlan() { assert.fail('no invalid plan confirmation'); }
  });
  vm.runInContext(source.match(/async function planDownloads\([^]*?\n\}/)[0], context);
  assert.equal(await vm.runInContext('planDownloads(["a"], "mp3")', context), null);
  assert.equal(context.downloadPlanning, false);
});

test('a single existing file requires confirmation and cancel returns no plan', async () => {
  let reviews = 0;
  const plan = helper('planDownloads', { downloadPlanning: false, toast() {},
    fetch: async () => ({ ok: true, json: async () => ({ items: [{ token: 'a', status: 'existing' }] }) }),
    confirmDownloadPlan: async () => { reviews++; return null; }
  });
  assert.equal(await plan(['a'], 'mp3'), null);
  assert.equal(reviews, 1);
});

test('restored completed tasks remain accessible without duplicate notifications or progress connections', () => {
  const nodes = new Map();
  const item = { ...element(), querySelector: id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); } };
  const completed = [];
  let release = 0;
  const tasks = new Map();
  helper('trackDownload', {
    downloadTasks: tasks, desktopReady: false, refreshTaskCounts() {}, scheduleDownloadMarkers() {}, mb: value => String(value),
    $: () => ({ querySelector: () => null, prepend: node => completed.push(node) }),
    EventSource() { assert.fail('completed tasks do not need an SSE connection'); },
    toast() { assert.fail('restoring should not repeat completion toasts'); },
    loadLibrary() { assert.fail('restoring a completed item should not reload library per item'); }
  })('done', item, null, () => release++, { status: 'done', format: 'mp3', downloaded: 100, file_url: '/api/file/done' });
  assert.equal(tasks.get('done').status, 'done');
  assert.deepEqual(completed, [item]);
  assert.equal(nodes.get('.dl-open').hidden, false);
  assert.equal(release, 1);
});

test('failure messages remain complete and expose retry', () => {
  let listener;
  const nodes = new Map();
  const item = { ...element(), querySelector: id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); } };
  const tasks = new Map();
  const ctx = vm.createContext({
    downloadTasks: tasks, downloadStream: null, pendingDownloadRequests: 0,
    updateLeaveWarning() {}, refreshTaskCounts() {}, scheduleDownloadMarkers() {},
    EventSource: function() {
      this.addEventListener = (name, fn) => { if (name === 'progress') listener = fn; };
      this.close = () => {};
    }
  });
  for (const name of ['closeDownloadStream', 'syncDownloadStream', 'trackDownload']) {
    vm.runInContext(source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0], ctx);
  }
  ctx.trackDownload('failed', item);
  const message = '无法转换音频：请安装 FFmpeg 和 FFprobe，并在下载面板点击重新检测后再试一次';
  listener({ data: JSON.stringify({ download_id: 'failed', status: 'error', message }) });
  assert.equal(nodes.get('.dl-error').textContent, '歌曲：' + message);
  assert.equal(nodes.get('.dl-retry').hidden, false);
});

test('older marker responses cannot replace the current search state', async () => {
  const states = [];
  let finish;
  const refresh = helper('refreshDownloadMarkers', {
    queue: ['new'], markerRequestId: 2, formatPreference: { value: 'mp3' },
    fetch: () => new Promise(resolve => { finish = resolve; }),
    document: { querySelectorAll() { states.push('touched'); return []; } }
  });
  const pending = refresh(1);
  finish({ ok: true, json: async () => ({ items: [] }) });
  await pending;
  assert.deepEqual(states, []);
});

test('restoring reconciles removed terminal tasks and refreshes file availability', async () => {
  const removed = [];
  const updates = [];
  const tasks = new Map([
    ['old-error', { status: 'error', item: 'old', record: {} }],
    ['done', { status: 'done', item: 'done', record: { updated: 1 }, restore: record => updates.push(record) }],
    ['active', { status: 'downloading', item: 'active' }]
  ]);
  await helper('restoreDownloads', {
    downloadTasks: tasks, $: () => element(),
    fetch: async () => ({ ok: true, json: async () => ({ tasks: [{ download_id: 'done', status: 'done', updated: 2 }] }) }),
    removeDlItem: item => removed.push(item), toast() { assert.fail('snapshot should restore'); }
  })();
  assert.deepEqual(removed, ['old']);
  assert.equal(updates.length, 1);
  assert.equal(updates[0].file_url, undefined);
});

test('repeat local export offers and submits explicit copy despite conflict error text', async () => {
  const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  $('#downloadPlanList').replaceChildren = () => {};
  $('#downloadPlanList').appendChild = () => {};
  $('#downloadPlanDialog').showModal = () => {};
  const conflict = { status: 'existing', format: 'mp3', can_download: true, error: 'already exists', code: 'already_downloaded' };
  const confirmation = helper('confirmDownloadPlan', {
    $, desktopReady: false, esc: value => value, downloadPlanLabel: () => 'existing',
    document: { createElement: () => element() }
  })([conflict], 'mp3');
  assert.equal($('#downloadPlanCopy').hidden, false);
  $('#downloadPlanDialog').returnValue = 'copy';
  $('#downloadPlanDialog').listeners.close();
  assert.equal(await confirmation, 'copy');
  const bodies = [];
  const button = {};
  await helper('exportLocalMp3', {
    downloadTasks: new Map(), confirmDownloadPlan: async () => 'copy',
    fetch: async (url, options) => {
      bodies.push(JSON.parse(options.body));
      return { ok: bodies.length > 1, json: async () => bodies.length === 1 ? conflict : { download_id: 'copy' } };
    }, addDlItem: () => ({}), trackDownload() {}, setPanel() {}, toast() { assert.fail('copy must succeed'); }
  })({ relative: 'original.flac', song_name: 'Song' }, button);
  assert.deepEqual(bodies.map(body => body.duplicate), [false, true]);
  assert.equal(button.disabled, false);
});

test('library filtering combines format and normalized words across title, artist and album', () => {
  const items = [
    { token: 'a', song_name: '晴天（现场版）', singers: 'Alice', album: 'Live 2026', ext: 'flac', modified: 1 },
    { token: 'b', song_name: '晴天', singers: 'Alice', album: 'Studio', ext: 'mp3', modified: 3 },
    { token: 'c', song_name: '夜航', singers: 'Bob', album: 'Live 2026', ext: 'flac', modified: 2 }
  ];
  const select = helper('selectLibraryTracks', { originalFormat: helper('originalFormat') });
  assert.deepEqual(Array.from(select(items, ' ＡＬＩＣＥ  live ', 'flac', 'recent'), t => t.token), ['a']);
  assert.deepEqual(Array.from(select(items, '晴天', '', 'recent'), t => t.token), ['b', 'a']);
  assert.equal(select(items, '不存在', '', 'recent').length, 0);
  assert.equal(select(items, '', 'wav', 'recent').length, 0);
  assert.deepEqual(items.map(t => t.token), ['a', 'b', 'c'], 'filtering must not mutate source order');
});

test('library sorts are deterministic and keep versions with the same title', () => {
  const items = [
    { token: 'a', song_name: 'Track 10', singers: 'Beta', relative: 'a', modified: 2 },
    { token: 'b', song_name: 'Track 2', singers: 'Alpha', relative: 'b', modified: 1 },
    { token: 'c', song_name: 'Track 2', singers: 'Alpha', relative: 'c', modified: 3 }
  ];
  const select = helper('selectLibraryTracks', { originalFormat: helper('originalFormat') });
  for (const sort of ['title', 'artist']) assert.deepEqual(Array.from(select(items, '', '', sort), t => t.token), ['b', 'c', 'a']);
  assert.deepEqual(Array.from(select(items, '', '', 'recent'), t => t.token), ['c', 'a', 'b']);
});

test('switching between search and library hides only the view and preserves playback state', () => {
  const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const body = element();
  let closed = 0;
  const setView = helper('setView', { $, document: { body }, setPanel: value => { assert.equal(value, null); closed++; } });
  setView('library');
  assert.equal($('#searchView').hidden, true);
  assert.equal($('#libraryView').hidden, false);
  assert.equal($('#libraryButton').getAttribute('aria-current'), 'page');
  setView('search');
  assert.equal($('#libraryView').hidden, true);
  assert.equal($('#libraryButton').getAttribute('aria-current'), undefined);
  setView('favorites');
  assert.equal($('#searchView').hidden, true);
  assert.equal($('#libraryView').hidden, true);
  assert.equal($('#favoritesView').hidden, false);
  assert.equal($('#favoritesButton').getAttribute('aria-current'), 'page');
  assert.equal(closed, 3);
});

test('library refresh failures preserve the last known queue and expose recovery', async () => {
  const context = vm.createContext({ libraryRequestId: 0, libraryLoaded: true, libraryLoading: false,
    libraryErrorMessage: '', libraryQueue: ['saved'], tracks: new Map([['saved', {}]]), ...libraryContext(),
    $: () => element(), renderLibrary() {}, fetch: async () => ({ ok: false }) });
  vm.runInContext(source.match(/async function readLibrary\([^]*?\n\}/)[0], context);
  await vm.runInContext('readLibrary()', context);
  assert.match(context.libraryErrorMessage, /上次读取/);
  assert.equal(context.libraryLoading, false);
  assert.deepEqual(context.libraryQueue, ['saved']);
});

test('refresh removes missing local tracks even when they are filtered out', async () => {
  const context = vm.createContext({ libraryRequestId: 0, libraryLoaded: true, libraryLoading: false,
    libraryErrorMessage: '', libraryQueue: ['missing', 'kept'], currentToken: 'remote',
    activeQueue: ['remote', 'missing', 'kept'], shuffleOrder: ['missing', 'kept', 'remote'],
    tracks: new Map([['remote', {}], ['missing', {}], ['kept', {}]]),
    $: () => element(), renderLibrary() {}, renderQueue() {}, reconcileLocalQueue() {}, pruneTracks() {}, scheduleDownloadMarkers() {},
    ...libraryContext(), fetch: async () => ({ ok: true, json: async () => ({ directory: '/music', tracks: [{ token: 'kept' }] }) }) });
  vm.runInContext(source.match(/async function readLibrary\([^]*?\n\}/)[0], context);
  await vm.runInContext('readLibrary()', context);
  assert.equal(context.tracks.has('missing'), false);
  assert.deepEqual(Array.from(context.activeQueue), ['remote', 'kept']);
  assert.deepEqual(Array.from(context.libraryQueue), ['kept']);
});

test('changing download directory invalidates old file actions even if the next read fails', async () => {
  const nodes = new Map();
  const context = vm.createContext({ libraryRequestId: 4, libraryLoaded: true, libraryLoading: false,
    libraryErrorMessage: '', libraryQueue: ['local-a'], currentToken: 'remote',
    activeQueue: ['remote', 'local-a'], shuffleOrder: ['local-a', 'remote'],
    tracks: new Map([['remote', {}], ['local-a', { local: true }]]),
    $: id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); },
    ...libraryContext(), renderLibrary() {}, renderQueue() {}, fetch: async () => ({ ok: false }) });
  for (const name of ['invalidateLibrary', 'readLibrary', 'loadLibrary']) {
    vm.runInContext(source.match(new RegExp(`(?:async )?function ${name}\\([^]*?\\n\\}`))[0], context);
  }
  vm.runInContext('invalidateLibrary()', context);
  assert.equal(context.libraryRequestId, 5);
  await vm.runInContext('loadLibrary()', context);
  assert.equal(context.libraryLoaded, false);
  assert.equal(context.tracks.has('local-a'), false);
  assert.equal(context.libraryQueue.length, 0);
  assert.deepEqual(Array.from(context.activeQueue), ['remote']);
  assert.doesNotMatch(context.libraryErrorMessage, /上次读取/);
});

function renderFilteredLibrary(desktopReady) {
  const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, { ...element(), value: '' }); return nodes.get(id); };
  const rows = [];
  $('#libraryList').replaceChildren = () => {};
  $('#libraryList').appendChild = row => rows.push(row);
  const calls = [];
  helper('renderLibrary', { $, libraryQueue: ['hidden', 'shown'], libraryLoading: false, libraryLoaded: true,
    libraryErrorMessage: '', currentToken: null, desktopReady,
    visibleLibraryTracks: () => [{ token: 'shown', song_name: '现场版', singers: '', ext: 'mp3', stream_url: '/local/shown' }],
    document: { createElement: () => {
      const buttons = new Map();
      return { ...element(), querySelector: selector => {
        if (!buttons.has(selector)) buttons.set(selector, element()); return buttons.get(selector);
      } };
    } },
    esc: value => value || '', mb: () => '1MB', ICON_PLAY: '', ICON_FOLDER: '', ICON_TRASH: '',
    play: (token, tokens) => calls.push([token, Array.from(tokens)])
  })();
  return { rows, calls };
}

test('local library hides the save link only in the desktop app', () => {
  for (const desktopReady of [false, true]) {
    const { rows } = renderFilteredLibrary(desktopReady);
    const link = rows[0].innerHTML.match(/<a\b[^>]*class="library-save"[^>]*>/);
    assert.ok(link);
    assert.equal(/\shidden\b/.test(link[0]), desktopReady);
  }
});

test('playing a filtered library uses a snapshot without including hidden tracks', () => {
  const { rows, calls } = renderFilteredLibrary(false);
  assert.equal(calls.length, 0, 'rendering a filter must not change playback');
  rows[0].querySelector('.library-play').onclick();
  assert.deepEqual(calls, [['shown', ['shown']]]);
  rows[0].ondblclick({ target: { closest: selector => selector.includes('a') } });
  assert.equal(calls.length, 1, 'saving a file must not start playback');
});

test('contextual batch toolbar stays hidden until tracks are selected while search header actions show', () => {
  const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const selected = new Set();
  const run = () => helper('updateSelection', {
    $, queue: ['a', 'b'], visibleSearchTokens: ['a', 'b'], selectedTokens: selected, batchDownloading: false
  })();
  run();
  assert.equal($('#searchHeadActions').hidden, false);
  assert.equal($('#resultsToolbar').hidden, true);
  selected.add('a');
  run();
  assert.equal($('#resultsToolbar').hidden, false);
  assert.match($('#selectionCount').textContent, /已选 1 首/);
});

test('now-playing download control reflects empty, streaming and saved states', () => {
  const readyIcon = element(), doneIcon = element();
  const dlBtn = { ...element(), querySelector: sel => sel === '.ic-dl-ready' ? readyIcon : doneIcon };
  const stageBtn = element();
  const $ = id => id === '#downloadCurrent' ? dlBtn : id === '#stageDownloadBtn' ? stageBtn : null;
  const tracks = new Map();
  const downloaded = new Set();
  const run = token => helper('updateDownloadCurrent', {
    $, tracks, currentToken: token, downloadedSearchTokens: downloaded
  })();
  run(null);
  assert.equal(dlBtn.disabled, true);
  tracks.set('remote', { song_name: '夜航', pendingResolution: false });
  run('remote');
  assert.equal(dlBtn.disabled, false);
  assert.equal(dlBtn.classList.contains('is-downloaded'), false);
  assert.equal(readyIcon.attributes.has('hidden'), false);
  assert.equal(doneIcon.attributes.has('hidden'), true);
  assert.match(dlBtn.getAttribute('aria-label'), /下载 夜航/);
  downloaded.add('remote');
  run('remote');
  assert.equal(dlBtn.classList.contains('is-downloaded'), true);
  assert.equal(readyIcon.attributes.has('hidden'), true);
  assert.equal(doneIcon.attributes.has('hidden'), false);
  assert.match(stageBtn.textContent, /已在本地音乐/);
});

test('color-scheme preference syncs meta tag and removes storage entry when reverting to system', () => {
  const store = new Map();
  const meta = { content: 'light dark' };
  const select = { value: 'system' };
  const apply = helper('applyThemePreference', {
    themeStorageKey: 'soundtrack-color-scheme',
    themePreference: select,
    document: { querySelector: () => meta },
    localStorage: {
      setItem: (k, v) => store.set(k, v),
      removeItem: k => store.delete(k)
    },
    toast() {}
  });
  apply('dark', true);
  assert.equal(meta.content, 'dark');
  assert.equal(select.value, 'dark');
  assert.equal(store.get('soundtrack-color-scheme'), 'dark');
  apply('system', true);
  assert.equal(meta.content, 'light dark');
  assert.equal(select.value, 'system');
  assert.equal(store.has('soundtrack-color-scheme'), false);
});

test('unified top search input switches context across views while preserving online search draft', () => {
  const nodes = {
    '#searchInput': { value: '', placeholder: '' },
    '#searchBtn': { hidden: false },
    '#librarySearch': { value: 'flac live' },
    '#favoritesSearch': { value: '林间' }
  };
  const sync = helper('syncSearchBarForView', { $: id => nodes[id], onlineSearchDraft: '夜航' });
  sync('library');
  assert.equal(nodes['#searchInput'].value, 'flac live');
  assert.equal(nodes['#searchBtn'].hidden, true);
  sync('favorites');
  assert.equal(nodes['#searchInput'].value, '林间');
  assert.equal(nodes['#searchBtn'].hidden, true);
  sync('search');
  assert.equal(nodes['#searchInput'].value, '夜航');
  assert.equal(nodes['#searchBtn'].hidden, false);
});

test('favorite row highlights update on track switch and clear on stop', () => {
  const favRow = element();
  favRow.dataset.favoriteKey = '["remote","MiguMusicClient","id-1"]';
  const searchRow = element();
  searchRow.classList.add('playing');
  const nodes = new Map();
  const $ = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const document = {
    querySelectorAll: selector => selector.includes('.favorite-item') && !selector.includes('.playing') ? [favRow] : [searchRow, favRow],
    querySelector: () => null
  };
  const track = { song_name: 'Song', singers: 'Artist', source_id: 'MiguMusicClient', identity: 'id-1' };
  helper('showNowPlaying', {
    $, document, tracks: new Map([['tok', track]]), currentToken: 'tok', sources: [{ id: 'MiguMusicClient', label: '咪咕' }],
    FavoritesState: { key: item => item === track ? favRow.dataset.favoriteKey : '' },
    updateFavoriteCurrent() {}, updateDownloadCurrent() {}, applyStageAmbient() {}, mediaControls: { metadata() {} }
  })('tok', track);
  assert.equal(searchRow.classList.contains('playing'), false);
  assert.equal(favRow.classList.contains('playing'), true);

  helper('clearLocalPlayback', {
    $, document, tracks: new Map([['tok', track]]), activeQueue: ['tok'], shuffleOrder: ['tok'], currentToken: 'tok', pendingResume: null,
    cancelPlaybackRequest() {}, mediaControls: { clear() {} }, audio: { pause() {}, removeAttribute() {}, load() {} },
    updateFavoriteCurrent() {}, updateDownloadCurrent() {}, applyStageAmbient() {}, syncPlayIcon() {}, showNoLyrics() {}, renderQueue() {}
  })();
  assert.equal(favRow.classList.contains('playing'), false);
});

test('visualizer stops animating when stage is closed or paused and uses resolved canvas color', () => {
  const fillStyles = [];
  let rafId = 0, cancelled = 0;
  const panel = element();
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({
      clearRect() {}, beginPath() {}, moveTo() {}, arcTo() {}, closePath() {},
      set fillStyle(val) { fillStyles.push(val); },
      fill() {}
    })
  };
  const ctx = vm.createContext({
    $: id => id === '#lyricsPanel' ? panel : id === '#viz' ? canvas : null,
    audio: { paused: true }, analyser: null, vizData: null, vizRAF: null, vizColor: '#b82742',
    window: { devicePixelRatio: 1, matchMedia: () => ({ matches: false }) },
    getComputedStyle: () => ({ color: 'rgb(232, 79, 107)' }),
    requestAnimationFrame: () => ++rafId,
    cancelAnimationFrame: () => { cancelled++; }
  });
  for (const name of ['roundRect', 'refreshVizColor', 'stopViz', 'drawVizFrame', 'syncViz']) {
    vm.runInContext(source.match(new RegExp(`function ${name}\\([^]*?\\n\\}`))[0], ctx);
  }
  ctx.syncViz();
  assert.equal(rafId, 0);
  panel.classList.add('open');
  ctx.audio.paused = false;
  ctx.syncViz();
  assert.equal(rafId, 1);
  assert.equal(fillStyles.at(-1), 'rgb(232, 79, 107)');
  ctx.audio.paused = true;
  ctx.syncViz();
  assert.equal(cancelled, 1);
  assert.equal(ctx.vizRAF, null);
});

test('mobile overlays sit above mini-player, lyrics scroll is positioned, and dark accent-solid meets contrast', () => {
  const css = fs.readFileSync('static/style.css', 'utf8');
  assert.match(css, /\.lyrics-scroll\s*\{[^}]*position:\s*relative;/);
  assert.match(css, /--accent-solid-dark:\s*#c92a46;/);
  assert.match(css, /\.lyrics-panel\s*\{\s*z-index:\s*14;\s*\}/);
  assert.match(css, /\.inspector-drawer,\s*\.cache-panel\s*\{\s*z-index:\s*15;\s*\}/);
});

test('saveSession preserves current track window and resume position for playlists over 200 tracks', () => {
  let written = null;
  const tracks = new Map();
  const activeQueue = [];
  for (let i = 0; i < 320; i++) {
    const token = `tok-${i}`;
    tracks.set(token, { song_name: `Song ${i}`, identity: String(i) });
    activeQueue.push(token);
  }
  const statusEl = element();
  helper('saveSession', {
    sessionReady: true, activeQueue, tracks, currentToken: 'tok-260', shuffleOrder: [],
    shuffleEnabled: false, repeatMode: 'off', searchHistory: [], preferredSources: ['MiguMusicClient'],
    rememberPosition: { checked: true }, pendingResume: null, audio: { currentTime: 42 },
    SessionState: { write: payload => { written = payload; return true; } },
    $: () => statusEl
  })();
  assert.equal(written.items.length, 200);
  assert.ok(written.current >= 0 && written.current < 200);
  assert.equal(written.items[written.current].identity, '260');
  assert.equal(written.position, 42);
  assert.match(statusEl.textContent, /当前曲目附近 200 首/);
});

test('updateDownloadCurrent detects already-downloaded tracks via local library identity', () => {
  const dlBtn = element(), stageBtn = element(), readyIcon = element(), doneIcon = element();
  dlBtn.querySelector = sel => sel === '.ic-dl-ready' ? readyIcon : doneIcon;
  const tracks = new Map([
    ['fav-1', { song_name: '夜航', identity: 'id-abc', source_id: 'A', pendingResolution: true }],
    ['local-1', { song_name: '夜航', identity: 'id-abc', source_id: 'A', local: true, relative: 'song.mp3',
      restore_key: 'key', file_size_bytes: 100, stream_url: '/local' }]
  ]);
  helper('updateDownloadCurrent', {
    $: id => id === '#downloadCurrent' ? dlBtn : id === '#stageDownloadBtn' ? stageBtn : null,
    tracks, currentToken: 'fav-1', downloadedSearchTokens: new Set(), playingFile: tracks.get('local-1'),
    findLocal: SessionState.localLookup([tracks.get('local-1')])
  })();
  assert.equal(dlBtn.classList.contains('is-downloaded'), true);
  assert.match(stageBtn.textContent, /已在本地音乐/);
});

test('shortcuts stay in library/favorites on Cmd+K or / and ignore search keys while a panel is open', () => {
  const switched = [];
  let focused = 0, played = 0;
  const searchInput = { focus() { focused++; }, select() {} };
  const target = { closest: () => null };
  const run = (view, panelOpen, event) => helper('handleShortcuts', {
    document: { body: { dataset: { view } }, querySelector: () => panelOpen ? {} : null, querySelectorAll: () => [] },
    visibleSearchTokens: ['tok-1'], focusedResultToken: 'tok-1', searchRows: new Map(),
    setView: v => switched.push(v), $: () => searchInput, play: () => played++, closeTrackMenu() {}, setPanel() {}
  })({ target, preventDefault() {}, ...event });
  run('favorites', false, { key: 'k', metaKey: true });
  run('library', false, { key: '/' });
  assert.deepEqual(switched, []);
  assert.equal(focused, 2);
  run('settings', false, { key: '/' });
  assert.deepEqual(switched, ['search']);
  run('search', true, { key: 'Enter' });
  assert.equal(played, 0);
});

test('openTrackMenu disables playlist action for tracks without identity and hides download for local tracks', () => {
  const favBtn = element(), plBtn = element(), dlBtn = element(), resBtn = element(), playBtn = element();
  const menu = {
    ...element(), hidden: true, offsetWidth: 180, offsetHeight: 200,
    querySelector: sel => sel.includes('favorite') ? favBtn : sel.includes('playlist') ? plBtn
      : sel.includes('download') ? dlBtn : sel.includes('research') ? resBtn : playBtn,
    querySelectorAll: () => [playBtn, dlBtn, favBtn, plBtn]
  };
  const tracks = new Map([['loc', { song_name: 'Local', singers: 'Artist', local: true }]]);
  const nodes = { '#trackMenu': menu, '#trackMenuTitle': element(), '#trackMenuSources': { replaceChildren() {}, hidden: false } };
  helper('openTrackMenu', {
    tracks, $: id => nodes[id], innerWidth: 1000, innerHeight: 800,
    FavoritesState: { read: () => ({ items: [], error: '' }), key: () => '' },
    PlaylistState: { read: () => ({ lists: [], error: '' }) },
    menuToken: null, menuOpener: null
  })('loc', { clientX: 10, clientY: 10 }, element());
  assert.equal(favBtn.disabled, true);
  assert.equal(plBtn.disabled, true);
  assert.equal(dlBtn.hidden, true);
});

test('download cancel dialog requires explicit cancel action and resets prior consent', async () => {
  const dialog = {
    open: false, returnValue: 'cancel', listener: null,
    addEventListener(name, fn) { if (name === 'close') this.listener = fn; },
    showModal() { this.open = true; }
  };
  const ask = helper('confirmDownloadCancel', { $: () => dialog });
  const keep = ask();
  assert.equal(dialog.returnValue, '');
  dialog.returnValue = 'keep'; dialog.open = false; dialog.listener();
  assert.equal(await keep, false);
  const cancel = ask();
  dialog.returnValue = 'cancel'; dialog.open = false; dialog.listener();
  assert.equal(await cancel, true);
});

test('variant tree connectors align across breakpoints and legacy hidden search inputs stay aria-hidden', () => {
  const css = fs.readFileSync('static/style.css', 'utf8');
  const html = fs.readFileSync('static/index.html', 'utf8');
  assert.match(css, /\.variant-row::after\s*\{[^}]*left:\s*100px;/);
  assert.match(css, /\.variant-row::after\s*\{\s*left:\s*94px;\s*\}/);
  assert.match(css, /\.variant-row::after\s*\{\s*left:\s*36px;\s*\}/);
  assert.match(html, /id="librarySearch"[^>]*hidden[^>]*aria-hidden="true"/);
  assert.match(html, /id="favoritesSearch"[^>]*hidden[^>]*aria-hidden="true"/);
});
