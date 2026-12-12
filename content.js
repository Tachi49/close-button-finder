/* global KokodaDetector, KokodaChaos, KokodaShared */
(() => {
  'use strict';
  if (globalThis.__kokodaInstalled) return;
  globalThis.__kokodaInstalled = true;

  const MAX_EFFECTS = 5;
  const isTopFrame = window === top;
  const documentToken = typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  let config = null;
  let appliedRevision = -1;
  let decorHost = null;
  let decorShadow = null;
  let uiHost = null;
  let uiShadow = null;
  let actionBar = null;
  let uiStatus = null;
  let observer = null;
  let debounceTimer = 0;
  let trackingTimer = 0;
  let animationFrame = 0;
  let discoveryActive = false;
  const cadence = new KokodaShared.DetectionCadence();
  let selectedCandidates = [];
  const modalOpenOrder = new WeakMap();
  let modalSequence = 0;
  let seen = new WeakSet();
  const chaos = isTopFrame ? new KokodaChaos.ChaosController() : null;
  let chaosSeenCandidates = new WeakSet();
  let chaosListenersActive = false;
  let aimedTarget = null;
  let pointerPosition = null;
  let focusTarget = null;
  let autoFocusedButton = null;
  const closeCheckTimers = new Set();
  const pendingCloseContainers = new Set();

  const candidatePool = new Set();
  const effects = new Map();
  const pendingRoots = new Set();
  const generatedButtons = new Set();
  let generatedSequence = 0;
  const hiddenStack = [];
  let hiddenModalObserver = null;
  let hiddenModalTimer = 0;
  let safetySuspended = false;
  let modalSnapshot = { modals: [], roots: [], at: -Infinity };
  let shadowModalObserver = null;
  const MODAL_SCAN_LIMIT = 10000;
  const MODAL_SCAN_MS = 12;
  const MODAL_POLL_MS = 250;
  // Elements that may host an author shadow root, for attachShadow() and HTML's declarative
  // <template shadowrootmode>: a "valid shadow host name" is a valid custom element name (contains '-')
  // or one of these 18 HTML element names (WHATWG DOM, https://dom.spec.whatwg.org/#valid-shadow-host-name).
  // chrome.dom.openOrClosedShadowRoot() returns null for every other element.
  const SHADOW_HOST_NAMES = new Set(['article', 'aside', 'blockquote', 'body', 'div', 'footer',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'main', 'nav', 'p', 'section', 'span']);
  const mayHostShadowRoot = element => SHADOW_HOST_NAMES.has(element.localName) || element.localName.includes('-');

  const picker = {
    active: false,
    hovered: null,
    chain: [],
    index: -1,
    panel: null,
    preview: null
  };

  const ownElement = element => !!element && (
    element === decorHost || element === uiHost || decorHost?.contains(element) || uiHost?.contains(element) ||
    element.closest?.('kokoda-finder-overlay,kokoda-finder-ui,kokoda-finder-chaos')
  );

  function onUserClick(element, handler) {
    element.addEventListener('click', event => { if (event.isTrusted) handler(event); });
  }

  function remember(element, force = false) {
    if (!(element instanceof Element) || ownElement(element) || (!force && seen.has(element))) return;
    seen.add(element);
    const actionParent = element.closest(KokodaDetector.ACTION);
    if (actionParent && actionParent !== element) {
      remember(actionParent, true);
      return;
    }
    const proof = KokodaDetector.evidence(element);
    if (proof.named || proof.classed || proof.exact) candidatePool.add(element);
    else candidatePool.delete(element);
  }

  function scan(root, force = false) {
    if (!root?.isConnected || ownElement(root)) return;
    remember(root, force);
    root.querySelectorAll?.(KokodaDetector.SELECTOR).forEach(element => remember(element, force));
  }

  function createDecorHost() {
    if (decorHost?.isConnected) return;
    decorHost = document.createElement('kokoda-finder-overlay');
    decorHost.setAttribute('aria-hidden', 'true');
    decorHost.setAttribute('popover', 'manual');
    decorHost.toggleAttribute('data-quiet', config?.quiet === true);
    decorHost.toggleAttribute('data-selecting', picker.active);
    decorShadow = decorHost.attachShadow({ mode: 'open' });
    KokodaStyles.apply(decorShadow, 'guide');
    document.documentElement.append(decorHost);
    try { decorHost.showPopover(); } catch { /* z-index fallback */ }
    raiseInteractiveUi();
  }

  function createEffect(element) {
    createDecorHost();
    const effect = document.createElement('div');
    effect.className = 'beacon';
    const ring = document.createElement('div');
    ring.className = 'ring';
    // The pulse glow is a sibling element that only fades, so the pulse runs on the compositor.
    const glow = document.createElement('div');
    glow.className = 'ring-glow';
    effect.append(ring, glow);
    for (let index = 0; index < 8; index += 1) {
      const arm = document.createElement('div');
      arm.className = `arm arm-${index}`;
      arm.style.setProperty('--angle', `${index * 45}deg`);
      const arrow = document.createElement('span');
      arrow.className = 'arrow';
      arrow.textContent = '➜';
      arm.append(arrow);
      effect.append(arm);
    }
    const rays = document.createElement('div');
    rays.className = 'rays';
    effect.append(rays);
    KokodaChaos.captionSet().forEach(({ text, x, y, tilt }, index) => {
      const caption = document.createElement('span');
      caption.className = `caption caption-${index}`;
      caption.textContent = text;
      caption.style.setProperty('--caption-x', `${x}px`);
      caption.style.setProperty('--caption-y', `${y}px`);
      caption.style.rotate = `${tilt}deg`;
      effect.append(caption);
    });
    for (let index = 0; index < 4; index += 1) {
      const star = document.createElement('span');
      star.className = 'spark';
      star.textContent = '✦';
      star.style.setProperty('--angle', `${22.5 + index * 90}deg`);
      effect.append(star);
    }
    decorShadow.append(effect);
    effects.set(element, effect);
    return effect;
  }

  function removeDecorations() {
    effects.forEach(effect => effect.remove());
    effects.clear();
    decorHost?.remove();
    decorHost = null;
    decorShadow = null;
  }

  function updateEffects() {
    animationFrame = 0;
    if (!discoveryActive || !config) return;
    if (document.hidden) { clearTimeout(trackingTimer); trackingTimer = 0; return; }
    if (decorHost && !decorHost.isConnected) {
      effects.clear();
      decorHost = null;
      decorShadow = null;
    }

    if (cadence.take(performance.now())) {
      selectedCandidates = selectCandidates();
    }
    // Only the displayed handful need fresh geometry between full candidate passes.
    const best = selectedCandidates.filter(candidate => candidate.element.isConnected &&
      candidate.element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }))
      .map(candidate => ({ ...candidate, rect: candidate.element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth);
    renderEffects(best);
    scheduleTracking();
  }

  function selectCandidates() {
    let candidates = [];
    for (const element of candidatePool) {
      if (!element.isConnected) {
        candidatePool.delete(element);
        continue;
      }
      const candidate = KokodaDetector.assess(element);
      if (KokodaDetector.shouldHighlight(candidate, config.mode)) candidates.push(candidate);
    }
    // Resolve the front modal (a composed-tree walk) only when there is something to narrow.
    const modal = candidates.length ? activeModal() : null;
    if (modal) candidates = candidates.filter(candidate => composedContains(modal, candidate.element));
    candidates.sort((left, right) => right.score - left.score);
    return candidates.slice(0, MAX_EFFECTS);
  }

  function renderEffects(best) {
    updateInteractivePositions();
    const generated = config.mode === 'highlight' ? [...generatedButtons].filter(entry => entry.button.isConnected && !entry.button.hidden)
      .map(entry => ({ element: entry.button, rect: entry.button.getBoundingClientRect(), score: 0, generated: true })) : [];
    const displayed = [...best, ...generated];
    const keep = new Set(displayed.map(candidate => candidate.element));
    for (const [element, effect] of effects) {
      if (!keep.has(element)) {
        effect.remove();
        effects.delete(element);
      }
    }

    const level = config.mode === 'highlight' ? config.manualLevel : 1;
    for (const candidate of displayed) {
      const { element, rect, score } = candidate;
      const effect = effects.get(element) || createEffect(element);
      if (effect.dataset.level !== String(level)) effect.dataset.level = String(level);
      if (effect.dataset.score !== String(score)) effect.dataset.score = String(score);
      effect.toggleAttribute('data-generated', candidate.generated === true);
      effect.style.left = `${rect.left + rect.width / 2}px`;
      effect.style.top = `${rect.top + rect.height / 2}px`;
      effect.style.setProperty('--w', `${Math.max(18, rect.width) + 12}px`);
      effect.style.setProperty('--h', `${Math.max(18, rect.height) + 12}px`);
      effect.style.setProperty('--reach', `${Math.max(rect.width, rect.height) / 2 + 28}px`);
      effect.toggleAttribute('data-aiming', aimedTarget === element);
    }
    if (config.mode === 'highlight' && config.manualLevel === 3) {
      const chaosTargets = best.map(candidate => ({
        element: candidate.element,
        tiny: candidate.rect.width <= 16 && candidate.rect.height <= 16,
        edge: Math.min(candidate.rect.left, candidate.rect.top, innerWidth - candidate.rect.right, innerHeight - candidate.rect.bottom) <= 24
      }));
      generatedButtons.forEach(entry => {
        if (entry.target.isConnected && !entry.button.hidden) chaosTargets.push({ element: entry.button, tiny: false, edge: false, generated: true });
      });
      if (isTopFrame) {
        chaos?.protectTargets(displayed);
        if (chaos?.updateTargets(chaosTargets)) raiseInteractiveUi();
      } else {
        const fresh = chaosTargets.filter(item => !chaosSeenCandidates.has(item.element));
        fresh.forEach(item => chaosSeenCandidates.add(item.element));
        if (fresh.length) {
          sendFrameEvent({
              kind: 'found',
              tiny: fresh.some(item => item.tiny),
              edge: fresh.some(item => item.edge),
              count: chaosTargets.length
          });
        }
      }
    }
    if (!effects.size && decorHost) removeDecorations();
    updateAiming();
  }

  function requestUpdate() {
    if (!animationFrame && discoveryActive) animationFrame = requestAnimationFrame(updateEffects);
  }

  function scheduleTracking() {
    clearTimeout(trackingTimer);
    trackingTimer = 0;
    if (discoveryActive && !document.hidden) trackingTimer = setTimeout(requestUpdate, cadence.delay(performance.now()));
  }

  function flushMutations() {
    debounceTimer = 0;
    const roots = [...pendingRoots];
    const rootSet = new Set(roots);
    pendingRoots.clear();
    for (const root of roots) {
      let parent = root.parentElement;
      while (parent && !rootSet.has(parent)) parent = parent.parentElement;
      if (!parent) scan(root, true);
    }
    requestUpdate();
  }

  function processMutations(records) {
    let relevant = false;
    let modalRelevant = false;
    for (const mutation of records) {
      if (ownElement(mutation.target)) continue;
      if (mutation.type === 'childList' && [...mutation.addedNodes, ...mutation.removedNodes].every(node => node instanceof Element && ownElement(node))) continue;
      relevant = true;
      if (modalMutation(mutation)) modalRelevant = true;
      if (mutation.type === 'childList') {
        mutation.addedNodes.forEach(node => {
          if (node instanceof Element && !ownElement(node)) pendingRoots.add(node);
        });
        remember(mutation.target, true);
      } else if (mutation.type === 'characterData') {
        remember(mutation.target.parentElement, true);
      } else {
        remember(mutation.target, true);
        // Chrome 123 does not dispatch dialog toggle events. The open attribute
        // is also observed when showModal()/close() change the native top layer.
        if (mutation.attributeName === 'open' && mutation.target.matches('dialog')) {
          topLayerChanged({ target: mutation.target, newState: mutation.target.matches(':modal') ? 'open' : 'closed' });
        }
        if (!['style', 'hidden', 'open', 'aria-hidden'].includes(mutation.attributeName)) {
          remember(mutation.target.closest?.(KokodaDetector.ACTION), true);
        }
      }
    }
    // Text-only edits cannot open, close, add or remove a modal; the 250ms rescan covers late roots.
    if (modalRelevant) invalidateModalSnapshot();
    if (relevant && !debounceTimer) debounceTimer = setTimeout(flushMutations, 120);
  }

  function modalMutation(mutation) {
    if (mutation.type === 'attributes') return mutation.attributeName === 'open';
    if (mutation.type !== 'childList') return false;
    for (const node of mutation.addedNodes) if (node instanceof Element && !ownElement(node)) return true;
    for (const node of mutation.removedNodes) if (node instanceof Element && !ownElement(node)) return true;
    return false;
  }

  function topLayerChanged(event) {
    if (event.target === decorHost || event.target === uiHost) return;
    invalidateModalSnapshot();
    if (event.target.matches?.('dialog:modal') && event.newState === 'open') {
      modalOpenOrder.set(event.target, ++modalSequence);
    }
    if (event.newState === 'open') {
      if (decorHost) {
        try { decorHost.hidePopover(); decorHost.showPopover(); } catch { /* fallback */ }
      }
      chaos?.raise();
      if (uiHost) {
        syncUiMount();
        raiseInteractiveUi();
      }
    }
    requestUpdate();
  }

  function startDiscovery() {
    if (discoveryActive) {
      requestUpdate();
      return;
    }
    discoveryActive = true;
    cadence.reset();
    scan(document.documentElement);
    observer = new MutationObserver(processMutations);
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
    document.addEventListener('pointermove', onDiscoveryPointerMove, { passive: true, capture: true });
    window.addEventListener('scroll', requestUpdate, true);
    window.addEventListener('resize', requestUpdate);
    document.addEventListener('visibilitychange', requestUpdate);
    document.addEventListener('toggle', topLayerChanged, true);
    requestUpdate();
  }

  function stopDiscovery() {
    discoveryActive = false;
    shadowModalObserver?.disconnect();
    shadowModalObserver = null;
    modalSnapshot = { modals: [], roots: [], at: -Infinity };
    observer?.disconnect();
    observer = null;
    clearTimeout(debounceTimer);
    clearTimeout(trackingTimer);
    cancelAnimationFrame(animationFrame);
    debounceTimer = 0;
    trackingTimer = 0;
    animationFrame = 0;
    cadence.reset();
    selectedCandidates = [];
    document.removeEventListener('pointermove', onDiscoveryPointerMove, true);
    window.removeEventListener('scroll', requestUpdate, true);
    window.removeEventListener('resize', requestUpdate);
    document.removeEventListener('visibilitychange', requestUpdate);
    document.removeEventListener('toggle', topLayerChanged, true);
    removeDecorations();
    candidatePool.clear();
    pendingRoots.clear();
    seen = new WeakSet();
    chaosSeenCandidates = new WeakSet();
  }

  function createUiHost() {
    if (!isTopFrame || uiHost?.isConnected) return;
    uiHost = document.createElement('kokoda-finder-ui');
    uiHost.setAttribute('popover', 'manual');
    uiShadow = uiHost.attachShadow({ mode: 'open' });
    KokodaStyles.apply(uiShadow, 'toolbar');
    uiMountPoint().append(uiHost);
    try { uiHost.showPopover(); } catch { /* z-index fallback */ }
  }

  // Native-modal structure only; ordinary detection/picking stays in light DOM.
  function modalShadowRoot(element, required = false) {
    if (!(element instanceof HTMLElement)) return null;
    if (typeof chrome.dom?.openOrClosedShadowRoot === 'function') {
      return chrome.dom.openOrClosedShadowRoot(element);
    }
    if (required) throw new Error('Shadow modal safety unavailable');
    return element.shadowRoot;
  }

  function composedParent(node) {
    return node?.assignedSlot || node?.parentNode || node?.host || null;
  }

  function composedContains(parent, node) {
    for (let depth = 0; node && depth < 256; depth++, node = composedParent(node)) {
      if (node === parent) return true;
    }
    return false;
  }

  function closestComposedModal(node) {
    for (let depth = 0; node && depth < 256; depth++, node = composedParent(node)) {
      if (node.matches?.('dialog:modal')) return node;
    }
    return null;
  }

  function deepActiveElement() {
    let element = document.activeElement;
    for (let depth = 0; element && depth < 64; depth++) {
      let root;
      try { root = modalShadowRoot(element); } catch { break; }
      if (!root?.activeElement || root.activeElement === element) break;
      element = root.activeElement;
    }
    return element;
  }

  function deepHit(x, y) {
    let hit = document.elementFromPoint(x, y);
    for (let depth = 0; hit && depth < 64; depth++) {
      let root;
      try { root = modalShadowRoot(hit); } catch { break; }
      const next = root?.elementFromPoint(x, y);
      if (!next || next === hit) break;
      hit = next;
    }
    return hit;
  }

  function modalScanBudget() {
    return { remaining: MODAL_SCAN_LIMIT, deadline: performance.now() + MODAL_SCAN_MS };
  }

  function scanModalStructure(target, required, budget = modalScanBudget()) {
    const result = { modals: [], roots: [], complete: true };
    const pending = [target];
    try {
      while (pending.length) {
        const element = pending.pop();
        if (element !== target && element.nextElementSibling) pending.push(element.nextElementSibling);
        // Identity, not tag names: a page can use the same custom-element names.
        if (element === uiHost || element === decorHost || element === chaos?.host) continue;
        if (--budget.remaining < 0 || performance.now() > budget.deadline) {
          result.complete = false;
          break;
        }
        if (element.localName === 'dialog' && element.matches(':modal')) result.modals.push(element);
        // Push continuations instead of allocating an unbounded query result.
        if (element.firstElementChild) pending.push(element.firstElementChild);
        // Only possible shadow hosts need the API call. The scan root is always asked, so a missing
        // or failing API is still detected on the first element, as before.
        const root = element === target || mayHostShadowRoot(element) ? modalShadowRoot(element, required) : null;
        if (root) {
          result.roots.push(root);
          if (root.firstElementChild) pending.push(root.firstElementChild);
        }
      }
    } catch { result.complete = false; }
    return result;
  }

  function invalidateModalSnapshot() {
    modalSnapshot.at = -Infinity;
  }

  function activeModal() {
    let snapshot = modalSnapshot;
    if (performance.now() - modalSnapshot.at >= MODAL_POLL_MS) {
      snapshot = { ...scanModalStructure(document.documentElement, false), at: performance.now() };
      // Preserve the existing light-DOM resolver even when the additional
      // shadow traversal is incomplete. Hidden-range safety stays bounded.
      for (const modal of document.querySelectorAll('dialog:modal')) {
        if (!snapshot.modals.includes(modal)) snapshot.modals.push(modal);
      }
      if (discoveryActive) modalSnapshot = snapshot;
      shadowModalObserver?.disconnect();
      shadowModalObserver = null;
      if (discoveryActive && snapshot.roots.length) {
        shadowModalObserver = new MutationObserver(records => {
          if (records.every(record => composedContains(uiHost, record.target))) return;
          if (!records.some(modalMutation)) return;
          invalidateModalSnapshot();
          for (const record of records) if (record.attributeName === 'open') {
            topLayerChanged({ target: record.target, newState: record.target.matches(':modal') ? 'open' : 'closed' });
          }
          requestUpdate();
        });
        for (const root of snapshot.roots) shadowModalObserver.observe(root, {
          subtree: true, childList: true, attributes: true, attributeFilter: ['open']
        });
      }
    }
    const focused = deepActiveElement();
    const focusedModal = closestComposedModal(focused);
    const modals = snapshot.modals.filter(element => element.isConnected && element.matches(':modal') &&
      getComputedStyle(element).display !== 'none' && element.getClientRects().length);
    if (focusedModal && !modals.includes(focusedModal) && focusedModal.getClientRects().length) modals.push(focusedModal);
    if (modals.length < 2 && snapshot.complete) return modals[0] || null;
    // Hide only our host while hit testing; preserve its inner focused control.
    const focusedControl = uiShadow?.activeElement;
    const wasHitTesting = uiHost?.hasAttribute('data-hit-testing');
    uiHost?.setAttribute('data-hit-testing', '');
    try {
      const points = [[innerWidth / 2, innerHeight / 2], [1, 1], [innerWidth - 2, 1], [1, innerHeight - 2], [innerWidth - 2, innerHeight - 2]];
      for (const modal of modals) {
        const rect = modal.getBoundingClientRect();
        points.push([Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2)), Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2))]);
      }
      // Closed-slot light children hide assignedSlot and can appear beneath an
      // ancestor modal. Prefer native root hit records of the actual dialog,
      // never modal ancestry inferred from a retargeted host.
      for (const candidate of modals) {
        const root = candidate.getRootNode();
        if (root === document || typeof root.elementsFromPoint !== 'function') continue;
        const rect = candidate.getBoundingClientRect();
        const x = Math.max(0, Math.min(innerWidth - 1, rect.left + rect.width / 2));
        const y = Math.max(0, Math.min(innerHeight - 1, rect.top + rect.height / 2));
        for (const hit of root.elementsFromPoint(x, y).slice(0, 32)) {
          if (modals.includes(hit)) return hit;
        }
      }
      for (const [x, y] of points) {
        const modal = closestComposedModal(deepHit(x, y));
        if (modal?.isConnected && modal.getClientRects().length) return modal;
      }
    } finally {
      if (uiHost) {
        uiHost.toggleAttribute('data-hit-testing', wasHitTesting);
        focusedControl?.focus({ preventScroll: true });
      }
    }
    if (modals.includes(focusedModal)) return focusedModal;
    return modals.reduce((last, modal) => !last || (modalOpenOrder.get(modal) || 0) >= (modalOpenOrder.get(last) || 0) ? modal : last, null);
  }

  function uiMountPoint() {
    return activeModal() || document.documentElement;
  }

  function syncUiMount() {
    if (!uiHost) return;
    const parent = uiMountPoint();
    const shadowModal = parent.matches?.('dialog:modal') && parent.getRootNode() !== document;
    if (shadowModal && picker.active) {
      cancelPicker();
      setUiStatus('Shadow DOM 内では範囲を選べません。サイトの閉じる操作か、元に戻す・強調終了を使ってください。', true);
    }
    if (uiHost.parentElement !== parent) {
      const focused = uiShadow?.activeElement;
      parent.append(uiHost);
      try { uiHost.showPopover(); } catch { /* fallback */ }
      focused?.focus({ preventScroll: true });
    }
  }

  function setUiStatus(text, visible = false) {
    if (uiStatus) {
      uiStatus.textContent = text;
      uiStatus.classList.toggle('ui-status-visible', visible);
    }
  }

  function raiseInteractiveUi() {
    if (!uiHost?.isConnected) return;
    const focused = uiShadow?.activeElement;
    try { uiHost.hidePopover(); uiHost.showPopover(); } catch { /* z-index fallback */ }
    focused?.focus({ preventScroll: true });
  }

  function updateUndoButton() {
    const button = actionBar?.querySelector('[data-action="undo"]');
    if (button) {
      const empty = hiddenStack.length === 0;
      if (empty && uiShadow?.activeElement === button) actionBar.querySelector('[data-action="create"]')?.focus({ preventScroll: true });
      button.disabled = empty;
    }
  }

  function createActionBar() {
    if (!isTopFrame || actionBar?.isConnected) return;
    createUiHost();
    actionBar = document.createElement('div');
    actionBar.className = 'action-bar';
    actionBar.setAttribute('role', 'toolbar');
    actionBar.setAttribute('aria-label', '閉じるボタン全力案内の操作');
    const title = document.createElement('strong');
    title.textContent = '強調中';
    const create = document.createElement('button');
    create.type = 'button';
    create.dataset.action = 'create';
    create.textContent = '×を作る';
    onUserClick(create, startPicker);
    const undo = document.createElement('button');
    undo.type = 'button';
    undo.dataset.action = 'undo';
    undo.textContent = '元に戻す';
    onUserClick(undo, undoManualHide);
    const quiet = document.createElement('button');
    quiet.type = 'button';
    quiet.dataset.action = 'quiet';
    quiet.textContent = '演出を静かにする';
    quiet.hidden = config?.manualLevel !== 3;
    quiet.setAttribute('aria-pressed', 'false');
    onUserClick(quiet, () => {
      void chrome.runtime.sendMessage({ type: 'REQUEST_SET_QUIET', documentToken, quiet: !config?.quiet }).catch(() => setUiStatus('設定を反映できませんでした。ページを再読み込みしてください。'));
    });
    const end = document.createElement('button');
    end.type = 'button';
    end.dataset.action = 'end';
    end.textContent = '強調を終了';
    onUserClick(end, () => chrome.runtime.sendMessage({ type: 'REQUEST_END_HIGHLIGHT', documentToken }).catch(() => {}));
    uiStatus = document.createElement('span');
    uiStatus.className = 'ui-status';
    uiStatus.setAttribute('role', 'status');
    uiStatus.setAttribute('aria-live', 'polite');
    actionBar.append(title, create, undo, quiet, end, uiStatus);
    uiShadow.append(actionBar);
    updateUndoButton();
  }

  function removeGenerated(entry) {
    effects.get(entry.button)?.remove();
    effects.delete(entry.button);
    if (aimedTarget === entry.button) setAimedTarget(null);
    if (autoFocusedButton === entry.button) autoFocusedButton = null;
    entry.button.remove();
    generatedButtons.delete(entry);
  }

  function clearGeneratedButtons() {
    [...generatedButtons].forEach(removeGenerated);
  }

  function hideTarget(entry) {
    const target = entry.target;
    const focused = deepActiveElement();
    let restoreFocus = focused === entry.button;
    for (let node = focused; node && !restoreFocus; node = node.parentNode || node.host) restoreFocus = node === target;
    if (!target?.isConnected || target === document.documentElement || target === document.body) {
      removeGenerated(entry);
      setUiStatus('対象がなくなったため、隠しませんでした。', true);
      return;
    }
    if (target.hasAttribute('data-kokoda-cbf-hidden')) {
      removeGenerated(entry);
      setUiStatus('この範囲はすでに隠されています。');
      return;
    }
    // Hiding a native modal does not end its modal state. Keep the page and
    // our Undo controls reachable; hiding content inside the modal is safe.
    const safety = scanModalStructure(target, true);
    if (!safety.complete) {
      setUiStatus('安全を確認できないため隠せません。小さい範囲を選び直してください。', true);
      return;
    }
    if (safety.modals.length) {
      setUiStatus('このモーダルを隠すとページを操作できなくなるため、隠しませんでした。元の閉じるボタンを使うか、内部の範囲を選び直してください。', true);
      return;
    }
    const token = typeof crypto.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
    target.setAttribute('data-kokoda-cbf-hidden', token);
    if (getComputedStyle(target).display !== 'none') {
      target.removeAttribute('data-kokoda-cbf-hidden');
      setUiStatus('サイトの表示指定が優先され、隠せませんでした。「×を作る」で別の範囲を選び直せます。', true);
      return;
    }
    removeGenerated(entry);
    hiddenStack.push({ target, token });
    watchHiddenModals();
    if (target.getAttribute('data-kokoda-cbf-hidden') !== token) return;
    syncUiMount();
    updateUndoButton();
    if (restoreFocus) actionBar?.querySelector('[data-action="undo"]')?.focus({ preventScroll: true });
    setUiStatus('選んだ範囲を隠しました。');
    if (config?.mode === 'highlight' && config.manualLevel === 3) chaos?.event('success');
    raiseInteractiveUi();
    requestUpdate();
  }

  function createGeneratedButton(target) {
    if (!target?.isConnected || generatedButtons.size >= 5) {
      setUiStatus(generatedButtons.size >= 5 ? '作成できる×は同時に5個までです。' : '対象がなくなりました。', true);
      return;
    }
    createUiHost();
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'generated-close';
    button.textContent = '×';
    const shortName = pickerLabel(target).slice(0, 32);
    const targetLabel = `範囲${++generatedSequence}: ${target.tagName.toLowerCase()}${shortName ? `「${shortName}」` : ''}`;
    button.setAttribute('aria-label', `${targetLabel}を隠す`);
    const entry = { target, button, targetLabel, introUntil: performance.now() + 1200 };
    onUserClick(button, () => hideTarget(entry));
    generatedButtons.add(entry);
    uiShadow.append(button);
    updateInteractivePositions();
    autoFocusedButton = button;
    focusTarget = null;
    button.focus({ preventScroll: true });
    setUiStatus(button.classList.contains('generated-close-fallback')
      ? '重ならない場所がないため、操作バーに「選択範囲を隠す」ボタンを置きました。'
      : '大きな×を作りました。×を押すと選んだ範囲を隠します。', button.classList.contains('generated-close-fallback'));
    if (config?.mode === 'highlight' && config.manualLevel === 3) chaos?.event('created');
    requestUpdate();
    raiseInteractiveUi();
  }

  function undoManualHide() {
    while (hiddenStack.length) {
      const entry = hiddenStack.pop();
      if (entry.target?.getAttribute('data-kokoda-cbf-hidden') === entry.token) {
        entry.target.removeAttribute('data-kokoda-cbf-hidden');
        watchHiddenModals();
        updateUndoButton();
        setUiStatus('直前に隠した範囲を戻しました。');
        if (config?.mode === 'highlight' && config.manualLevel === 3) chaos?.event('undo');
        raiseInteractiveUi();
        requestUpdate();
        return true;
      }
    }
    watchHiddenModals();
    updateUndoButton();
    setUiStatus('元に戻せる範囲はありません。');
    return false;
  }

  function restoreAllHidden() {
    for (let index = hiddenStack.length - 1; index >= 0; index -= 1) {
      const entry = hiddenStack[index];
      if (entry.target?.getAttribute('data-kokoda-cbf-hidden') === entry.token) {
        entry.target.removeAttribute('data-kokoda-cbf-hidden');
      }
    }
    hiddenStack.length = 0;
    watchHiddenModals();
    updateUndoButton();
  }

  function suspendHiddenModals() {
    hiddenModalObserver?.disconnect();
    hiddenModalObserver = null;
    clearTimeout(hiddenModalTimer);
    hiddenModalTimer = 0;
  }

  function watchHiddenModals() {
    restoreRangesBlockingModal();
  }

  function restoreRangesBlockingModal() {
    suspendHiddenModals();
    if (safetySuspended || !hiddenStack.length) return;
    let restored = false;
    let pruned = false;
    const watched = new Set();
    // One shared budget bounds work across all retained targets.
    const budget = modalScanBudget();
    for (let index = hiddenStack.length - 1; index >= 0; index -= 1) {
      const { target, token } = hiddenStack[index];
      if (target.getAttribute('data-kokoda-cbf-hidden') !== token) {
        hiddenStack.splice(index, 1);
        pruned = true;
        continue;
      }
      const safety = scanModalStructure(target, true, budget);
      if (!safety.complete || safety.modals.length) {
        target.removeAttribute('data-kokoda-cbf-hidden');
        hiddenStack.splice(index, 1);
        restored = true;
      } else {
        watched.add(target);
        safety.roots.forEach(root => watched.add(root));
      }
    }
    if (hiddenStack.length) {
      hiddenModalObserver = new MutationObserver(restoreRangesBlockingModal);
      for (const target of watched) hiddenModalObserver.observe(target, {
        subtree: true, childList: true, attributes: true, attributeFilter: ['open']
      });
      // attachShadow on an existing host emits no ancestor mutation. Keep this
      // scoped poll after highlight ends/exclusion; throttling can delay rescue.
      hiddenModalTimer = setTimeout(restoreRangesBlockingModal, MODAL_POLL_MS);
    }
    if (pruned) updateUndoButton();
    if (!restored) return;
    invalidateModalSnapshot();
    syncUiMount();
    updateUndoButton();
    setUiStatus('モーダルまたは安全確認の限界を検知したため、操作できるように隠した範囲を戻しました。', true);
    if (document.activeElement === document.body || document.activeElement === document.documentElement) activeModal()?.focus({ preventScroll: true });
    requestUpdate();
  }

  function selectedElement() {
    return picker.index >= 0 ? picker.chain[picker.index] : null;
  }

  function selectable(element) {
    return element instanceof Element && element !== document.documentElement && element !== document.body && !ownElement(element);
  }

  function visiblePickerCandidate(element) {
    return selectable(element) && !!KokodaDetector.visibleRect(element);
  }

  function pickerLabel(element) {
    const privateText = 'input,textarea,select,script,style,noscript,[contenteditable]';
    if (element.closest(privateText)) return '';
    const explicit = (element.getAttribute('aria-label') || element.getAttribute('title') || '').slice(0, 100);
    if (explicit) return explicit.replace(/\s+/g, ' ').trim().slice(0, 48);
    let text = '', visited = 0;
    const walk = node => {
      if (visited >= 32 || text.length >= 100) return;
      visited += 1;
      if (node.nodeType === Node.TEXT_NODE) {
        text += (node.nodeValue || '').slice(0, 100 - text.length);
        return;
      }
      if (node.matches?.(privateText) || ownElement(node)) return;
      for (const child of node.childNodes || []) {
        walk(child);
        if (visited >= 32 || text.length >= 100) break;
      }
    };
    walk(element);
    return text.replace(/\s+/g, ' ').trim().slice(0, 48);
  }

  function pickerDescription(element) {
    const rect = element.getBoundingClientRect();
    const name = pickerLabel(element);
    const area = Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left)) *
      Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
    const label = `${element.tagName.toLowerCase()}${name ? `「${name}」` : ''} · ${Math.round(rect.width)}×${Math.round(rect.height)}px`;
    return { label, large: area >= innerWidth * innerHeight * .6 };
  }

  function movePickerCandidate(direction) {
    // Walk only a bounded number of nodes per operation; no page focus or activation.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT, {
      acceptNode: element => ownElement(element) || ['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE'].includes(element.tagName)
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT
    });
    const current = selectedElement();
    const cursor = picker.scanDirection === direction && picker.scanCursor?.isConnected ? picker.scanCursor : current;
    if (cursor && document.body.contains(cursor)) walker.currentNode = cursor;
    let wrapped = false;
    for (let count = 0; count < 2000; count += 1) {
      let element = direction > 0 ? walker.nextNode() : walker.previousNode();
      if (!element) {
        if (wrapped) break;
        wrapped = true;
        walker.currentNode = document.body;
        // Reverse traversal from the root begins at its last descendant.
        if (direction < 0) {
          for (; count < 2000 && walker.lastChild(); count += 1) { /* descend through filtered children */ }
          element = walker.currentNode;
        } else continue;
      }
      if (!visiblePickerCandidate(element)) continue;
      picker.chain = [element];
      picker.index = 0;
      picker.scanCursor = null;
      renderPickerPanel();
      focusPickerControl(picker.panel.querySelector(`[data-picker-direction="${direction}"]`));
      drawPreview(element);
      setUiStatus(picker.panel.querySelector('.picker-description').textContent);
      return;
    }
    picker.scanCursor = walker.currentNode;
    picker.scanDirection = direction;
    setUiStatus('候補が見つかりませんでした。候補ボタンをもう一度押すと探索を続けます。', true);
  }

  function drawPreview(element) {
    if (!picker.preview) return;
    if (!selectable(element) || !element.isConnected) {
      picker.preview.hidden = true;
      return;
    }
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1 || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) {
      picker.preview.hidden = true;
      return;
    }
    picker.preview.hidden = false;
    picker.preview.style.left = `${Math.max(0, rect.left)}px`;
    picker.preview.style.top = `${Math.max(0, rect.top)}px`;
    picker.preview.style.width = `${Math.min(innerWidth, rect.right) - Math.max(0, rect.left)}px`;
    picker.preview.style.height = `${Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top)}px`;
  }

  function pickerOwnEvent(event) {
    return event.composedPath().includes(uiHost) && !event.composedPath().includes(picker.shield);
  }

  function pickerElementAt(x, y) {
    // The top-layer shield receives input even over cross-origin iframes.
    // Temporarily make only the shield transparent to hit-testing; no page input is dispatched.
    if (picker.shield) picker.shield.style.pointerEvents = 'none';
    const element = document.elementFromPoint(x, y);
    if (picker.shield) picker.shield.style.pointerEvents = '';
    return element;
  }

  function onPickerMove(event) {
    if (!picker.active || selectedElement() || pickerOwnEvent(event)) return;
    const element = pickerElementAt(event.clientX, event.clientY);
    picker.hovered = selectable(element) ? element : null;
    drawPreview(picker.hovered);
  }

  function blockPickerPointer(event) {
    if (!picker.active || pickerOwnEvent(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  }

  function onPickerClick(event) {
    if (!picker.active || pickerOwnEvent(event)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (!event.isTrusted) return;
    const element = pickerElementAt(event.clientX, event.clientY);
    if (!selectable(element)) return;
    picker.chain = [element];
    picker.index = 0;
    picker.scanCursor = null;
    renderPickerPanel();
    focusPickerControl(picker.panel.querySelector('.primary'));
    drawPreview(element);
    setUiStatus('範囲を選びました。必要なら広げる・狭めるで調整してください。');
  }

  function focusPickerControl(control) {
    if (!control || !picker.panel) return;
    control.focus({ preventScroll: true });
    // Reveal keyboard focus inside the fixed panel without scrolling the page.
    const panelRect = picker.panel.getBoundingClientRect();
    const rect = control.getBoundingClientRect();
    if (rect.top < panelRect.top + 6) picker.panel.scrollTop -= panelRect.top + 6 - rect.top;
    else if (rect.bottom > panelRect.bottom - 6) picker.panel.scrollTop += rect.bottom - panelRect.bottom + 6;
  }

  function onPickerKey(event) {
    if (!picker.active || !event.isTrusted) return;
    if (event.key === 'Tab') {
      const buttons = [...picker.panel.querySelectorAll('button:not(:disabled)')];
      const index = buttons.indexOf(uiShadow.activeElement);
      event.preventDefault();
      event.stopImmediatePropagation();
      focusPickerControl(buttons[(index + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      cancelPicker('対象選択をキャンセルしました。');
    } else if (picker.active && !pickerOwnEvent(event) && ['Enter', ' '].includes(event.key)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }

  function widenSelection() {
    const current = selectedElement();
    if (!current) return;
    let parent = current.parentElement;
    while (parent && !selectable(parent)) parent = parent.parentElement;
    if (!parent) {
      setUiStatus('これ以上、範囲を広げられません。', true);
      return;
    }
    picker.chain = picker.chain.slice(0, picker.index + 1);
    picker.chain.push(parent);
    picker.index += 1;
    picker.scanCursor = null;
    renderPickerPanel();
    focusPickerControl(picker.panel.querySelector('.primary'));
    drawPreview(parent);
  }

  function narrowSelection() {
    if (picker.index <= 0) {
      setUiStatus('これ以上、範囲を狭められません。');
      return;
    }
    picker.index -= 1;
    picker.scanCursor = null;
    renderPickerPanel();
    focusPickerControl(picker.panel.querySelector('.primary'));
    drawPreview(selectedElement());
  }

  function pickerButton(label, compact, callback) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.setAttribute('aria-label', label);
    if (compact) {
      button.dataset.compact = compact;
      button.title = label;
    }
    onUserClick(button, callback);
    return button;
  }

  function renderPickerPanel() {
    if (!picker.panel) return;
    picker.panel.replaceChildren();
    const selected = selectedElement();
    picker.panel.toggleAttribute('data-picked', !!selected);
    picker.panel.setAttribute('aria-describedby', 'picker-description');
    const text = document.createElement('span');
    text.className = text.id = 'picker-description';
    picker.panel.append(text);
    if (selected) {
      // Keep the bounded accessible description, without displaying page text
      // or element dimensions in the action row.
      const { label, large } = pickerDescription(selected);
      text.textContent = '選択中: ' + label;
      if (large) {
        const warning = document.createElement('span');
        warning.className = 'picker-warning';
        warning.textContent = '画面の大部分を含む範囲です';
        text.textContent += ' · ' + warning.textContent;
        picker.panel.append(warning);
      }
    } else {
      text.textContent = '範囲をクリックするか、候補を選んでください';
    }
    for (const [direction, label] of [[-1, '前の候補'], [1, '次の候補']]) {
      const button = pickerButton(label, direction < 0 ? '‹' : '›', () => movePickerCandidate(direction));
      button.dataset.pickerDirection = String(direction);
      picker.panel.append(button);
    }
    if (selected) {
      const wider = pickerButton('範囲を広げる', '広げる', widenSelection);
      const narrower = pickerButton('範囲を狭める', '狭める', narrowSelection);
      narrower.disabled = picker.index <= 0;
      const create = pickerButton('ここに×を作る', '×を作る', () => {
        const target = selectedElement();
        cancelPicker();
        createGeneratedButton(target);
      });
      create.className = 'primary';
      create.setAttribute('aria-describedby', text.id);
      picker.panel.append(wider, narrower, create);
    }
    const cancel = pickerButton('キャンセル', '', () => cancelPicker('対象選択をキャンセルしました。'));
    cancel.className = 'picker-cancel';
    picker.panel.append(cancel);
    setUiStatus('');
    // The action bar is hidden during selection. Keep its live region with the
    // visible picker, including after replaceChildren() rebuilds this panel.
    if (uiStatus) picker.panel.append(uiStatus);
  }

  function startPicker() {
    if (!isTopFrame || config?.mode !== 'highlight') return;
    cancelPicker();
    createUiHost();
    const modal = activeModal();
    if (modal && modal.getRootNode() !== document) {
      syncUiMount();
      setUiStatus('Shadow DOM 内では範囲を選べません。サイトの閉じる操作か、元に戻す・強調終了を使ってください。', true);
      actionBar?.querySelector('[data-action="create"]')?.focus({ preventScroll: true });
      return;
    }
    picker.active = true;
    uiHost.setAttribute('data-selecting', '');
    picker.previousFocus = deepActiveElement();
    chaos?.setSelecting(true);
    decorHost?.setAttribute('data-selecting', '');
    picker.shield = document.createElement('div');
    picker.shield.className = 'selection-shield';
    picker.shield.setAttribute('aria-hidden', 'true');
    picker.preview = document.createElement('div');
    picker.preview.className = 'selection-preview';
    picker.preview.hidden = true;
    picker.panel = document.createElement('div');
    picker.panel.className = 'picker-panel';
    picker.panel.setAttribute('role', 'dialog');
    picker.panel.setAttribute('aria-label', '隠す範囲を選択');
    uiShadow.append(picker.shield, picker.preview, picker.panel);
    renderPickerPanel();
    focusPickerControl(picker.panel.querySelector('[data-picker-direction="1"]'));
    document.addEventListener('pointermove', onPickerMove, true);
    document.addEventListener('pointerdown', blockPickerPointer, true);
    document.addEventListener('pointerup', blockPickerPointer, true);
    document.addEventListener('mousedown', blockPickerPointer, true);
    document.addEventListener('mouseup', blockPickerPointer, true);
    document.addEventListener('auxclick', blockPickerPointer, true);
    document.addEventListener('click', onPickerClick, true);
    document.addEventListener('keydown', onPickerKey, true);
    setUiStatus('範囲をクリック、または前後の候補ボタンで選んでください。Tabで操作を移動、Escでキャンセルできます。');
  }

  function cancelPicker(statusText = '') {
    if (!picker.active && !picker.panel && !picker.preview) return;
    picker.active = false;
    uiHost?.removeAttribute('data-selecting');
    document.removeEventListener('pointermove', onPickerMove, true);
    document.removeEventListener('pointerdown', blockPickerPointer, true);
    document.removeEventListener('pointerup', blockPickerPointer, true);
    document.removeEventListener('mousedown', blockPickerPointer, true);
    document.removeEventListener('mouseup', blockPickerPointer, true);
    document.removeEventListener('auxclick', blockPickerPointer, true);
    document.removeEventListener('click', onPickerClick, true);
    document.removeEventListener('keydown', onPickerKey, true);
    if (uiStatus && actionBar) actionBar.append(uiStatus);
    picker.panel?.remove();
    picker.shield?.remove();
    picker.shield = null;
    picker.preview?.remove();
    picker.hovered = null;
    picker.chain = [];
    picker.index = -1;
    picker.scanCursor = null;
    picker.panel = null;
    picker.preview = null;
    chaos?.setSelecting(false);
    decorHost?.removeAttribute('data-selecting');
    if (picker.previousFocus?.isConnected) picker.previousFocus.focus?.({ preventScroll: true });
    picker.previousFocus = null;
    if (statusText) setUiStatus(statusText);
  }

  // Bounded local hit tests, not a document-wide query on every tracking frame.
  function generatedPosition(rect, entry) {
    const size = 48, gap = 8;
    const positions = [
      [rect.right + gap, rect.top], [rect.left - size - gap, rect.top],
      [rect.right - size, rect.top - size - gap], [rect.right - size, rect.bottom + gap],
      [rect.right - 40, rect.top + gap], [rect.left + gap, rect.top + gap],
      [rect.left + gap, rect.bottom - size - gap], [rect.right - size - gap, rect.bottom - size - gap]
    ];
    const overlaps = (a, b) => a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
    // On unusually dense pages prefer the toolbar instead of unbounded layout reads.
    if (candidatePool.size > 256) return null;
    const protectedRects = [...candidatePool].filter(el => el.isConnected && !ownElement(el)).map(el => el.getBoundingClientRect());
    if (actionBar) protectedRects.push(actionBar.getBoundingClientRect());
    for (const other of generatedButtons) if (other !== entry && !other.button.hidden) protectedRects.push(other.button.getBoundingClientRect());
    const interactive = 'button,a[href],input,select,textarea,summary,iframe,[role="button"],[role="link"],[role="checkbox"],[role="switch"],[tabindex],[contenteditable="true"]';
    // Ignore our own top-layer host during hit testing, restoring it before returning.
    const wasHitTesting = uiHost.hasAttribute('data-hit-testing');
    // An inner :host !important reset outranks outer inline visibility. Apply
    // the temporary hit-test state inside the same shadow stylesheet instead.
    uiHost.setAttribute('data-hit-testing', '');
    try {
      for (const [left, top] of positions) {
        const box = {left, top, right:left + size, bottom:top + size};
        if (left < gap || top < gap || box.right > innerWidth - gap || box.bottom > innerHeight - gap || protectedRects.some(r => overlaps(box,r))) continue;
        let blocked = false;
        for (let dx = 2; dx < size && !blocked; dx += 8) for (let dy = 2; dy < size && !blocked; dy += 8) {
          let hit = document.elementFromPoint(left + dx, top + dy);
          for (let depth = 0; depth < 4 && hit?.shadowRoot; depth++) {
            const inner = hit.shadowRoot.elementFromPoint(left + dx, top + dy);
            if (!inner || inner === hit) break;
            hit = inner;
          }
          blocked = !!hit && (!!hit.closest(interactive) || typeof hit.onclick === 'function' || getComputedStyle(hit).cursor === 'pointer');
        }
        if (!blocked) return {left, top};
      }
      return null;
    } finally {
      uiHost.toggleAttribute('data-hit-testing', wasHitTesting);
    }
  }

  function updateInteractivePositions() {
    if (!isTopFrame) return;
    const focusedControl = uiShadow?.activeElement;
    syncUiMount();
    const selected = selectedElement();
    if (picker.active && selected && !selected.isConnected) {
      cancelPicker('選択した範囲が削除されたため、選択を解除しました。');
    } else if (picker.active) {
      drawPreview(selected || picker.hovered);
    }

    for (const entry of [...generatedButtons]) {
      if (!entry.target?.isConnected) {
        if (focusedControl === entry.button) actionBar?.querySelector('[data-action="create"]')?.focus({ preventScroll: true });
        removeGenerated(entry);
        setUiStatus('対象が削除されたため、作成した×を片付けました。', true);
        continue;
      }
      const rect = entry.target.getBoundingClientRect();
      const visible = rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
      entry.button.hidden = !visible;
      if (!visible) continue;
      const position = generatedPosition(rect, entry);
      const fallback = !position;
      entry.button.classList.toggle('generated-close-fallback', fallback);
      const label = fallback ? `選択${entry.targetLabel}を隠す` : '×';
      if (entry.button.textContent !== label) entry.button.textContent = label;
      const parent = fallback ? actionBar : uiShadow;
      if (parent && entry.button.parentNode !== parent) parent.append(entry.button);
      if (position) {
        entry.button.style.left = `${position.left}px`;
        entry.button.style.top = `${position.top}px`;
      }
    }
    // Moving a generated control into/out of the toolbar detaches it and can blur it.
    if (focusedControl?.isConnected && !focusedControl.hidden && uiShadow?.activeElement !== focusedControl) focusedControl.focus({ preventScroll: true });
  }

  function removeInteractiveUi({ restoreHidden = false } = {}) {
    cancelPicker();
    clearGeneratedButtons();
    actionBar?.remove();
    actionBar = null;
    uiStatus = null;
    if (restoreHidden) restoreAllHidden();
    uiHost?.remove();
    uiHost = null;
    uiShadow = null;
  }

  function rectDistance(x, y, rect) {
    const dx = Math.max(rect.left - x, 0, x - rect.right);
    const dy = Math.max(rect.top - y, 0, y - rect.bottom);
    return Math.hypot(dx, dy);
  }

  function aimableTargets(includeIntro = false) {
    const targets = [...effects.keys()].filter(element => element.isConnected);
    generatedButtons.forEach(entry => { if (entry.button.isConnected && !entry.button.hidden) targets.push(entry.button); });
    return [...new Set(targets)].filter(element => includeIntro || ![...generatedButtons].some(entry => entry.button === element && performance.now() < entry.introUntil));
  }

  function setAimedTarget(target) {
    if (aimedTarget !== target) {
      effects.get(aimedTarget)?.removeAttribute('data-aiming');
      chaos?.clearAiming();
      aimedTarget = target;
      effects.get(target)?.setAttribute('data-aiming', '');
    }
    if (target) chaos?.setAiming(target.getBoundingClientRect());
  }

  function onDiscoveryPointerMove(event) {
    pointerPosition = { x: event.clientX, y: event.clientY };
    if (event.pointerType !== 'touch') cadence.pointer(performance.now());
    requestUpdate();
  }

  function updateAiming() {
    if (!chaosListenersActive || picker.active || config?.quiet) return setAimedTarget(null);
    const targets = aimableTargets();
    let target = targets.includes(focusTarget) ? focusTarget : null;
    if (!target && pointerPosition) {
      const { x, y } = pointerPosition;
      target = targets.includes(aimedTarget) && rectDistance(x, y, aimedTarget.getBoundingClientRect()) <= 112
        ? aimedTarget : targets.find(element => rectDistance(x, y, element.getBoundingClientRect()) <= 72);
    }
    setAimedTarget(target || null);
  }

  function onChaosFocusIn(event) {
    const path = event.composedPath();
    const target = aimableTargets(true).find(element => path.includes(element));
    focusTarget = target === autoFocusedButton ? null : target || null;
    requestUpdate();
  }

  function onChaosKeyIntent(event) {
    if (event.key !== 'Tab') return;
    autoFocusedButton = null;
  }

  function onChaosFocusOut() {
    focusTarget = null;
    requestUpdate();
  }

  function closeContainerFor(element) {
    if (!(element instanceof Element)) return null;
    return element.parentElement?.closest('dialog,[role="dialog"],[aria-modal="true"],.modal,.popup,.popover,.overlay,[class*="modal" i],[class*="popup" i],[class*="overlay" i]') || null;
  }

  function containerClosed(container) {
    if (!container?.isConnected) return true;
    const style = getComputedStyle(container);
    if (style.display === 'none' || style.visibility === 'hidden' || container.hidden ||
        (typeof container.checkVisibility === 'function' && !container.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }))) return true;
    return container instanceof HTMLDialogElement && !container.open;
  }

  function observeRealClose(element) {
    const chaosMode = config?.mode === 'highlight' && config.manualLevel === 3;
    if (!chaosMode || picker.active) return;
    const container = closeContainerFor(element);
    if (!container || container === element || containerClosed(container) || pendingCloseContainers.has(container)) return;
    pendingCloseContainers.add(container);
    const started = performance.now();
    const check = () => {
      closeCheckTimers.delete(timer);
      if (!chaosListenersActive || config?.quiet || picker.active) { pendingCloseContainers.delete(container); return; }
      if (containerClosed(container)) {
        pendingCloseContainers.delete(container);
        if (isTopFrame) {
          setUiStatus('閉じたことを確認しました。');
          chaos?.event('success');
          raiseInteractiveUi();
        }
        else sendFrameEvent({ kind: 'success' });
        return;
      }
      if (performance.now() - started < 1200) {
        timer = setTimeout(check, 100);
        closeCheckTimers.add(timer);
      } else pendingCloseContainers.delete(container);
    };
    let timer = setTimeout(check, 100);
    closeCheckTimers.add(timer);
  }

  function onPotentialClose(event) {
    const chaosMode = config?.mode === 'highlight' && config.manualLevel === 3;
    if (!chaosMode || picker.active || !event.isTrusted) return;
    if (event.type === 'keydown' && !['Enter', ' '].includes(event.key)) return;
    const path = event.composedPath();
    const tracked = [...effects.keys()].find(element => path.includes(element));
    const direct = event.target instanceof Element ? event.target.closest(KokodaDetector.ACTION) : null;
    const candidate = direct ? KokodaDetector.assess(direct) : null;
    const target = tracked || (candidate && KokodaDetector.shouldHighlight(candidate, 'highlight') ? direct : null);
    if (target && !ownElement(target)) observeRealClose(target);
  }

  function startChaos(configValue) {
    if (isTopFrame) chaos.start(configValue);
    if (chaosListenersActive) return;
    chaosListenersActive = true;
    document.addEventListener('focusin', onChaosFocusIn, true);
    document.addEventListener('focusout', onChaosFocusOut, true);
    document.addEventListener('click', onPotentialClose, true);
    document.addEventListener('keydown', onPotentialClose, true);
    document.addEventListener('keydown', onChaosKeyIntent, true);
  }

  function stopChaos() {
    if (isTopFrame) {
      chaos.stop();
      setAimedTarget(null);
      decorHost?.removeAttribute('data-quiet');
    }
    closeCheckTimers.forEach(clearTimeout);
    closeCheckTimers.clear();
    pendingCloseContainers.clear();
    focusTarget = null;
    pointerPosition = null;
    setAimedTarget(null);
    if (!chaosListenersActive) return;
    chaosListenersActive = false;
    document.removeEventListener('focusin', onChaosFocusIn, true);
    document.removeEventListener('focusout', onChaosFocusOut, true);
    document.removeEventListener('click', onPotentialClose, true);
    document.removeEventListener('keydown', onPotentialClose, true);
    document.removeEventListener('keydown', onChaosKeyIntent, true);
    autoFocusedButton = null;
  }

  function applyConfig(next) {
    if (!next || Number(next.revision) < appliedRevision) return;
    if (!next.topDocumentToken) return;
    if (next.frameDocumentToken && next.frameDocumentToken !== documentToken) return;
    if (isTopFrame && next.topDocumentToken !== documentToken) return;
    appliedRevision = Number(next.revision) || 0;
    if (config?.mode !== next.mode) cadence.reset();
    cadence.configure(next);
    config = next;

    const chaosActive = config.globalEnabled && config.mode === 'highlight' && config.manualLevel === 3;
    if (chaosActive) startChaos(config); else stopChaos();
    if (chaosActive) chaos?.setQuiet(config.quiet === true);
    decorHost?.toggleAttribute('data-quiet', chaosActive && config.quiet === true);

    if (!config.globalEnabled || config.mode === 'off') {
      stopDiscovery();
      removeInteractiveUi({ restoreHidden: true });
      return;
    }
    if (config.mode === 'excluded') {
      stopDiscovery();
      removeInteractiveUi();
      return;
    }
    startDiscovery();
    if (config.mode === 'highlight') {
      if (isTopFrame) createActionBar();
      const quietButton = actionBar?.querySelector('[data-action="quiet"]');
      if (quietButton) {
        quietButton.hidden = config.manualLevel !== 3;
        quietButton.setAttribute('aria-pressed', String(config.quiet === true));
        quietButton.textContent = config.quiet ? '演出を戻す' : '演出を静かにする';
      }
      requestUpdate();
      return;
    }
    removeInteractiveUi();
    requestUpdate();
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return false;
    if (message?.type === 'GET_DOCUMENT_INFO' && isTopFrame) {
      sendResponse({ documentToken, hostname: ['http:', 'https:'].includes(location.protocol) ? location.hostname : null });
      return false;
    }
    if (message?.type === 'APPLY_STATE') {
      applyConfig(message.config);
      sendResponse({ ok: true, revision: appliedRevision });
      return false;
    }
    if (message?.type === 'START_PICKER' && isTopFrame) {
      if (config?.mode === 'highlight' && message.documentToken === documentToken) startPicker();
      sendResponse({ ok: config?.mode === 'highlight' });
      return false;
    }
    if (message?.type === 'UNDO_MANUAL_HIDE' && isTopFrame) {
      sendResponse({ ok: undoManualHide() });
      return false;
    }
    if (message?.type === 'CHAOS_EVENT' && isTopFrame) {
      if (Number(message.revision) === appliedRevision && config?.mode === 'highlight' && config.manualLevel === 3) {
        chaos?.event(message.event?.kind, message.event || {});
      }
      sendResponse({ ok: true });
      return false;
    }
    return false;
  });

  async function announceReady(attempt = 0) {
    try {
      const initialConfig = await chrome.runtime.sendMessage({ type: 'FRAME_READY', documentToken, isTopFrame });
      if (!initialConfig) throw new Error('No initial state');
      applyConfig(initialConfig);
    } catch {
      // Stay inactive until the top-page state is known; retry brief worker-start races without flashing.
      if (attempt < 3 && document.isConnected !== false) {
        setTimeout(() => announceReady(attempt + 1), [150, 500, 1200][attempt]);
      }
    }
  }

  function sendFrameEvent(event) {
    void chrome.runtime.sendMessage({ type: 'CHAOS_FRAME_EVENT', documentToken,
      topDocumentToken: config?.topDocumentToken, revision: appliedRevision, event }).catch(() => {});
  }

  window.addEventListener('pagehide', () => {
    safetySuspended = true;
    suspendHiddenModals();
    stopChaos();
    stopDiscovery();
    removeInteractiveUi();
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    safetySuspended = false;
    restoreRangesBlockingModal();
    void announceReady();
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && !safetySuspended) restoreRangesBlockingModal();
  });

  void announceReady();
})();
