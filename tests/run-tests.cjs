// Dependency-free regression tests for settings, detection, manifest, and source invariants.
const { readFileSync, existsSync } = require('node:fs');
const { resolve } = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const root = resolve(__dirname, '..');
let count = 0;

function test(name, fn) {
  fn();
  count += 1;
  console.log(`PASS ${name}`);
}

class Element {
  constructor(tag = 'div', attrs = {}, text = '') {
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.textContent = text;
    this.children = [];
    this.parentElement = null;
    this.isConnected = true;
    this.tabIndex = -1;
    this.rect = { left: 500, top: 50, width: 20, height: 20, right: 520, bottom: 70 };
    this.computed = { cursor: 'auto', position: 'static', zIndex: 'auto' };
  }
  get childNodes() { return [...(this.textContent ? [{ nodeType: 3, nodeValue: this.textContent }] : []), ...this.children]; }
  get id() { return this.attrs.id || ''; }
  get className() { return this.attrs.class || ''; }
  get attributes() { return Object.entries(this.attrs).map(([name, value]) => ({ name, value })); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  setAttribute(name, value) { this.attrs[name] = value; }
  hasAttribute(name) { return name in this.attrs; }
  matches(selector) {
    return selector.split(',').some(part => {
      if (part === ':disabled') return this.hasAttribute('disabled');
      const match = part.match(/^([a-z]+)?(?:\[([\w-]+)(?:="([^"]+)")?\])?$/i);
      return match && (!match[1] || match[1].toUpperCase() === this.tagName) &&
        (!match[2] || (match[3] !== undefined ? this.getAttribute(match[2]) === match[3] : this.hasAttribute(match[2])));
    });
  }
  closest(selector) {
    for (let element = this; element; element = element.parentElement) if (element.matches(selector)) return element;
    return null;
  }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  append(...children) { children.forEach(child => { child.parentElement = this; this.children.push(child); }); }
  checkVisibility() { for (let element = this; element; element = element.parentElement) if (element.invisible) return false; return true; }
  getBoundingClientRect() { return this.rect; }
}

const context = vm.createContext({
  Element,
  URL,
  innerWidth: 1200,
  innerHeight: 900,
  getComputedStyle: element => element.computed,
  console
});
context.globalThis = context;
vm.runInContext(readFileSync(resolve(root, 'shared.js'), 'utf8'), context);
vm.runInContext(readFileSync(resolve(root, 'detector.js'), 'utf8'), context);
const shared = context.KokodaShared;
const detector = context.KokodaDetector;
const button = (attrs = {}, text = '×') => new Element('button', attrs, text);

test('detection cadence caps pointer/event floods, switches rates, and never catches up', () => {
  for (const base of [1, 2, 5, 10]) for (const moving of [0, 2, 4, 8, 16]) {
    for (const pointer of [false, true]) {
      const clock = new shared.DetectionCadence();
      clock.configure({ detectionRate: base, pointerDetectionRate: moving });
      const times = [];
      for (let now = 0; now < 2000; now++) {
        if (pointer) clock.pointer(now);
        if (clock.take(now)) times.push(now);
        assert.ok(clock.delay(now) > 0);
      }
      const hz = pointer && moving ? moving : base;
      assert.ok(times.length <= hz * 2 && times.length >= hz * 2 - 1);
      for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 1000 / hz);
      assert.equal(clock.take(10000), true);
      assert.equal(clock.take(10000), false);
    }
  }
  const clock = new shared.DetectionCadence();
  clock.configure({ detectionRate: 10, pointerDetectionRate: 2 });
  clock.pointer(0);
  assert.equal(clock.rate(199), 2);
  assert.equal(clock.rate(200), 10);
  clock.configure({ detectionRate: 1, pointerDetectionRate: 0 });
  assert.equal(clock.rate(100), 1);
  clock.reset();
  assert.equal(clock.take(0), true);
});

test('detection preferences migrate without changing OFF or accepting non-enum values', () => {
  for (const bad of [-1, 3, 60, '2', null, true, NaN, Infinity]) {
    assert.equal(shared.validDetectionRate(bad), false);
    assert.equal(shared.validPointerDetectionRate(bad), false);
    const result = shared.normalizeSettings({ enabled: false, settingsVersion: 4, detectionRate: bad, pointerDetectionRate: bad });
    assert.equal(result.enabled, false);
    assert.equal(result.detectionRate, 10);
    assert.equal(result.pointerDetectionRate, 16);
  }
  const result = shared.normalizeSettings({ detectionRate: 1, pointerDetectionRate: 0 });
  assert.equal(result.pointerDetectionRate, 0);
  assert.equal(JSON.stringify(shared.normalizeSettings(result)), JSON.stringify(result));
});

test('Manifest V3 uses action click, service worker, options page, and required permissions', () => {
  const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json')));
  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.version, '1.0.1');
  assert.equal(manifest.action.default_popup, undefined);
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.options_page, 'options.html');
  assert.deepEqual(manifest.permissions.sort(), ['contextMenus', 'storage']);
});

