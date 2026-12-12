(() => {
  'use strict';
  const names = { common: 'よくある広告セット', modal: '極小×のモーダル', full: '全面クリック吸収', drop: 'スクロールで降り直す', mixed: '全部のせ' };
  const state = { scenario: 'common', adClicks: 0, articleClicks: 0, resets: 0 };
  const ads = new Map();
  let scrollFrame = 0;
  const $ = id => document.getElementById(id);
  function write(id, value) { const text = String(value); if ($(id).textContent !== text) $(id).textContent = text; }
  function notice(text) { write('lab-notice', text); }
  function renderStats() {
    write('scenario-name', names[state.scenario]);
    write('ad-clicks', state.adClicks); write('article-clicks', state.articleClicks); write('drop-resets', state.resets);
    const connected = [...ads.values()].filter(el => el.isConnected);
    const hidden = connected.filter(el => getComputedStyle(el).display === 'none').length;
    write('ad-state', `広告DOM ${connected.length} / 非表示 ${hidden} / 表示対象 ${connected.length - hidden}`);
  }
  function dismissAds() {
    cancelAnimationFrame(scrollFrame); scrollFrame = 0;
    ads.forEach(el => el.remove()); ads.clear(); renderStats();
  }
  function ad(id, className, html, parent = document.body) {
    const el = document.createElement('div');
    el.id = id; el.className = `mock-ad ${className}`; el.innerHTML = html;
    el.addEventListener('click', event => {
      event.preventDefault(); event.stopPropagation();
      state.adClicks++; notice('模擬広告がクリックを吸収しました。外部には移動しません。'); renderStats();
    });
    parent.append(el); ads.set(id, el); return el;
  }
  function closeButton(adRoot, mount = adRoot) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'native-close';
    button.textContent = '×'; button.setAttribute('aria-label', '閉じる');
    button.addEventListener('click', event => { event.stopPropagation(); adRoot.remove(); notice('広告本来の×で閉じました。'); renderStats(); });
    mount.append(button);
  }
  function common() {
    closeButton(ad('lab-inline', 'inline-ad', '<span class="ad-label">FICTIONAL AD / INLINE</span><h4>集中力、定期便。</h4><p>この記事の続きを読みたいあなたへ。<br>続きを邪魔する広告をお届けします。</p><span class="fake-cta">気になる（模擬クリック）</span>', $('inline-slot')));
    closeButton(ad('lab-sticky', 'sticky-ad', '<span class="ad-label">FICTIONAL AD / STICKY</span><h4>画面下、いただきました。</h4><p>スクロールしても、ずっと一緒。</p><span class="fake-cta">詳しく見る</span>'));
    closeButton(ad('lab-toast', 'toast-ad popup', '<span class="ad-label">FICTIONAL AD / POPUP</span><h4>今だけ。<br>今すぐ。<br>ここを見て。</h4><p>右下から失礼します。<br>架空のおすすめ商品です。</p><span class="fake-cta">広告をクリック</span>'));
  }
  function modal() {
    const el = ad('lab-modal', 'modal-ad modal', '<div class="modal-card"><span class="ad-label">FICTIONAL AD / MODAL</span><h4>読む前に、<br>ひとつお知らせ。</h4><p>右上に、ものすごく小さい×があります。<br>生成×で消すなら、暗い背景ごと選択してください。</p><span class="fake-cta">今だけのチャンス</span></div>');
    closeButton(el, el.firstElementChild);
  }
  function full() {
    const el = ad('lab-full', 'full-ad', '<div class="full-card"><span class="ad-label">FICTIONAL AD / FULLSCREEN CLICK TRAP</span><span class="big-number">100%</span><h4>クリック、<br>全部いただきます。</h4><p>文字の外の透明部分も広告です。閉じるボタンはありません。<br>拡張の「×を作る」で画面の余白を選択してください。</p><span class="fake-cta">どこを押しても、模擬広告クリック。</span></div>');
    el.tabIndex = 0; el.setAttribute('role', 'button'); el.setAttribute('aria-label', '全面を覆う模擬広告');
    el.addEventListener('keydown', event => { if (['Enter', ' '].includes(event.key)) { event.preventDefault(); el.click(); } });
  }
  function drop() {
    ad('lab-drop', 'drop-ad', '<span class="ad-label">FICTIONAL AD / SCROLL RESET</span><h4>スクロールしましたね？<br>では、もう一度登場します。</h4><p>同じDOMのアニメーションを毎回リセット。×はありません。<br>拡張で広告全体を隠したあと、もう一度スクロールしてみてください。</p>');
  }
  function loadScenario(name) {
    if (!names[name]) return;
    dismissAds(); state.scenario = name; state.adClicks = 0; state.articleClicks = 0; state.resets = 0;
    if (name === 'common' || name === 'mixed') common();
    if (name === 'modal') modal();
    if (name === 'drop' || name === 'mixed') drop();
    if (name === 'full' || name === 'mixed') full();
    document.querySelectorAll('[data-scenario]').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.scenario === name)));
    notice('準備できました。拡張で「×を作る」を試してください。'); renderStats();
  }
  document.querySelectorAll('[data-scenario]').forEach(button => button.addEventListener('click', () => loadScenario(button.dataset.scenario)));
  document.querySelectorAll('[data-article-click]').forEach(button => button.addEventListener('click', () => { state.articleClicks++; notice('本文へクリックが届きました。'); renderStats(); }));
  $('reset-lab').addEventListener('click', () => loadScenario(state.scenario));
  $('emergency').addEventListener('click', () => { dismissAds(); notice('サイト側で模擬広告をすべて撤去しました。'); });
  // Bubble phase: the extension gets first refusal when Esc cancels its selection mode.
  document.addEventListener('keydown', event => { if (event.key === 'Escape' && !event.defaultPrevented) { dismissAds(); notice('Escで模擬広告を撤去しました。'); } });
  window.addEventListener('scroll', () => {
    if (scrollFrame || !ads.get('lab-drop')?.isConnected) return;
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = 0;
      const el = ads.get('lab-drop'); if (!el?.isConnected) return;
      // Deliberately keep running even while extension CSS hides it. Never remove its attributes or replace the node.
      el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
      state.resets++; renderStats();
    });
  }, { passive: true });
  // Read computed display only: telemetry does not depend on extension-private attributes.
  setInterval(renderStats, 250);
  loadScenario(new URLSearchParams(location.search).get('scenario') || 'common');
})();
