/* global KokodaShared */
'use strict';
importScripts('shared.js');

const MENU = Object.freeze({
  CREATE: 'kokoda-create-close',
  UNDO: 'kokoda-undo-hide',
  SITE: 'kokoda-toggle-site',
  GLOBAL: 'kokoda-toggle-global',
  SETTINGS: 'kokoda-open-settings'
});
const tabQueues = new Map();
const tabEpochs = new Map();
let settingsPromise;
let settingsOperations = Promise.resolve();
// Settings and exclusion lists are only accessible to extension-owned contexts.
const storageAccess = Promise.all([
  chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' }),
  chrome.storage.session.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
]);
const SETTINGS_MESSAGES = new Set(['GET_SETTINGS', 'SET_GLOBAL_ENABLED', 'SET_MANUAL_LEVEL',
  'SET_CHAOS_COMMENTS', 'SET_BARRAGE_DENSITY', 'SET_BARRAGE_AMOUNT', 'SET_BARRAGE_MODE',
  'SET_DETECTION_RATE', 'SET_POINTER_DETECTION_RATE', 'REMOVE_EXCLUDED_HOST', 'RESET_SETTINGS']);
function validDocumentToken(value) { return typeof value === 'string' && value.length > 0 && value.length <= 128; }
function isOptionsSender(sender) {
  return sender.id === chrome.runtime.id && sender.url === chrome.runtime.getURL('options.html') && sender.frameId === 0;
}
function backgroundTask(task) {
  // Never log page data or raw error messages from a browser API.
  void task.catch(() => console.warn('Kokoda: background operation failed; reload the extension if it persists.'));
}

function enqueueTab(tabId, task) {
  const previous = tabQueues.get(tabId) || Promise.resolve();
  const next = previous.catch(() => {}).then(task);
  const tracked = next.finally(() => {
    if (tabQueues.get(tabId) === tracked) tabQueues.delete(tabId);
  });
  tabQueues.set(tabId, tracked);
  return tracked;
}

async function ensureSettings() {
  if (!settingsPromise) {
    settingsPromise = (async () => {
      await storageAccess;
      const raw = await chrome.storage.local.get(null);
      const normalized = KokodaShared.normalizeSettings(raw);
      const needsWrite = raw.settingsVersion !== KokodaShared.SETTINGS_VERSION ||
        raw.enabled !== normalized.enabled || raw.manualLevel !== normalized.manualLevel ||
        raw.commentsEnabled !== normalized.commentsEnabled || raw.barrageAmount !== normalized.barrageAmount ||
        raw.barrageMode !== normalized.barrageMode ||
        raw.detectionRate !== normalized.detectionRate || raw.pointerDetectionRate !== normalized.pointerDetectionRate ||
        JSON.stringify(raw.excludedHosts || []) !== JSON.stringify(normalized.excludedHosts);
      if (needsWrite) await chrome.storage.local.set(normalized);
      const obsolete = Object.keys(raw).filter(key => !Object.prototype.hasOwnProperty.call(normalized, key));
      if (obsolete.length) await chrome.storage.local.remove(obsolete);
      return normalized;
    })().catch(error => {
      settingsPromise = null;
      throw error;
    });
  }
  return settingsPromise;
}

function enqueueSettings(task) {
  const next = settingsOperations.catch(() => {}).then(task);
  settingsOperations = next.catch(() => {});
  return next;
}

function stateKey(tabId) {
  return `tabState:${tabId}`;
}

async function readTabState(tabId) {
  const key = stateKey(tabId);
  const result = await chrome.storage.session.get(key);
  const value = result[key];
  return value && typeof value === 'object'
    ? { documentToken: value.documentToken || null, highlight: value.highlight === true, quiet: value.quiet === true, revision: Number(value.revision) || 0 }
    : { documentToken: null, highlight: false, quiet: false, revision: 0 };
}

async function writeTabState(tabId, state) {
  await chrome.storage.session.set({ [stateKey(tabId)]: state });
  return state;
}

async function getTab(tabId) {
  try { return await chrome.tabs.get(tabId); } catch { return null; }
}

function buildConfig(settings, state, host) {
  const hostname = KokodaShared.normalizeHostname(host);
  const excluded = !!hostname && settings.excludedHosts.includes(hostname);
  const mode = KokodaShared.modeFor(settings, hostname, state.highlight);
  return {
    revision: state.revision,
    globalEnabled: settings.enabled,
    mode,
    quiet: state.highlight && state.quiet === true,
    excluded,
    manualLevel: settings.manualLevel,
    commentsEnabled: settings.commentsEnabled,
    barrageAmount: settings.barrageAmount,
    barrageMode: settings.barrageMode,
    detectionRate: settings.detectionRate,
    pointerDetectionRate: settings.pointerDetectionRate,
    topDocumentToken: state.documentToken
  };
}