test('all manifest files and icons exist', () => {
  const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json')));
  const paths = [manifest.background.service_worker, manifest.options_page,
    ...manifest.content_scripts[0].js, ...manifest.content_scripts[0].css,
    ...Object.values(manifest.icons)];
  paths.forEach(path => assert.ok(existsSync(resolve(root, path)), path));
});

test('guide resources are private and have no page-visible URL', () => {
  const manifest = JSON.parse(readFileSync(resolve(root, 'manifest.json')));
  assert.equal(manifest.web_accessible_resources, undefined);
  for (const file of manifest.content_scripts.flatMap(entry => [...entry.js, ...entry.css])) {
    const source = readFileSync(resolve(root, file), 'utf8');
    assert.doesNotMatch(source, /chrome-extension:|runtime\.getURL/i, file);
    if (file.endsWith('.css') || file === 'shadow-styles.js') {
      assert.doesNotMatch(source, /@import\b|\burl\s*\(/i, file);
    }
  }
});

test('labelled child span or image contributes close evidence to its clickable parent', () => {
  const parent = button({}, '');
  parent.append(new Element('span', { 'aria-label': 'Close' }));
  assert.ok(detector.assess(parent));
  const imageButton = button({}, '');
  imageButton.append(new Element('img', { alt: '×' }));
  assert.ok(detector.assess(imageButton));
});

test('hidden and private descendant labels cannot turn an Open button into Close', () => {
  for (const attrs of [{ hidden: '' }, { inert: '' }, { 'aria-hidden': 'true' }, { contenteditable: 'true' }]) {
    const parent = button({ 'aria-label': 'Open' }, 'Open');
    parent.append(new Element('span', { ...attrs, 'aria-label': 'Close' }, 'Close'));
    assert.equal(detector.evidence(parent, true).named, false);
    assert.equal(detector.evidence(parent, true).text, 'Open');
    assert.equal(detector.assess(parent), null);
  }
  for (const tag of ['input', 'textarea', 'select', 'script', 'style']) {
    const parent = button({ 'aria-label': 'Open' }, 'Open');
    parent.append(new Element(tag, { title: 'Close' }, 'Close'));
    assert.equal(detector.assess(parent), null, tag);
  }
  for (const computed of [{ display: 'none' }, { opacity: '0' }, { visibility: 'hidden' }]) {
    const parent = button({ 'aria-label': 'Open' }, 'Open');
    const child = new Element('span', { title: 'Close' }, 'Close');
    Object.assign(child.computed, computed);
    parent.append(child);
    assert.equal(detector.assess(parent), null, JSON.stringify(computed));
  }
  const hiddenText = button({}, '');
  hiddenText.append(new Element('span', { hidden: '' }, 'Close'));
  assert.equal(detector.assess(hiddenText), null);
});

test('descendant evidence fails closed at the node bound without reading later nodes', () => {
  const bounded = button({}, '');
  for (let index = 0; index < 30; index++) bounded.append(new Element('span'));
  bounded.append(new Element('span', { title: 'Close' }));
  assert.equal(detector.evidence(bounded).named, true, 'root and 31 children fit the 32-node budget');
  const poison = new Element('span', { title: 'Close' });
  Object.defineProperty(poison, 'nodeType', { get() { throw new Error('read beyond node budget'); } });
  bounded.append(poison);
  const proof = detector.evidence(bounded);
  assert.equal(proof.named, false, 'partial descendant evidence is discarded after exceeding the budget');
  assert.equal(proof.text, '');
  assert.equal(detector.assess(bounded), null);
  const tooLong = button({}, '');
  tooLong.append(new Element('span', { title: 'Close' }, 'a'.repeat(101)));
  assert.equal(detector.evidence(tooLong).named, false, 'oversized descendant label fails closed');
});

test('inherited aria-disabled prevents highlighting otherwise valid close controls', () => {
  const group = new Element('div', { 'aria-disabled': 'true' });
  const close = button({ 'aria-label': 'Close' });
  group.append(close);
  assert.equal(detector.assess(close), null);
  group.setAttribute('aria-disabled', 'false');
  assert.ok(detector.assess(close));
});

test('input live values are never read while static action labels remain supported', () => {
  for (const type of ['password', 'text', 'email', 'hidden', 'button', 'submit']) {
    const field = new Element('input', { type, value: '閉じる' });
    Object.defineProperty(field, 'value', { get() { throw new Error('live input value was read'); } });
    assert.equal(!!detector.assess(field), ['button', 'submit'].includes(type), type);
    const parent = button({ 'aria-label': 'Open' }, 'Open');
    parent.append(field);
    assert.equal(detector.assess(parent), null, `nested ${type}`);
  }
});

test('a button role never makes a non-action input eligible for label inspection', () => {
  for (const type of ['text', 'password', 'email', 'hidden', 'search', undefined]) {
    const field = new Element('input', { type, role: 'button', 'aria-label': 'Close', value: 'Close' });
    const getAttribute = field.getAttribute.bind(field);
    field.getAttribute = name => {
      assert.notEqual(name, 'value', 'a field value attribute was read');
      return getAttribute(name);
    };
    assert.equal(detector.evidence(field).text, '');
    assert.equal(detector.assess(field), null);
  }
});

test('legacy enabled false and level migrate once into v5 settings with chaos defaults', () => {
  const migrated = shared.normalizeSettings({ enabled: false, level: 2, settingsVersion: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(migrated)), {
    enabled: false, manualLevel: 2, commentsEnabled: true, barrageAmount: 96, barrageMode: 'burst', detectionRate: 10, pointerDetectionRate: 16, excludedHosts: [], settingsVersion: 5
  });
  assert.equal('level' in migrated, false);
});

test('new users default to global ON and manual LEVEL 3', () => {
  const settings = shared.normalizeSettings({});
  assert.equal(settings.enabled, true);
  assert.equal(settings.manualLevel, 3);
  assert.equal(settings.commentsEnabled, true);
  assert.equal(settings.barrageAmount, 96);
  assert.equal(settings.barrageMode, 'burst');
});

test('amount migration preserves presets, disabled state and custom zero exactly once', () => {
  for (const [preset, amount] of Object.entries({ low: 24, medium: 96, festival: 180 })) {
    const result = shared.normalizeSettings({ enabled: false, barrageDensity: preset, settingsVersion: 3 });
    assert.equal(result.barrageAmount, amount);
    assert.equal(result.enabled, false);
    assert.equal('barrageDensity' in result, false);
    assert.equal(JSON.stringify(shared.normalizeSettings(result)), JSON.stringify(result));
  }
  assert.equal(shared.normalizeSettings({ barrageAmount: 0, barrageDensity: 'festival' }).barrageAmount, 0);
  assert.equal(shared.normalizeSettings({ barrageDensity: '__proto__' }).barrageAmount, 96);
  for (const invalid of [-1, 181, 1.5, NaN, Infinity, '24', null, true]) assert.equal(shared.validBarrageAmount(invalid), false);
});

test('every supported amount has bounded monotonic budgets and preserves preset rates', () => {
  let previous = shared.barrageBudget(0);
  assert.ok(Object.values(previous).every(value => value === 0));
  for (let amount = 1; amount <= 180; amount++) {
    const budget = shared.barrageBudget(amount);
    assert.equal(budget.peakMaximum, amount);
    assert.ok(budget.maximum <= amount && budget.peakPerSecond <= amount && budget.burst <= amount);
    for (const key of Object.keys(budget)) assert.ok(budget[key] >= previous[key], key);
    previous = budget;
  }
  for (const [amount, rate, peakRate, burst] of [[24, 2, 12, 6], [96, 6, 48, 24], [180, 12, 90, 48]]) {
    const budget = shared.barrageBudget(amount);
    assert.equal(budget.perSecond, rate); assert.equal(budget.peakPerSecond, peakRate); assert.equal(budget.burst, burst);
  }
});

test('hostnames are exact, normalized, and file URLs are not registrable', () => {
  assert.equal(shared.hostnameFromUrl('https://Sub.Example.com/path?q=1'), 'sub.example.com');
  assert.equal(shared.hostnameFromUrl('file:///C:/test.html'), null);
  assert.notEqual(shared.hostnameFromUrl('https://a.example.com'), shared.hostnameFromUrl('https://example.com'));
});

test('state priority is global OFF, then manual highlight, then site exclusion, then normal', () => {
  const enabled = shared.normalizeSettings({ excludedHosts: ['example.com'] });
  assert.equal(shared.modeFor({ ...enabled, enabled: false }, 'example.com', true), 'off');
  assert.equal(shared.modeFor(enabled, 'example.com', true), 'highlight');
  assert.equal(shared.modeFor(enabled, 'example.com', false), 'excluded');
  assert.equal(shared.modeFor(enabled, 'other.example', false), 'normal');
});

test('all supported close glyph buttons are candidates', () => {
  for (const glyph of ['×', '✕', '✖', '✗', '✘', '⨯', '╳']) assert.ok(detector.assess(button({}, glyph)));
});

test('x.com-style ASCII X brand controls are excluded', () => {
  assert.equal(detector.assess(button({ 'aria-label': 'X' }, 'X')), null);
  assert.equal(detector.assess(new Element('a', { href: 'https://x.com/', 'aria-label': 'X' }, 'X')), null);
  assert.equal(detector.assess(new Element('div', { role: 'button' }, 'x')), null);
});

test('ASCII X remains valid with explicit close evidence', () => {
  assert.ok(detector.assess(button({ 'aria-label': 'Close' }, 'X')));
  assert.ok(detector.assess(button({ class: 'modal-close' }, 'x')));
});

test('aria, title, data, camelCase class, id, and Japanese evidence work', () => {
  for (const element of [
    button({ 'aria-label': 'Close' }, '⊗'), button({ title: 'Close window' }, ''),
    button({ 'data-action': 'dismiss' }, ''), button({ class: 'modalClose' }, ''),
    button({ id: 'close-button' }, ''), button({}, '閉じる')
  ]) assert.ok(detector.assess(element));
});

test('tiny faint button remains eligible', () => {
  const element = button();
  element.rect.width = element.rect.height = 7;
  assert.ok(detector.assess(element));
});

test('ordinary text, standalone span, disclose, and enclosure are excluded', () => {
  assert.equal(detector.assess(new Element('p', {}, 'A × B')), null);
  assert.equal(detector.assess(button({}, 'A × B を計算する')), null);
  assert.equal(detector.assess(new Element('span', {}, '×')), null);
  assert.equal(detector.assess(button({ class: 'disclose' }, 'disclose information')), null);
  assert.equal(detector.assess(button({ id: 'enclosure' }, '')), null);
});

test('normal mode requires modal/dialog/popup/ad-like context', () => {
  const freeStanding = detector.assess(button());
  assert.equal(detector.shouldHighlight(freeStanding, 'normal'), false);
  assert.equal(detector.shouldHighlight(freeStanding, 'highlight'), true);
  const modal = new Element('div', { class: 'modal' });
  const close = button();
  modal.append(close);
  const contextual = detector.assess(close);
  assert.equal(detector.shouldHighlight(contextual, 'normal'), true);
});

test('hidden, disabled, invisible ancestor, and offscreen candidates are excluded', () => {
  assert.equal(detector.assess(button({ hidden: '' })), null);
  assert.equal(detector.assess(button({ disabled: '' })), null);
  const element = button();
  const parent = new Element();
  parent.invisible = true;
  parent.append(element);
  assert.equal(detector.assess(element), null);
  const offscreen = button();
  offscreen.rect.left = 1400;
  assert.equal(detector.assess(offscreen), null);
});

test('decorations stay click-through while interactive UI accepts pointer input', () => {
  const sandbox = { CSSStyleSheet: class { replaceSync(css) { this.text = css; } } };
  vm.runInNewContext(readFileSync(resolve(root, 'shadow-styles.js'), 'utf8'), sandbox);
  const styleFor = kind => {
    const shadow = {};
    sandbox.KokodaStyles.apply(shadow, kind);
    return shadow.adoptedStyleSheets[0].text;
  };
  const decorations = styleFor('guide');
  const host = readFileSync(resolve(root, 'host.css'), 'utf8');
  const ui = styleFor('toolbar');
  assert.match(decorations, /\.beacon, \.beacon \*[^}]+pointer-events: none !important/s);
  assert.match(host, /kokoda-finder-overlay[^}]+pointer-events: none !important/s);
  assert.match(ui, /\.action-bar,[\s\S]*pointer-events: auto/);
  assert.match(decorations, /prefers-reduced-motion/);
});

