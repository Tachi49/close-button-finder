// Service-worker state tests with mocked Chrome APIs.
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = resolve(__dirname, '..');

function event() {
  const listeners = [];
  return {
    addListener(listener) { listeners.push(listener); },
    emit(...args) { return listeners.map(listener => listener(...args)); }
  };
}

function createHarness(initialLocal = {}, initialSession = {}) {
  const local = { ...initialLocal };
  const session = { ...initialSession };
  const sent = [];
  const badges = new Map();
  const menus = new Map();
  const tabs = new Map([
    [1, { id: 1, url: 'https://example.com/page' }],
    [2, { id: 2, url: 'https://other.example/page' }]
  ]);
  const documentTokens = new Map([[1, 'doc-1'], [2, 'doc-2']]);
  let optionsOpened = 0;

  const accessLevels = [];
  const makeStorage = store => ({
    async setAccessLevel(value) { accessLevels.push(value.accessLevel); },
    async clear() { for (const key of Object.keys(store)) delete store[key]; },
    async get(keys) {
      if (keys == null) return { ...store };
      if (typeof keys === 'string') return { [keys]: store[keys] };
      const result = {};
      for (const key of keys) if (Object.prototype.hasOwnProperty.call(store, key)) result[key] = store[key];
      return result;
    },
    async set(values) { Object.assign(store, values); },
    async remove(keys) { for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key]; }
  });

  const chrome = {
    storage: { local: makeStorage(local), session: makeStorage(session) },
    action: {
      onClicked: event(),
      async setBadgeText({ tabId, text }) { badges.set(tabId, { ...(badges.get(tabId) || {}), text }); },
      async setBadgeBackgroundColor() {},
      async setTitle({ tabId, title }) { badges.set(tabId, { ...(badges.get(tabId) || {}), title }); }
    },
    tabs: {
      onRemoved: event(),
      onUpdated: event(),
      onActivated: event(),
      async get(tabId) { if (!tabs.has(tabId)) throw new Error('missing tab'); return { ...tabs.get(tabId) }; },
      async query(options = {}) { return [...tabs.values()].filter(tab => !options.active || tab.id === 1).map(tab => ({ ...tab })); },
      async sendMessage(tabId, message, options) {
        if (!tabs.has(tabId)) throw new Error('missing receiver');
        sent.push({ tabId, message: structuredClone(message), options: options ? { ...options } : null });
        if (message.type === 'GET_DOCUMENT_INFO') return { documentToken: documentTokens.get(tabId), hostname: tabs.get(tabId).url.startsWith('https:') ? new URL(tabs.get(tabId).url).hostname : null };
        return { ok: true };
      }
    },
    contextMenus: {
      onClicked: event(), ACTION_MENU_TOP_LEVEL_LIMIT: 6,
      removeAll(callback) { menus.clear(); callback(); },
      create(item) { menus.set(item.id, { ...item }); },
      async update(id, patch) { menus.set(id, { ...menus.get(id), ...patch }); }
    },
    windows: { onFocusChanged: event() },
    runtime: {
      id: 'test-extension', getURL: file => `chrome-extension://test-extension/${file}`,
      onMessage: event(), onInstalled: event(), onStartup: event(),
      async openOptionsPage() { optionsOpened += 1; }
    }
  };

  const emitMessage = chrome.runtime.onMessage.emit;
  chrome.runtime.onMessage.emit = (message, sender, reply) => emitMessage(message, { id: chrome.runtime.id, ...sender }, reply);
  const context = vm.createContext({ chrome, console, URL, structuredClone, setTimeout, clearTimeout });
  context.globalThis = context;
  context.importScripts = filename => vm.runInContext(readFileSync(resolve(root, filename), 'utf8'), context);
  vm.runInContext(readFileSync(resolve(root, 'background.js'), 'utf8'), context);

  return {
    context, chrome, local, session, sent, badges, tabs, documentTokens, menus, accessLevels,
    get optionsOpened() { return optionsOpened; }
  };
}