const BADGES = Object.freeze({
  normal: { text: '通常', color: '#317047', title: '通常：閉じる場所を控えめに案内中' },
  highlight: { text: '強調', color: '#d90036', title: '強調中：もう一度押すと通常へ戻ります' },
  excluded: { text: '除外', color: '#6b7280', title: 'このサイトは自動表示停止中（クリックで手動強調）' },
  off: { text: 'OFF', color: '#343434', title: '拡張全体OFF：設定画面から再開できます' },
  unavailable: { text: '不可', color: '#6b7280', title: 'このページでは拡張機能を利用できません' }
});

async function setBadge(tabId, mode) {
  const badge = BADGES[mode] || BADGES.unavailable;
  await Promise.allSettled([
    chrome.action.setBadgeText({ tabId, text: badge.text }),
    chrome.action.setBadgeBackgroundColor({ tabId, color: badge.color }),
    chrome.action.setTitle({ tabId, title: `閉じるボタン全力案内：${badge.title}` })
  ]);
}

async function sendConfig(tabId, config) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'APPLY_STATE', config });
    return true;
  } catch {
    return false;
  }
}

async function pushTabConfig(tabId, options = {}) {
  const epoch = tabEpochs.get(tabId) || 0;
  return enqueueTab(tabId, async () => {
    const [settings, tab, info] = await Promise.all([ensureSettings(), getTab(tabId), getTopDocumentInfo(tabId)]);
    if (!tab) return null;
    if (epoch !== (tabEpochs.get(tabId) || 0)) return null;
    if (options.documentToken !== undefined && options.documentToken !== null &&
        info?.documentToken !== options.documentToken) return null;
    let state = await readTabState(tabId);
    const currentToken = options.documentToken ?? info?.documentToken;
    if (currentToken !== undefined && currentToken !== state.documentToken) {
      state = { ...state, documentToken: currentToken || null, highlight: false, quiet: false };
    }
    if (options.highlight !== undefined) state.highlight = options.highlight === true;
    if (!settings.enabled) state.highlight = false;
    if (!state.highlight) state.quiet = false;
    if (options.quiet !== undefined && state.highlight) state.quiet = options.quiet === true;
    state.revision += 1;
    if (epoch !== (tabEpochs.get(tabId) || 0)) return null;
    await writeTabState(tabId, state);
    if (epoch !== (tabEpochs.get(tabId) || 0)) return null;
    const config = buildConfig(settings, state, info?.hostname);
    const available = await sendConfig(tabId, config);
    await setBadge(tabId, available || !settings.enabled ? config.mode : 'unavailable');
    return config;
  });
}

async function getTopDocumentInfo(tabId) {
  try {
    return await chrome.tabs.sendMessage(tabId, { type: 'GET_DOCUMENT_INFO' }, { frameId: 0 });
  } catch {
    return null;
  }
}

async function toggleHighlight(tab) {
  if (!tab?.id) return null;
  const epoch = tabEpochs.get(tab.id) || 0;
  await settingsOperations;
  const settings = await ensureSettings();
  if (!settings.enabled) {
    await setBadge(tab.id, 'off');
    await chrome.runtime.openOptionsPage();
    return null;
  }
  return enqueueTab(tab.id, async () => {
    const info = await getTopDocumentInfo(tab.id);
    if (epoch !== (tabEpochs.get(tab.id) || 0)) return null;
    if (!info?.documentToken) {
      await setBadge(tab.id, 'unavailable');
      return null;
    }
    const latestSettings = await ensureSettings();
    const current = await readTabState(tab.id);
    const sameDocument = current.documentToken === info.documentToken;
    const state = {
      documentToken: info.documentToken,
      highlight: !(sameDocument && current.highlight),
      quiet: false,
      revision: current.revision + 1
    };
    if (!latestSettings.enabled) state.highlight = false;
    if (epoch !== (tabEpochs.get(tab.id) || 0)) return null;
    await writeTabState(tab.id, state);
    const latestTab = await getTab(tab.id);
    if (!latestTab || epoch !== (tabEpochs.get(tab.id) || 0)) return null;
    const latestConfig = buildConfig(latestSettings, state, info.hostname);
    await Promise.all([sendConfig(tab.id, latestConfig), setBadge(tab.id, latestConfig.mode)]);
    return latestConfig;
  });
}