test('manual hiding is reversible without writing the style attribute', () => {
  const source = readFileSync(resolve(root, 'content.js'), 'utf8');
  assert.match(source, /setAttribute\('data-kokoda-cbf-hidden', token\)/);
  assert.match(source, /removeAttribute\('data-kokoda-cbf-hidden'\)/);
  assert.doesNotMatch(source, /setAttribute\(['"]style/);
  assert.doesNotMatch(source, /\.remove\(\).*target/);
});

test('service worker uses session state, direct action click, and all required context menus', () => {
  const source = readFileSync(resolve(root, 'background.js'), 'utf8');
  assert.match(source, /chrome\.storage\.session/);
  assert.match(source, /chrome\.action\.onClicked/);
  for (const label of ['×を作る', '直前に隠した範囲を戻す', 'このサイトで自動表示しない', '拡張全体を有効にする', '設定']) {
    assert.ok(source.includes(label), label);
  }
});

test('options HTML uses external scripts without inline handlers', () => {
  for (const filename of ['options.html']) {
    const html = readFileSync(resolve(root, filename), 'utf8');
    assert.ok(!/<script(?![^>]*src=)/i.test(html));
    assert.ok(!/\son\w+=/i.test(html));
  }
});

test('chaos mode is isolated to manual LEVEL 3 and has bounded cleanup-aware rendering', () => {
  const content = readFileSync(resolve(root, 'content.js'), 'utf8');
  const chaos = readFileSync(resolve(root, 'chaos.js'), 'utf8');
  assert.match(content, /config\.mode === 'highlight' && config\.manualLevel === 3/);
  assert.match(chaos, /prefers-reduced-motion: reduce/);
  assert.match(chaos, /clearTimers\(\)/);
  assert.match(chaos, /document\.hidden/);
});

test('editable and password inputs are ignored; bounded labels do not traverse arbitrarily large trees', () => {
  for (const type of ['password', 'text', 'email', 'hidden']) {
    const field = new Element('input', { type, value: '×', 'aria-label': 'Close' });
    field.tabIndex = 0;
    assert.equal(detector.evidence(field).text, '');
    assert.equal(detector.assess(field), null);
  }
  const editor = new Element('div', { contenteditable: 'true' }, '×');
  editor.computed.cursor = 'pointer';
  assert.equal(detector.assess(editor), null);
  const many = button({}, '');
  for (let index = 0; index < 50; index++) many.append(new Element('span', {}, index === 49 ? '×' : ''));
  assert.equal(detector.assess(many), null);
  assert.ok(detector.assess(new Element('input', { type: 'button', value: '閉じる' })));
});

test('hostname storage rejects paths, credentials, query strings and ports; IDNs normalize to ASCII', () => {
  for (const host of ['example.com?a=b', 'example.com#x', 'user@example.com', 'example.com:80', 'example.com:', 'bad..host', '-bad.example']) assert.equal(shared.normalizeHostname(host), null, host);
  assert.equal(shared.normalizeHostname('例え.jp'), 'xn--r8jz45g.jp');
  assert.equal(shared.normalizeHostname('[::1]'), '[::1]');
});

console.log(`\n${count} tests passed.`);