async function settle() {
  await new Promise(resolvePromise => setTimeout(resolvePromise, 0));
  await new Promise(resolvePromise => setTimeout(resolvePromise, 0));
}

(async () => {
  let count = 0;
  const test = async (name, fn) => {
    await fn();
    count += 1;
    console.log(`PASS ${name}`);
  };

  await test('legacy settings migrate once without enabling a disabled user', async () => {
    const harness = createHarness({ enabled: false, level: 2 });
    await harness.context.ensureSettings();
    assert.equal(harness.local.enabled, false);
    assert.equal(harness.local.manualLevel, 2);
    assert.equal(harness.local.settingsVersion, 5);
    assert.equal(harness.local.commentsEnabled, true);
    assert.equal(harness.local.barrageAmount, 96);
    assert.equal(harness.local.barrageMode, 'burst');
    assert.equal('level' in harness.local, false);
  });

  await test('two rapid toggles are serialized and return the tab to normal', async () => {
    const harness = createHarness();
    await harness.context.ensureSettings();
    await Promise.all([
      harness.context.toggleHighlight(harness.tabs.get(1)),
      harness.context.toggleHighlight(harness.tabs.get(1))
    ]);
    const state = harness.session['tabState:1'];
    assert.equal(state.highlight, false);
    assert.equal(harness.session['tabState:2'], undefined);
    assert.equal(harness.badges.get(1).text, '通常');
  });

  await test('highlight state survives service-worker recreation through session storage', async () => {
    const first = createHarness();
    await first.context.ensureSettings();
    await first.context.toggleHighlight(first.tabs.get(1));
    assert.equal(first.session['tabState:1'].highlight, true);
    const second = createHarness(first.local, first.session);
    await second.context.ensureSettings();
    await second.context.refreshAllTabs();
    const config = second.sent.filter(item => item.tabId === 1 && item.message.type === 'APPLY_STATE').at(-1).message.config;
    assert.equal(config.mode, 'highlight');
    assert.equal(second.badges.get(1).text, '強調');
  });

  await test('site exclusion uses exact top hostname, clears highlight, and reaches all frames', async () => {
    const harness = createHarness();
    await harness.context.ensureSettings();
    await harness.context.toggleHighlight(harness.tabs.get(1));
    await harness.context.setHostExcluded('example.com', true);
    assert.deepEqual([...harness.local.excludedHosts], ['example.com']);
    assert.equal(harness.session['tabState:1'].highlight, false);
    const exampleConfig = harness.sent.filter(item => item.tabId === 1 && item.message.type === 'APPLY_STATE').at(-1).message.config;
    const otherConfig = harness.sent.filter(item => item.tabId === 2 && item.message.type === 'APPLY_STATE').at(-1).message.config;
    assert.equal(exampleConfig.mode, 'excluded');
    assert.equal(otherConfig.mode, 'normal');
    assert.equal(harness.badges.get(1).text, '除外');
    assert.equal(harness.sent.at(-2).options, null); // no frameId: broadcast to every injected frame
    let childResponse;
    harness.chrome.runtime.onMessage.emit(
      { type: 'FRAME_READY', documentToken: 'child-document' },
      { tab: harness.tabs.get(1), frameId: 7 },
      value => { childResponse = value; }
    );
    await settle();
    assert.equal(childResponse.mode, 'excluded');
  });

  await test('manual highlight is still allowed on an excluded site', async () => {
    const harness = createHarness({ excludedHosts: ['example.com'], settingsVersion: 2, enabled: true, manualLevel: 3 });
    await harness.context.ensureSettings();
    await harness.context.toggleHighlight(harness.tabs.get(1));
    const config = harness.sent.filter(item => item.tabId === 1 && item.message.type === 'APPLY_STATE').at(-1).message.config;
    assert.equal(config.excluded, true);
    assert.equal(config.mode, 'highlight');
  });

  await test('global OFF clears highlights and action click opens settings without enabling', async () => {
    const harness = createHarness();
    await harness.context.ensureSettings();
    await harness.context.toggleHighlight(harness.tabs.get(1));
    await harness.context.setGlobalEnabled(false);
    assert.equal(harness.session['tabState:1'].highlight, false);
    assert.equal(harness.badges.get(1).text, 'OFF');
    await harness.context.toggleHighlight(harness.tabs.get(1));
    assert.equal(harness.local.enabled, false);
    assert.equal(harness.optionsOpened, 1);
  });

  await test('new top document token resets a prior highlight', async () => {
    const harness = createHarness();
    await harness.context.ensureSettings();
    await harness.context.toggleHighlight(harness.tabs.get(1));
    harness.documentTokens.set(1, 'doc-new');
    const listener = harness.chrome.runtime.onMessage.emit({ type: 'FRAME_READY', documentToken: 'doc-new' }, { tab: harness.tabs.get(1), frameId: 0 }, () => {})[0];
    assert.equal(listener, true);
    await settle();
    assert.equal(harness.session['tabState:1'].documentToken, 'doc-new');
    assert.equal(harness.session['tabState:1'].highlight, false);
  });

  await test('chaos settings persist and are included in tab config', async () => {
    const harness = createHarness();
    await harness.context.ensureSettings();
    await harness.context.setChaosSetting({ commentsEnabled: false, barrageDensity: 'festival', barrageMode: 'continuous' });
    assert.equal(harness.local.commentsEnabled, false);
    assert.equal(harness.local.barrageAmount, 180);
    assert.equal(harness.local.barrageMode, 'continuous');
    const config = harness.sent.filter(item => item.tabId === 1 && item.message.type === 'APPLY_STATE').at(-1).message.config;
    assert.equal(config.commentsEnabled, false);
    assert.equal(config.barrageAmount, 180);
    assert.equal(config.barrageMode, 'continuous');
  });

  await test('validated child-frame chaos events relay to the top frame with current revision', async () => {
    const harness = createHarness();
    await harness.context.ensureSettings();
    await harness.context.toggleHighlight(harness.tabs.get(1));
    let response;
    harness.chrome.runtime.onMessage.emit(
      { type: 'CHAOS_FRAME_EVENT', documentToken: 'child-doc', topDocumentToken: 'doc-1', revision: harness.session['tabState:1'].revision, event: { kind: 'found', tiny: true, edge: false, count: 99 } },
      { tab: harness.tabs.get(1), frameId: 7 },
      value => { response = value; }
    );
    await settle();
    assert.equal(response.ok, true);
    const relay = harness.sent.filter(item => item.message.type === 'CHAOS_EVENT').at(-1);
    assert.equal(relay.options.frameId, 0);
    assert.equal(relay.message.event.kind, 'iframe-found');
    assert.equal(relay.message.event.tiny, true);
    assert.equal(relay.message.event.count, 5);
    assert.equal(relay.message.revision, harness.session['tabState:1'].revision);
  });

  const message = (h, payload, frameId = 0) => new Promise(resolve => {
    h.chrome.runtime.onMessage.emit(payload, { tab: h.tabs.get(1), frameId }, resolve);
  });

  await test('Chrome action menu fits six-item limit and updates without Firefox-only APIs', async () => {
    const h = createHarness();
    h.chrome.runtime.onInstalled.emit();
    await settle();
    assert.ok(h.menus.size <= 6);
    assert.ok(h.menus.has('kokoda-open-settings'));
    assert.equal(h.menus.get('kokoda-toggle-global').checked, true);
    await h.context.setHostExcluded('example.com', true);
    assert.equal(h.menus.get('kokoda-toggle-site').checked, true);
    h.tabs.get(1).url = 'file:///test.html';
    h.chrome.tabs.onActivated.emit({ tabId: 1 });
    await settle();
    assert.equal(h.menus.get('kokoda-toggle-site').enabled, false);
  });

  await test('menu click uses actual global state even when checkbox display was stale', async () => {
    const h = createHarness();
    await h.context.ensureSettings();
    h.chrome.contextMenus.onClicked.emit({ menuItemId: 'kokoda-toggle-global', checked: true }, h.tabs.get(1));
    await settle();
    assert.equal(h.local.enabled, false);
  });

  await test('repeated top handshake and late iframe preserve highlight and session quiet', async () => {
    const h = createHarness();
    await h.context.toggleHighlight(h.tabs.get(1));
    await message(h, { type: 'REQUEST_SET_QUIET', documentToken: 'doc-1', quiet: true });
    await message(h, { type: 'FRAME_READY', documentToken: 'doc-1' });
    const child = await message(h, { type: 'FRAME_READY', documentToken: 'child-2' }, 2);
    assert.equal(child.mode, 'highlight');
    assert.equal(child.quiet, true);
    const restarted = createHarness(h.local, h.session);
    await restarted.context.refreshAllTabs();
    assert.equal(restarted.session['tabState:1'].quiet, true);
  });

  await test('late previous-document handshake and command cannot change current state', async () => {
    const h = createHarness();
    await h.context.toggleHighlight(h.tabs.get(1));
    const before = JSON.stringify(h.session['tabState:1']);
    assert.equal(await message(h, { type: 'FRAME_READY', documentToken: 'stale' }), null);
    await message(h, { type: 'REQUEST_END_HIGHLIGHT', documentToken: 'stale' });
    assert.equal(JSON.stringify(h.session['tabState:1']), before);
  });

  await test('navigation during pending icon request does not enable next document', async () => {
    const h = createHarness();
    await h.context.ensureSettings();
    let release;
    const original = h.chrome.tabs.sendMessage;
    h.chrome.tabs.sendMessage = async (...args) => {
      if (args[1].type === 'GET_DOCUMENT_INFO') return new Promise(resolve => { release = resolve; });
      return original(...args);
    };
    const click = h.context.toggleHighlight(h.tabs.get(1));
    await settle();
    h.chrome.tabs.onUpdated.emit(1, { status: 'loading' });
    release({ documentToken: 'doc-1' });
    await click;
    await settle();
    assert.equal(h.session['tabState:1'].highlight, false);
    assert.equal(h.session['tabState:1'].documentToken, null);
  });

  await test('iframe event from old revision is discarded', async () => {
    const h = createHarness();
    await h.context.toggleHighlight(h.tabs.get(1));
    const result = await message(h, { type: 'CHAOS_FRAME_EVENT', documentToken: 'child', topDocumentToken: 'doc-1', revision: 0, event: { kind: 'success' } }, 2);
    assert.equal(result.ok, false);
    assert.equal(h.sent.filter(item => item.message.type === 'CHAOS_EVENT').length, 0);
  });

  await test('unreachable tabs retain unavailable badge after settings broadcasts', async () => {
    const h = createHarness();
    h.chrome.tabs.sendMessage = async () => { throw new Error('no receiver'); };
    await h.context.refreshAllTabs();
    assert.equal(h.badges.get(1).text, '不可');
  });

  await test('storage is trusted-only and content scripts cannot read exclusions or modify global settings', async () => {
    const h = createHarness({ excludedHosts: ['private.example'] });
    await h.context.ensureSettings();
    assert.deepEqual(h.accessLevels, ['TRUSTED_CONTEXTS', 'TRUSTED_CONTEXTS']);
    for (const type of ['GET_SETTINGS', 'SET_GLOBAL_ENABLED', 'SET_CHAOS_COMMENTS', 'SET_BARRAGE_AMOUNT', 'RESET_SETTINGS', 'REMOVE_EXCLUDED_HOST']) {
      const response = await message(h, { type, enabled: false, hostname: 'private.example' });
      assert.equal(response.reason, 'unauthorized');
      assert.equal(response.settings, undefined);
    }
    assert.equal(h.local.enabled, true);
    assert.deepEqual([...h.local.excludedHosts], ['private.example']);
    const response = await new Promise(resolve => h.chrome.runtime.onMessage.emit({ type: 'FRAME_READY', documentToken: 'doc-1' }, { id: 'foreign-extension', tab: h.tabs.get(1), frameId: 0 }, resolve));
    assert.equal(response.reason, 'unauthorized');
  });

  await test('settings reset removes exclusions and obsolete keys, disables extension and clears highlight', async () => {
    const h = createHarness({ excludedHosts: ['private.example'], obsoleteCache: 'must not persist' });
    await h.context.ensureSettings();
    assert.equal(h.local.obsoleteCache, undefined);
    await h.context.toggleHighlight(h.tabs.get(1));
    const sendOptions = payload => new Promise(resolve => h.chrome.runtime.onMessage.emit(payload,
      { id: h.chrome.runtime.id, url: h.chrome.runtime.getURL('options.html'), frameId: 0 }, resolve));
    assert.equal((await sendOptions({ type: 'SET_GLOBAL_ENABLED', enabled: 'false' })).reason, 'invalid-enabled');
    const result = await sendOptions({ type: 'RESET_SETTINGS' });
    assert.equal(result.ok, true);
    assert.equal(h.local.enabled, false);
    assert.deepEqual([...h.local.excludedHosts], []);
    assert.equal(h.session['tabState:1'].highlight, false);
    assert.ok(h.sent.filter(item => item.message.type === 'APPLY_STATE').slice(-2).every(item => item.message.config.mode === 'off'));
  });

  await test('numeric amount rejects invalid messages and broadcasts custom values in order', async () => {
    const h = createHarness({ enabled: false, barrageDensity: 'low', settingsVersion: 3 });
    await h.context.ensureSettings();
    assert.equal(h.local.barrageAmount, 24);
    assert.equal(h.local.barrageDensity, undefined);
    const send = value => new Promise(resolve => h.chrome.runtime.onMessage.emit({ type: 'SET_BARRAGE_AMOUNT', value },
      { id: h.chrome.runtime.id, url: h.chrome.runtime.getURL('options.html'), frameId: 0 }, resolve));
    for (const invalid of [-1, 181, 12.3, '24', null, true]) assert.equal((await send(invalid)).reason, 'invalid-barrage-amount');
    await Promise.all([send(17), send(0), send(73)]);
    assert.equal(h.local.barrageAmount, 73);
    assert.equal(h.local.enabled, false);
    assert.equal(h.sent.filter(item => item.message.type === 'APPLY_STATE').at(-1).message.config.barrageAmount, 73);
    const restarted = createHarness(h.local, h.session);
    assert.equal((await restarted.context.ensureSettings()).barrageAmount, 73);
  });

  await test('detection rates validate, broadcast, persist and retain disabled state', async () => {
    const h = createHarness({ enabled: false, settingsVersion: 4 });
    const send = payload => new Promise(resolve => h.chrome.runtime.onMessage.emit(payload,
      { id: h.chrome.runtime.id, url: h.chrome.runtime.getURL('options.html'), frameId: 0 }, resolve));
    for (const type of ['SET_DETECTION_RATE', 'SET_POINTER_DETECTION_RATE']) {
      assert.equal((await message(h, { type, value: 2 })).reason, 'unauthorized');
      for (const value of [-1, 3, '2', null, true]) assert.equal((await send({ type, value })).ok, false);
    }
    await Promise.all([send({ type: 'SET_DETECTION_RATE', value: 5 }), send({ type: 'SET_DETECTION_RATE', value: 1 }), send({ type: 'SET_POINTER_DETECTION_RATE', value: 0 })]);
    assert.equal(h.local.detectionRate, 1);
    assert.equal(h.local.pointerDetectionRate, 0);
    assert.equal(h.local.enabled, false);
    const config = h.sent.filter(item => item.message.type === 'APPLY_STATE').at(-1).message.config;
    assert.equal(config.detectionRate, 1);
    assert.equal(config.pointerDetectionRate, 0);
    const restarted = createHarness(h.local, h.session);
    assert.equal((await restarted.context.ensureSettings()).pointerDetectionRate, 0);
  });

  console.log(`\n${count} background tests passed.`);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