async function startPicker(tab) {
  if (!tab?.id) return;
  await settingsOperations;
  const settings = await ensureSettings();
  if (!settings.enabled) {
    await chrome.runtime.openOptionsPage();
    return;
  }
  const info = await getTopDocumentInfo(tab.id);
  if (!info?.documentToken) {
    await setBadge(tab.id, 'unavailable');
    return;
  }
  const next = await pushTabConfig(tab.id, { documentToken: info.documentToken, highlight: true });
  if (next?.mode !== 'highlight') return;
  try { await chrome.tabs.sendMessage(tab.id, { type: 'START_PICKER', documentToken: info.documentToken }, { frameId: 0 }); } catch { /* unavailable page */ }
}

async function refreshAllTabs({ clearAll = false, clearHosts = new Set() } = {}) {
  const tabs = await chrome.tabs.query({});
  await Promise.allSettled(tabs.filter(tab => Number.isInteger(tab.id)).map(async tab => {
    const hostname = KokodaShared.normalizeHostname((await getTopDocumentInfo(tab.id))?.hostname);
    const clear = clearAll || (!!hostname && clearHosts.has(hostname));
    await pushTabConfig(tab.id, clear ? { highlight: false } : {});
  }));
  await syncMenus();
}

async function updateSettings(patch) {
  const current = await ensureSettings();
  const next = KokodaShared.normalizeSettings({ ...current, ...patch, settingsVersion: KokodaShared.SETTINGS_VERSION });
  await chrome.storage.local.set(next);
  settingsPromise = Promise.resolve(next);
  return next;
}

async function setHostExcluded(hostname, excluded) {
  return enqueueSettings(async () => {
    const host = KokodaShared.normalizeHostname(hostname);
    if (!host) return { ok: false, reason: 'unsupported-url' };
    const settings = await ensureSettings();
    const hosts = new Set(settings.excludedHosts);
    if (excluded === undefined) excluded = !hosts.has(host);
    if (excluded) hosts.add(host); else hosts.delete(host);
    const next = await updateSettings({ excludedHosts: [...hosts] });
    await refreshAllTabs({ clearHosts: excluded ? new Set([host]) : new Set() });
    return { ok: true, settings: next };
  });
}

async function setGlobalEnabled(enabled) {
  return enqueueSettings(async () => {
    if (enabled === undefined) enabled = !(await ensureSettings()).enabled;
    const next = await updateSettings({ enabled: enabled === true });
    await refreshAllTabs({ clearAll: !next.enabled });
    return next;
  });
}

async function setManualLevel(level) {
  return enqueueSettings(async () => {
    const next = await updateSettings({ manualLevel: level });
    await refreshAllTabs();
    return next;
  });
}

async function setChaosSetting(patch) {
  return enqueueSettings(async () => {
    // Accept legacy preset commands, but persist only the numeric source of truth.
    if (Object.hasOwn(KokodaShared.BARRAGE_PRESETS, patch.barrageDensity)) {
      patch = { ...patch, barrageAmount: KokodaShared.BARRAGE_PRESETS[patch.barrageDensity] };
    }
    const next = await updateSettings(patch);
    await refreshAllTabs();
    return next;
  });
}

const frameEventTimes = new Map();

async function relayFrameEvent(message, sender) {
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId) || sender.frameId === 0) return { ok: false };
  const event = message.event;
  if (!event || !['found', 'success'].includes(event.kind)) return { ok: false };
  const state = await readTabState(tabId);
  const settings = await ensureSettings();
  if (!settings.enabled || settings.manualLevel !== 3 || !state.highlight || state.quiet ||
      message.topDocumentToken !== state.documentToken || message.revision !== state.revision ||
      typeof message.documentToken !== 'string') return { ok: false };
  const key = `${tabId}:${sender.frameId}:${event.kind}`;
  const now = Date.now();
  if (now - (frameEventTimes.get(key) || 0) < 5000) return { ok: true, throttled: true };
  for (const [oldKey, time] of frameEventTimes) if (now - time >= 5000) frameEventTimes.delete(oldKey);
  if (frameEventTimes.size >= 1024) frameEventTimes.delete(frameEventTimes.keys().next().value);
  frameEventTimes.set(key, now);
  const safeEvent = {
    kind: event.kind === 'found' ? 'iframe-found' : 'success',
    tiny: event.tiny === true,
    edge: event.edge === true,
    count: Math.max(0, Math.min(5, Number(event.count) || 0))
  };
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'CHAOS_EVENT', event: safeEvent, revision: state.revision }, { frameId: 0 });
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

