(() => {
  'use strict';
  if (globalThis.KokodaShared) return;

  const SETTINGS_VERSION = 5;
  const BARRAGE_PRESETS = Object.freeze({ low: 24, medium: 96, festival: 180 });
  const DEFAULTS = Object.freeze({
    enabled: true,
    manualLevel: 3,
    commentsEnabled: true,
    barrageAmount: 96,
    barrageMode: 'burst',
    detectionRate: 10,
    pointerDetectionRate: 16,
    excludedHosts: [],
    settingsVersion: SETTINGS_VERSION
  });

  function validLevel(value) {
    return [1, 2, 3].includes(Number(value)) ? Number(value) : null;
  }

  const validDetectionRate = value => [1, 2, 5, 10].includes(value);
  const validPointerDetectionRate = value => [0, 2, 4, 8, 16].includes(value);

  // One shared deadline for periodic and pointer-triggered reassessment. No catch-up bursts.
  class DetectionCadence {
    constructor() { this.reset(); this.configure(DEFAULTS); }
    reset() { this.last = -Infinity; this.movingUntil = -Infinity; }
    configure(settings) {
      this.base = validDetectionRate(settings.detectionRate) ? settings.detectionRate : DEFAULTS.detectionRate;
      this.moving = validPointerDetectionRate(settings.pointerDetectionRate) ? settings.pointerDetectionRate : DEFAULTS.pointerDetectionRate;
    }
    pointer(now) { this.movingUntil = now + 200; }
    rate(now) { return this.moving && now < this.movingUntil ? this.moving : this.base; }
    take(now) {
      if (now - this.last < 1000 / this.rate(now)) return false;
      this.last = now;
      return true;
    }
    delay(now) {
      const due = Math.max(1, this.last + 1000 / this.rate(now) - now);
      return this.moving && now < this.movingUntil ? Math.min(due, this.movingUntil - now) : due;
    }
  }

  function validBarrageAmount(value) {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 180;
  }

  function barrageAmount(settings = {}) {
    return validBarrageAmount(settings.barrageAmount) ? settings.barrageAmount
      : Object.hasOwn(BARRAGE_PRESETS, settings.barrageDensity) ? BARRAGE_PRESETS[settings.barrageDensity] : DEFAULTS.barrageAmount;
  }

  function barrageBudget(amount) {
    const value = validBarrageAmount(amount) ? amount : DEFAULTS.barrageAmount;
    // Interpolate between legacy presets so their emission rates remain unchanged.
    const anchors = [
      { amount: 0, perSecond: 0, burst: 0, confetti: 0 },
      { amount: 24, perSecond: 2, burst: 6, confetti: 16 },
      { amount: 96, perSecond: 6, burst: 24, confetti: 32 },
      { amount: 180, perSecond: 12, burst: 48, confetti: 64 }
    ];
    const index = Math.max(1, anchors.findIndex(anchor => value <= anchor.amount));
    const low = anchors[index - 1], high = anchors[index];
    const fraction = (value - low.amount) / (high.amount - low.amount);
    const interpolate = key => Math.ceil(low[key] + fraction * (high[key] - low[key]));
    return { maximum: Math.ceil(value / 3), perSecond: interpolate('perSecond'),
      peakMaximum: value, peakPerSecond: Math.ceil(value / 2), burst: interpolate('burst'), confetti: interpolate('confetti') };
  }

  function normalizeHostname(value) {
    if (typeof value !== 'string') return null;
    const host = value.trim().toLowerCase().replace(/\.$/, '');
    if (!host || host.length > 253 || /[\s/\\?#@%]/.test(host)) return null;
    if (host.includes(':') && !/^\[[0-9a-f:]+\]$/i.test(host)) return null;
    try {
      const url = new URL(`http://${host}`);
      if (url.port || url.username || url.password || url.pathname !== '/' || !url.hostname) return null;
      const normalized = url.hostname.replace(/\.$/, '');
      if (!/^\[[0-9a-f:]+\]$/i.test(normalized) && !normalized.split('.').every(part =>
        /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))) return null;
      return normalized;
    } catch { return null; }
  }

  function hostnameFromUrl(value) {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      return normalizeHostname(url.hostname);
    } catch {
      return null;
    }
  }

  function normalizeSettings(raw = {}) {
    const legacyLevel = validLevel(raw.level);
    const manualLevel = validLevel(raw.manualLevel) ?? legacyLevel ?? DEFAULTS.manualLevel;
    const excludedHosts = [...new Set((Array.isArray(raw.excludedHosts) ? raw.excludedHosts : [])
      .map(normalizeHostname)
      .filter(Boolean))].sort();
    return {
      enabled: raw.enabled !== false,
      manualLevel,
      commentsEnabled: raw.commentsEnabled !== false,
      barrageAmount: barrageAmount(raw),
      barrageMode: ['burst', 'continuous'].includes(raw.barrageMode) ? raw.barrageMode : DEFAULTS.barrageMode,
      detectionRate: validDetectionRate(raw.detectionRate) ? raw.detectionRate : DEFAULTS.detectionRate,
      pointerDetectionRate: validPointerDetectionRate(raw.pointerDetectionRate) ? raw.pointerDetectionRate : DEFAULTS.pointerDetectionRate,
      excludedHosts,
      settingsVersion: SETTINGS_VERSION
    };
  }

  function modeFor(settings, hostname, highlight) {
    if (!settings.enabled) return 'off';
    if (highlight) return 'highlight';
    if (hostname && settings.excludedHosts.includes(hostname)) return 'excluded';
    return 'normal';
  }

  globalThis.KokodaShared = Object.freeze({
    SETTINGS_VERSION,
    DEFAULTS,
    validLevel,
    validDetectionRate,
    validPointerDetectionRate,
    DetectionCadence,
    BARRAGE_PRESETS,
    validBarrageAmount,
    barrageAmount,
    barrageBudget,
    normalizeHostname,
    hostnameFromUrl,
    normalizeSettings,
    modeFor
  });
})();
