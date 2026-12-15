(() => {
  'use strict';
  if (globalThis.KokodaChaos) return;

  // Keep the words and their meaning together. Only these named lines can be badges.
  function phrases(main, sub, badges) {
    const titles = Object.keys(badges);
    return { main, sub, badges, titles, all: [...main, ...sub, ...titles] };
  }

  const COMMON = phrases(
    ['ここだああああ', '見つかってますよ', 'そこです！！', '全員注目！！', 'ここ👇', '発見しました👀', '逃がさないぞ×', 'こちらが出口です🚪', '視線をこちらへ！！', '閉じるチャンス到来', '出口、確保！', '全力で指差し中👉'],
    ['ここまで案内する必要ある？', 'いやもう分かったわ', '見える！見えるぞ！', '×さん出番です', '大注目の小さな×'],
    { '本日の主役：×': 'clean', 'いたぞおおおお！！': 'hero', '主役のお出ましだ！': 'clean', '圧倒的ご案内': 'hero' }
  );
  const TINY = phrases(
    ['押させる気ある！？', 'ミクロの世界からこんにちは🔬', 'そこに×があるんです'],
    ['ちっさｗｗｗ', '米粒サイズ', '拡大鏡いるやつ'],
    { '小さすぎて逆に目立つ': 'clean', '豆粒、発見！': 'hero' }
  );
  const EDGE = phrases(
    ['端に隠れるな！', '画面の端までご案内👉'], ['そこにいたのか', '隅っこで何してる'],
    { '端っこの主役': 'clean', 'すみっこ発見隊': 'hero' }
  );
  const MANY = phrases(
    ['閉じる場所、豊作です', 'こっちにもいた👀'], ['まだいるぞｗ', '選び放題じゃん'],
    { '×祭り開催中！': 'clean', '×の大集合！': 'hero' }
  );
  const CREATED = phrases(
    ['閉じるボタン、現地調達', '大きな×をお届け！', '出口を増設しました'],
    ['DIY ×', '自分で用意するスタイル', '本日開店！閉じるボタン'],
    { 'ないなら作る。': 'clean', '特製×、できました🛠️': 'hero' }
  );
  const SUCCESS = phrases(
    ['消えた！！', '任務完了', '閉幕！！', '拍手ーーーー！！'],
    ['888888888888', 'お見事', 'お疲れさまでした！', '8888888888888888'],
    { 'ナイスクリック👏': 'cheer', '大勝利🎉': 'cheer' }
  );
  const UNDO = phrases(
    ['おかえり', 'ただいま！'], ['戻せるの大事', 'もう一度こんにちは'],
    { 'アンコール👏': 'clean', '復活した！': 'hero' }
  );
  function withCommon(words) {
    return words === COMMON ? words : phrases([...words.main, ...COMMON.main],
      [...words.sub, ...COMMON.sub], { ...words.badges, ...COMMON.badges });
  }

  const CAPTIONS = ['ここ!!', '閉じる!!', 'ここだ!!', '押せ!!', 'ここ👇', '注目👀', '発見!!', 'これだ!!', '出口!!', 'ココです!', '狙い目!!', 'こちら👉'];
  const COURTESY = ['どうぞ🫲', 'ここ👇', 'お任せします🫲', 'そっと、どうぞ。', 'あとはお好きに👌', 'こちらです👉'];
  // An event's initial comments are added in slices, not in one frame (one large batch caused a long frame).
  const BURST_SLICES = 4;
  const MULTIPLE = withCommon(MANY);
  const BURST_SLICE_MS = 100;
  const captionRandom = createRandom(Number(globalThis.__KOKODA_TEST_SEED__));
  function captionSet() {
    const pool = [...CAPTIONS];
    return Array.from({ length: 4 }, () => ({
      text: pool.splice(Math.floor(captionRandom() * pool.length), 1)[0],
      x: 52 + Math.floor(captionRandom() * 40),
      y: 74 + Math.floor(captionRandom() * 46),
      tilt: -16 + Math.floor(captionRandom() * 33)
    }));
  }

  function createRandom(seedValue) {
    if (!Number.isFinite(seedValue)) return Math.random;
    let seed = Number(seedValue) >>> 0;
    return () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
  }

  class ChaosController {
    constructor() {
      this.host = null;
      this.shadow = null;
      this.layer = null;
      this.active = false;
      this.quiet = false;
      this.selecting = false;
      this.hidden = document.hidden;
      this.settings = { commentsEnabled: true, barrageAmount: 96, barrageMode: 'burst' };
      this.limits = KokodaShared.barrageBudget(this.settings.barrageAmount);
      this.targets = [];
      this.seen = new WeakSet();
      this.recent = [];
      this.comments = new Set();
      this.lanes = [];
      this.protectedBands = [];
      this.rowEnds = new Map();
      this.depthBalance = 0;
      this.frontSlot = 0;
      this.sliceTimers = new Set();
      this.waveTimers = new Map();
      this.timers = new Set();
      this.reserved = 0;
      this.interval = 0;
      this.burstUntil = 0;
      this.peakUntil = 0;
      this.peakWords = COMMON;
      this.lastFoundBurst = 0;
      this.session = 0;
      this.emissions = [];
      this.aimRect = null;
      this.random = createRandom(Number(globalThis.__KOKODA_TEST_SEED__));
      this.motion = matchMedia('(prefers-reduced-motion: reduce)');
      this.motionListener = () => this.syncMotion();
      this.visibilityListener = () => this.syncVisibility();
      this.resizeListener = () => {
        this.rowEnds.clear();
        this.lanes = [];
        this.clearAiming();
      };
    }

    createHost() {
      if (this.host?.isConnected) return;
      this.host = document.createElement('kokoda-finder-chaos');
      this.host.setAttribute('aria-hidden', 'true');
      this.shadow = this.host.attachShadow({ mode: 'open' });
      KokodaStyles.apply(this.shadow, 'chaos');
      this.layer = document.createElement('div');
      this.layer.className = 'chaos-layer';
      this.protectedArea = '';
      this.protectedBands = [];
      this.accents = document.createElement('div');
      this.accents.className = 'accents';
      this.layer.append(this.accents);
      this.shadow.append(this.layer);
      document.documentElement.append(this.host);
      this.layer.addEventListener('animationend', event => {
        if (this.waveTimers.has(event.target)) this.removeWave(event.target);
      });
    }

    raise() {
      // The chaos layer stays outside the top layer so it never covers the interactive toolbar.
    }

    start(settings = {}) {
      this.setSettings(settings);
      if (this.active) {
        this.refreshStream();
        return;
      }
      this.active = true;
      this.hidden = document.hidden;
      this.session += 1;
      this.quiet = false;
      this.selecting = false;
      this.seen = new WeakSet();
      this.lastFoundBurst = 0;
      this.burstUntil = 0;
      this.peakUntil = 0;
      this.peakWords = COMMON;
      this.createHost();
      document.addEventListener('visibilitychange', this.visibilityListener);
      window.addEventListener('resize', this.resizeListener);
      this.motion.addEventListener?.('change', this.motionListener);
      if (!this.motion.matches && !this.hidden) this.showHeadline('捜索開始……', 'search');
      this.refreshStream();
    }

    stop() {
      if (!this.active && !this.host) return;
      this.active = false;
      this.session += 1;
      this.stopStream();
      this.clearTimers();
      this.clearComments();
      this.host?.remove();
      this.host = null;
      this.shadow = null;
      this.layer = null;
      this.accents = null;
      this.targets = [];
      this.seen = new WeakSet();
      this.recent = [];
      this.emissions = [];
      this.aimRect = null;
      document.removeEventListener('visibilitychange', this.visibilityListener);
      window.removeEventListener('resize', this.resizeListener);
      this.motion.removeEventListener?.('change', this.motionListener);
    }

    setSettings(settings = {}) {
      const amount = ('barrageAmount' in settings || 'barrageDensity' in settings)
        ? KokodaShared.barrageAmount(settings) : this.settings.barrageAmount;
      if (amount !== this.settings.barrageAmount) {
        this.peakUntil = 0;
        this.limits = KokodaShared.barrageBudget(amount);
        this.cancelSlices();
      }
      this.settings = { ...this.settings, ...settings, barrageAmount: amount };
      if (!this.settings.commentsEnabled) this.clearComments();
      const maximum = this.budget().maximum;
      while (this.comments.size > maximum) this.removeComment(this.comments.values().next().value);
      const confetti = [...(this.layer?.querySelectorAll('.confetti') || [])];
      confetti.slice(this.density().confetti).forEach(node => node.remove());
      this.refreshStream();
    }

    setQuiet(quiet) {
      this.quiet = quiet === true;
      this.host?.toggleAttribute('data-quiet', this.quiet);
      if (this.quiet) {
        this.stopStream();
        this.clearTimers();
        this.clearComments();
        this.clearAiming();
        this.layer?.querySelectorAll('.headline,.confetti').forEach(node => node.remove());
      } else {
        this.refreshStream();
      }
    }

    setSelecting(selecting) {
      this.selecting = selecting === true;
      this.host?.toggleAttribute('data-selecting', this.selecting);
      if (this.selecting) {
        this.stopStream();
        this.clearTimers();
        this.clearComments();
        this.clearAiming();
        this.layer?.querySelectorAll('.headline,.confetti').forEach(node => node.remove());
      } else {
        this.refreshStream();
      }
    }

    canMove() {
      return this.active && !this.quiet && !this.selecting && !this.hidden && !this.motion.matches;
    }

    updateTargets(targets) {
      if (!this.active) return false;
      this.targets = targets.filter(item => item?.element?.isConnected);
      const fresh = this.targets.filter(item => !item.generated && !this.seen.has(item.element));
      fresh.forEach(item => this.seen.add(item.element));
      if (fresh.length && Date.now() - this.lastFoundBurst >= 5000) {
        this.lastFoundBurst = Date.now();
        const details = {
          tiny: fresh.some(item => item.tiny),
          edge: fresh.some(item => item.edge),
          many: this.targets.length > 1
        };
        this.event('found', details);
        this.refreshStream();
        return true;
      }
      this.refreshStream();
      return false;
    }

    density() {
      return this.limits;
    }

    budget() {
      const density = this.density();
      return Date.now() < this.peakUntil
        ? { maximum: density.peakMaximum, perSecond: density.peakPerSecond }
        : density;
    }

    event(kind, details = {}) {
      if (!this.canMove()) return;
      const words = kind === 'created' ? CREATED : kind === 'success' ? SUCCESS : kind === 'undo' ? UNDO
        : details.tiny ? TINY : details.edge ? EDGE : details.many ? MANY : COMMON;
      if (!['found', 'created', 'success', 'undo', 'iframe-found'].includes(kind)) return;
      this.peakWords = withCommon(words);
      this.peakUntil = Date.now() + (kind === 'undo' ? 2000 : 4500);
      this.burstUntil = Math.max(this.burstUntil, Date.now() + (kind === 'found' ? 10000 : 7000));
      if (kind !== 'iframe-found') this.showHeadline(this.pick(words.all), kind);
      const density = this.density();
      this.queueBurst(words, kind === 'undo' ? Math.ceil(density.burst / 2) : density.burst);
      if (kind === 'success') this.confetti();
      this.refreshStream();
    }

    protectTargets(displayed) {
      if (!this.layer) return;
      // Reuse the displayed candidates' geometry. Merge touching cutouts so
      // overlapping buttons cannot cancel each other under the even-odd fill rule.
      const boxes = [];
      for (const { rect } of displayed) {
        const box = { l: Math.floor(rect.left) - 12, r: Math.ceil(rect.right) + 12,
          t: Math.floor(rect.top) - 12, b: Math.ceil(rect.bottom) + 12 };
        for (let i = boxes.length - 1; i >= 0; i--) {
          const other = boxes[i];
          if (box.l > other.r || box.r < other.l || box.t > other.b || box.b < other.t) continue;
          box.l = Math.min(box.l, other.l);
          box.r = Math.max(box.r, other.r);
          box.t = Math.min(box.t, other.t);
          box.b = Math.max(box.b, other.b);
          boxes.splice(i, 1);
          i = boxes.length;
        }
        boxes.push(box);
      }
      const path = boxes.length ? 'M0 0H' + innerWidth + 'V' + innerHeight + 'H0Z' +
        boxes.map(({ l, r, t, b }) => 'M' + l + ' ' + t + 'H' + r + 'V' + b + 'H' + l + 'Z').join('') : '';
      if (path === this.protectedArea) return;
      this.protectedArea = path;
      // Never punch a hole in a moving comment. Only the short headline and
      // confetti use the cutout. Route entire text rows around the targets.
      this.accents.style.clipPath = path ? 'path(evenodd, "' + path + '")' : '';
      const bands = displayed.map(({ rect }) => [Math.floor(rect.top) - 12, Math.ceil(rect.bottom) + 12]);
      if (bands.length === this.protectedBands.length &&
          bands.every(([t, b], i) => t === this.protectedBands[i][0] && b === this.protectedBands[i][1])) return;
      const before = this.availableRows();
      this.protectedBands = bands;
      const after = this.availableRows();
      if (before.length === after.length && after.every((y, i) => y === before[i])) return;
      this.lanes = [];
      // Only rows crossed by moving targets need new positions. Do not read
      // animated geometry or restart the horizontal animation.
      for (const comment of this.comments) {
        const y = parseFloat(comment.style.top);
        if (this.clearOfButtons(y, parseFloat(comment.style.fontSize))) continue;
        if (!after.length) this.removeComment(comment);
        else comment.style.top = this.nextRow(after) + 'px';
      }
    }

    setAiming(rect) {
      if (!this.canMove()) return this.clearAiming();
      const previous = this.aimRect;
      if (previous && previous.top === rect.top && previous.bottom === rect.bottom &&
          previous.left === rect.left && previous.right === rect.right) return;
      this.aimRect = rect;
      // Waves move horizontally only. Vacate the entire band so text cannot drift
      // back across the button between pointer events. Inline styles need no layout.
      if (!previous || previous.top !== rect.top || previous.bottom !== rect.bottom) {
        this.lanes = [];
        for (const comment of this.comments) {
          if (!this.clearOfAim(parseFloat(comment.style.top), parseFloat(comment.style.fontSize))) {
            this.removeComment(comment);
          }
        }
      }
      if (!this.layer?.querySelector('.courtesy')) {
        const courtesy = document.createElement('span');
        courtesy.className = 'courtesy';
        courtesy.textContent = this.pick(COURTESY);
        courtesy.dataset.side = this.random() < .5 ? 'left' : 'right';
        this.layer?.append(courtesy);
      }
      const courtesy = this.layer?.querySelector('.courtesy');
      if (courtesy) {
        const box = courtesy.getBoundingClientRect();
        const x = courtesy.dataset.side === 'left' ? rect.left - box.width - 18 : rect.right + 18;
        courtesy.style.left = `${Math.max(8, Math.min(innerWidth - box.width - 8, x))}px`;
        courtesy.style.top = `${Math.max(8, Math.min(innerHeight - box.height - 8, rect.top - box.height - 12))}px`;
      }
    }

    clearAiming() {
      if (!this.aimRect) return;
      this.aimRect = null;
      this.lanes = [];
      this.layer?.querySelector('.courtesy')?.remove();
    }

    syncMotion() {
      if (this.motion.matches) {
        this.stopStream();
        this.clearTimers();
        this.clearComments();
        this.clearAiming();
        this.layer?.querySelectorAll('.headline,.confetti').forEach(node => node.remove());
      } else {
        this.refreshStream();
      }
    }

    syncVisibility() {
      this.hidden = document.hidden;
      if (this.hidden) {
        this.stopStream();
        this.clearTimers();
        this.clearComments();
        this.clearAiming();
        this.layer?.querySelectorAll('.headline,.confetti').forEach(node => node.remove());
      } else {
        this.refreshStream();
      }
    }

    clearOfAim(y, size) {
      return !this.aimRect || y + size < this.aimRect.top - 36 || y - size > this.aimRect.bottom + 36;
    }

    clearOfButtons(y, size) {
      return this.protectedBands.every(([top, bottom]) => y + size < top || y - size > bottom);
    }

    baseSize() {
      return innerWidth < 720 ? 21 : Math.min(52, Math.max(22, innerWidth / 62));
    }

    availableRows() {
      const base = this.baseSize();
      const usable = Math.max(1, innerHeight - 150);
      const count = Math.max(3, Math.min(24, Math.floor(usable / (base * 1.7))));
      const margin = Math.ceil(base * 1.13) + 3;
      const rows = [];
      for (let lane = 0; lane < count; lane++) {
        const y = 32 + (lane + .5) * usable / count;
        if (this.clearOfAim(y, margin) && this.clearOfButtons(y, margin)) rows.push(y);
      }
      return rows;
    }

    nextRow(rows) {
      if (!this.lanes.length) {
        this.lanes = rows.slice();
      }
      const [y] = this.lanes.splice(Math.floor(this.random() * this.lanes.length), 1);
      return y;
    }

    refreshStream() {
      if (!this.canMove() || !this.settings.commentsEnabled || !this.settings.barrageAmount) {
        this.stopStream();
        return;
      }
      const shouldRun = Date.now() < this.burstUntil || (this.settings.barrageMode === 'continuous' && this.targets.length > 0);
      if (!shouldRun) {
        this.stopStream();
        return;
      }
      if (!this.interval) this.interval = setInterval(() => this.tick(), 100);
    }

    stopStream() {
      clearInterval(this.interval);
      this.interval = 0;
    }

    tick() {
      if (!this.canMove() || !this.settings.commentsEnabled || !this.settings.barrageAmount) return this.stopStream();
      if (Date.now() >= this.burstUntil && !(this.settings.barrageMode === 'continuous' && this.targets.length)) return this.stopStream();
      const remaining = this.peakUntil - Date.now();
      const density = this.budget();
      if (remaining > 0) {
        // A single early peak fills the DOM with waves whose last visible
        // glyphs leave before animationend. Spread the final part of the peak
        // over six smaller waves so it overlaps the first normal arrivals.
        const tail = Math.min(22, Math.floor(density.maximum / 4));
        const steps = Math.min(6, Math.max(0, Math.ceil((remaining - 300) / 300)));
        const hold = Math.ceil(tail * steps / 6);
        const headroom = density.maximum - hold - this.comments.size - this.reserved;
        if (headroom <= 0) return;
        const amount = Math.min(headroom, 1 + Math.floor(this.random() * density.perSecond / 4));
        this.emitBatch(this.peakWords, amount, steps < 6);
        return;
      }
      // Keep ordinary waves spaced instead of spending the entire one-second
      // allowance at once. The rolling capacity check remains authoritative.
      const amount = Math.min(2, density.perSecond);
      const last = this.emissions.at(-1);
      if (last !== undefined && Date.now() - last < Math.floor(1000 * amount / density.perSecond)) return;
      this.emitBatch(this.targets.length > 1 ? MULTIPLE : COMMON, amount, true);
    }

    // The same total and caps as a single emitBatch() call, spread over BURST_SLICES slices
    // BURST_SLICE_MS apart. Waiting slices are reserved in the budget so the 100 ms stream cannot take
    // their room; clearTimers() (OFF, quiet, selection, reduced motion, hidden page) cancels them.
    queueBurst(words, requested) {
      if (!this.settings.commentsEnabled) return;
      let left = this.capacity(requested);
      const session = this.session;
      for (let slice = 0; slice < BURST_SLICES && left > 0; slice += 1) {
        const count = Math.ceil(left / (BURST_SLICES - slice));
        left -= count;
        if (!slice) {
          this.emitBatch(words, count);
          continue;
        }
        this.reserved += count;
        const id = this.setTimer(() => {
          this.sliceTimers.delete(id);
          this.reserved = Math.max(0, this.reserved - count);
          if (session === this.session) this.emitBatch(words, count);
        }, slice * BURST_SLICE_MS);
        this.sliceTimers.add(id);
      }
    }

    cancelSlices() {
      for (const id of this.sliceTimers) this.cancelTimer(id);
      this.sliceTimers.clear();
      this.reserved = 0;
    }

    emitBatch(words, maximum, steady = false) {
      if (!this.settings.commentsEnabled || !this.layer || !this.canMove()) return;
      const available = this.capacity(maximum);
      if (!available) return;
      // A whole wave shares one depth, transform and fallback timer. Account for
      // varying batch sizes in comments, not waves: one rear for every three front.
      const base = this.baseSize();
      const rows = this.availableRows();
      if (!rows.length) return;
      const rear = this.depthBalance >= available;
      this.depthBalance += available * (rear ? -3 : 1);
      const wave = document.createElement('div');
      wave.className = rear ? 'wave wave-back' : 'wave';
      const width = innerWidth;
      const time = performance.now();
      // Keep a constant speed within each layer. Busy rows can extend the
      // approach off-screen, rather than stacking late arrivals at the edge.
      const duration = (steady ? 5.45 : 4.8) * (rear ? 1.15 : 1);
      const startEdge = steady ? 105 : 122;
      const runOut = 4 + 16 * base * 100 / width;
      const speed = (startEdge + runOut) / (duration * 1000);
      const limit = startEdge + speed * 2200;
      let farthest = startEdge;
      // Separate paths prevent the faster letters overtaking the quieter replies.
      const lanes = rows.length < 4 ? rows : rows.filter((_, i) => (i % 4 === 2) === rear);
      for (let index = 0; index < available; index++) {
        // 15 foreground entries per 20: 10 plain, 1 tinted, 4 badges.
        const slot = rear ? -1 : this.frontSlot++ % 15;
        const badge = slot === 0 || slot === 4 || slot === 8 || slot === 12;
        const pool = rear ? 'sub' : badge ? 'titles' : 'main';
        const start = steady ? 95 + this.random() * 4 :
          (this.settings.barrageAmount > 120 ? 8 : 28) + this.random() * 48;
        const { y, x } = this.place(lanes, time, start, limit);
        farthest = Math.max(farthest, x);
        const word = this.pick(words[pool], COMMON[pool], this.rowEnds.get(y)?.word);
        const role = rear ? 'sub' : badge ? (words.badges[word] || COMMON.badges[word]) : slot === 6 ? 'tint' : 'plain';
        const comment = document.createElement('span');
        comment.className = 'danmaku';
        comment.dataset.role = role;
        comment.textContent = word;
        const scale = rear ? .86 : badge ? 1.07 : 1;
        const size = Math.round(base * (scale + this.random() * .06));
        comment.style.fontSize = size + 'px';
        comment.style.top = y.toFixed(2) + 'px';
        // Reserve the badge padding, dot and a small gap. Use equivalent em
        // widths for narrow digits and emoji without a synchronous layout read.
        let units = role === 'clean' ? 2.8 : badge ? 2.2 : .8;
        for (const glyph of word) units += glyph === '\ufe0f' ? 0 : glyph <= '~' ? .63 : 1.04;
        const length = units * size * 100 / width;
        this.rowEnds.set(y, { time, end: x + length, speed, word });
        comment.style.left = (x - 105).toFixed(2) + 'vw';
        wave.append(comment);
        this.comments.add(comment);
      }
      const distance = farthest + runOut;
      const travelMs = Math.ceil(distance / speed);
      wave.style.width = distance + 'vw';
      wave.style.animationDuration = travelMs + 'ms';
      const now = Date.now();
      for (let i = 0; i < wave.childElementCount; i++) this.emissions.push(now);
      this.layer.append(wave);
      this.waveTimers.set(wave, this.setTimer(() => this.removeWave(wave), Math.max(7000, travelMs + 500)));
    }

    // Prefer a free random row. If all are busy, follow the shortest queue.
    place(rows, time, start, limit) {
      const offset = Math.floor(this.random() * rows.length);
      let y = rows[offset];
      let best = Infinity;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[(i + offset) % rows.length];
        const last = this.rowEnds.get(row);
        const free = last ? last.end - (time - last.time) * last.speed : 0;
        if (free <= start) return { y: row, x: start };
        if (free < best) {
          best = free;
          y = row;
        }
      }
      return { y, x: Math.min(limit, best) };
    }

    // Up to the requested count within the on-screen maximum and the comments-per-second limit,
    // both counting the burst slices that are still waiting.
    capacity(requested) {
      const density = this.budget();
      const cutoff = Date.now() - 1000;
      let expired = 0;
      while (expired < this.emissions.length && this.emissions[expired] <= cutoff) expired++;
      if (expired) this.emissions.splice(0, expired);
      const recent = this.emissions.length;
      return Math.max(0, Math.min(requested, density.maximum - this.comments.size - this.reserved,
        density.perSecond - recent - this.reserved));
    }

    pick(words, fallback, previous) {
      const fresh = word => word !== previous && !this.recent.includes(word);
      let candidates = words.filter(fresh);
      if (!candidates.length && fallback) candidates = fallback.filter(fresh);
      const source = candidates.length ? candidates : words.filter(word => word !== previous);
      const word = source[Math.floor(this.random() * source.length)] || COMMON.main[0];
      this.recent.push(word);
      if (this.recent.length > 5) this.recent.shift();
      return word;
    }

    removeWave(wave) {
      this.cancelTimer(this.waveTimers.get(wave));
      this.waveTimers.delete(wave);
      for (const comment of wave.children) this.comments.delete(comment);
      wave.remove();
    }

    removeComment(comment) {
      const wave = comment.parentElement;
      comment.remove();
      this.comments.delete(comment);
      if (wave && !wave.childElementCount) this.removeWave(wave);
    }

    clearComments() {
      this.cancelSlices();
      for (const wave of this.waveTimers.keys()) this.removeWave(wave);
      this.comments.clear();
      this.lanes = [];
      this.rowEnds.clear();
      this.depthBalance = 0;
      this.frontSlot = 0;
    }

    showHeadline(text, type) {
      if (!this.layer || !this.canMove()) return;
      this.layer.querySelectorAll('.headline').forEach(node => node.remove());
      const headline = document.createElement('strong');
      headline.className = `headline headline-${type}`;
      const duration = type === 'search' ? 1600 : 2500;
      // Keep CSS fade-out aligned with the DOM lifetime when timing is adjusted.
      headline.style.setProperty('--headline-hold', `${(duration - 400) / 1000}s`);
      // The outer element fades out and the inner one pops in: the two animations change the same
      // properties (opacity, scale), which kept them off the compositor while on one element.
      const label = document.createElement('span');
      label.className = 'headline-text';
      label.textContent = text;
      headline.append(label);
      headline.style.left = `${30 + this.random() * 40}%`;
      headline.style.top = `${14 + this.random() * 30}%`;
      headline.style.rotate = `${-7 + this.random() * 14}deg`;
      this.accents.append(headline);
      // Measured at the start of the pop-in (scale .76), as before the split.
      const box = label.getBoundingClientRect();
      const dx = Math.max(12 - box.left, Math.min(0, innerWidth - 12 - box.right));
      if (dx) headline.style.marginLeft = `${dx}px`;
      this.setTimer(() => headline.remove(), duration);
    }

    confetti() {
      if (!this.layer || !this.canMove()) return;
      this.layer.querySelectorAll('.confetti').forEach(node => node.remove());
      const count = this.density().confetti;
      if (!count) return;
      const pieces = [];
      for (let index = 0; index < count; index += 1) {
        const piece = document.createElement('i');
        piece.className = 'confetti';
        piece.style.setProperty('--x', `${15 + this.random() * 70}vw`);
        piece.style.setProperty('--drift', `${-80 + this.random() * 160}px`);
        piece.style.setProperty('--delay', `${this.random() * .14}s`);
        piece.style.backgroundColor = 'hsl(' + Math.floor(this.random() * 360) + ' 89% 64%)';
        pieces.push(piece);
      }
      this.accents.append(...pieces);
      this.setTimer(() => pieces.forEach(piece => piece.remove()), 1300);
    }

    setTimer(callback, delay) {
      const id = setTimeout(() => {
        this.timers.delete(id);
        callback();
      }, delay);
      this.timers.add(id);
      return id;
    }

    cancelTimer(id) {
      clearTimeout(id);
      this.timers.delete(id);
    }

    clearTimers() {
      this.cancelSlices();
      this.timers.forEach(clearTimeout);
      this.timers.clear();
      this.reserved = 0;
    }
  }

  globalThis.KokodaChaos = Object.freeze({ ChaosController, captionSet });
})();