async function handleFrameReady(message, sender) {
  const tabId = sender.tab?.id;
  if (!Number.isInteger(tabId)) return null;
  const info = await getTopDocumentInfo(tabId);
  if (!info?.documentToken || (sender.frameId === 0 && info.documentToken !== message.documentToken)) return null;
  // Late frames and repeated handshakes must use the current top document, never a previous navigation.
  const next = await pushTabConfig(tabId, { documentToken: info.documentToken });
  if (next && sender.frameId === 0) await syncMenus();
  return next ? { ...next, frameDocumentToken: message.documentToken } : null;
}

async function handleMessage(message, sender) {
  if (sender?.id !== chrome.runtime.id || !message || typeof message !== 'object') return { ok: false, reason: 'unauthorized' };
  if (SETTINGS_MESSAGES.has(message.type)) {
    if (!isOptionsSender(sender)) return { ok: false, reason: 'unauthorized' };
  } else if (!Number.isInteger(sender.tab?.id) || !Number.isInteger(sender.frameId) || !validDocumentToken(message.documentToken)) {
    return { ok: false, reason: 'invalid-frame' };
  }
  switch (message?.type) {
    case 'FRAME_READY':
      return handleFrameReady(message, sender);
    case 'REQUEST_END_HIGHLIGHT':
      if (sender.frameId === 0 && Number.isInteger(sender.tab?.id) &&
          (await getTopDocumentInfo(sender.tab.id))?.documentToken === message.documentToken) return pushTabConfig(sender.tab.id, { documentToken: message.documentToken, highlight: false });
      return null;
    case 'REQUEST_SET_QUIET':
      if (typeof message.quiet !== 'boolean') return { ok: false, reason: 'invalid-quiet' };
      if (sender.frameId === 0 && Number.isInteger(sender.tab?.id) &&
          (await getTopDocumentInfo(sender.tab.id))?.documentToken === message.documentToken) return pushTabConfig(sender.tab.id, { documentToken: message.documentToken, quiet: message.quiet });
      return null;
    case 'GET_SETTINGS':
      await settingsOperations;
      return { ok: true, settings: await ensureSettings() };
    case 'SET_GLOBAL_ENABLED':
      if (typeof message.enabled !== 'boolean') return { ok: false, reason: 'invalid-enabled' };
      return { ok: true, settings: await setGlobalEnabled(message.enabled) };
    case 'SET_MANUAL_LEVEL': {
      const level = KokodaShared.validLevel(message.level);
      if (!level) return { ok: false, reason: 'invalid-level' };
      const settings = await setManualLevel(level);
      return { ok: true, settings };
    }
    case 'SET_CHAOS_COMMENTS':
      if (typeof message.enabled !== 'boolean') return { ok: false, reason: 'invalid-enabled' };
      return { ok: true, settings: await setChaosSetting({ commentsEnabled: message.enabled === true }) };
    case 'SET_BARRAGE_DENSITY':
      if (!['low', 'medium', 'festival'].includes(message.value)) return { ok: false, reason: 'invalid-density' };
      return { ok: true, settings: await setChaosSetting({ barrageDensity: message.value }) };
    case 'SET_BARRAGE_AMOUNT':
      if (!KokodaShared.validBarrageAmount(message.value)) return { ok: false, reason: 'invalid-barrage-amount' };
      return { ok: true, settings: await setChaosSetting({ barrageAmount: message.value }) };
    case 'SET_DETECTION_RATE':
      if (!KokodaShared.validDetectionRate(message.value)) return { ok: false, reason: 'invalid-detection-rate' };
      return { ok: true, settings: await setChaosSetting({ detectionRate: message.value }) };
    case 'SET_POINTER_DETECTION_RATE':
      if (!KokodaShared.validPointerDetectionRate(message.value)) return { ok: false, reason: 'invalid-pointer-detection-rate' };
      return { ok: true, settings: await setChaosSetting({ pointerDetectionRate: message.value }) };
    case 'SET_BARRAGE_MODE':
      if (!['burst', 'continuous'].includes(message.value)) return { ok: false, reason: 'invalid-barrage-mode' };
      return { ok: true, settings: await setChaosSetting({ barrageMode: message.value }) };
    case 'CHAOS_FRAME_EVENT':
      return relayFrameEvent(message, sender);
    case 'RESET_SETTINGS':
      return enqueueSettings(async () => {
        await ensureSettings();
        await chrome.storage.local.clear();
        // Preserve per-document revision counters so live pages accept the OFF cleanup.
        const next = KokodaShared.normalizeSettings({ enabled: false });
        await chrome.storage.local.set(next);
        settingsPromise = Promise.resolve(next);
        await refreshAllTabs({ clearAll: true });
        return { ok: true, settings: next };
      });
    case 'REMOVE_EXCLUDED_HOST':
      return setHostExcluded(message.hostname, false);
    default:
      return null;
  }
}

function createMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: MENU.CREATE, title: '×を作る', contexts: ['action'] });
    chrome.contextMenus.create({ id: MENU.UNDO, title: '直前に隠した範囲を戻す', contexts: ['action'] });
    chrome.contextMenus.create({ id: MENU.SITE, title: 'このサイトで自動表示しない', type: 'checkbox', contexts: ['action'] });
    chrome.contextMenus.create({ id: MENU.GLOBAL, title: '拡張全体を有効にする', type: 'checkbox', contexts: ['action'] });
    chrome.contextMenus.create({ id: MENU.SETTINGS, title: '設定', contexts: ['action'] });
    backgroundTask(syncMenus());
  });
}

chrome.action.onClicked.addListener(tab => { backgroundTask(toggleHighlight(tab)); });

chrome.contextMenus.onClicked.addListener((info, tab) => {
  backgroundTask((async () => {
    if (info.menuItemId === MENU.CREATE) return startPicker(tab);
    if (info.menuItemId === MENU.UNDO && tab?.id) {
      try { await chrome.tabs.sendMessage(tab.id, { type: 'UNDO_MANUAL_HIDE' }, { frameId: 0 }); } catch { /* unavailable page */ }
      return;
    }
    if (info.menuItemId === MENU.SITE) {
      const host = tab?.id == null ? null : KokodaShared.normalizeHostname((await getTopDocumentInfo(tab.id))?.hostname);
      if (host) await setHostExcluded(host);
      return;
    }
    if (info.menuItemId === MENU.GLOBAL) return setGlobalEnabled();
    if (info.menuItemId === MENU.SETTINGS) return chrome.runtime.openOptionsPage();
  })());
});

let menuOperations = Promise.resolve();
function syncMenus() {
  // Chrome has no contextMenus.onShown/refresh. Refresh from supported tab/window events.
  const next = menuOperations.catch(() => {}).then(async () => {
    const settings = await ensureSettings();
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    const host = tab?.id == null ? null : KokodaShared.normalizeHostname((await getTopDocumentInfo(tab.id))?.hostname);
    await Promise.allSettled([
      chrome.contextMenus.update(MENU.SITE, { enabled: !!host, checked: !!host && settings.excludedHosts.includes(host) }),
      chrome.contextMenus.update(MENU.GLOBAL, { checked: settings.enabled })
    ]);
  });
  menuOperations = next;
  return next;
}
chrome.tabs.onActivated.addListener(() => { backgroundTask(syncMenus()); });
chrome.windows.onFocusChanged.addListener(() => { backgroundTask(syncMenus()); });

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender).then(sendResponse).catch(() => sendResponse({ ok: false, reason: 'operation-failed' }));
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  createMenus();
  settingsPromise = null;
  backgroundTask(ensureSettings().then(() => refreshAllTabs()));
});

chrome.runtime.onStartup.addListener(() => {
  settingsPromise = null;
  backgroundTask(ensureSettings().then(() => refreshAllTabs()));
});

chrome.tabs.onRemoved.addListener(tabId => {
  tabEpochs.set(tabId, (tabEpochs.get(tabId) || 0) + 1);
  for (const key of frameEventTimes.keys()) if (key.startsWith(`${tabId}:`)) frameEventTimes.delete(key);
  backgroundTask(enqueueTab(tabId, () => chrome.storage.session.remove(stateKey(tabId))).then(() => { tabEpochs.delete(tabId); }));
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.url || changeInfo.status === 'complete') backgroundTask(syncMenus());
  if (changeInfo.status === 'loading') {
    for (const key of frameEventTimes.keys()) if (key.startsWith(`${tabId}:`)) frameEventTimes.delete(key);
    tabEpochs.set(tabId, (tabEpochs.get(tabId) || 0) + 1);
    backgroundTask(enqueueTab(tabId, async () => {
      const state = await readTabState(tabId);
      state.documentToken = null;
      state.highlight = false;
      state.quiet = false;
      state.revision += 1;
      await writeTabState(tabId, state);
      const [settings, tab] = await Promise.all([ensureSettings(), getTab(tabId)]);
      if (tab) await setBadge(tabId, settings.enabled ? 'normal' : 'off');
    }));
  }
});

backgroundTask(ensureSettings());
