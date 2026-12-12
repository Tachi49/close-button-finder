'use strict';
const enabledButton = document.getElementById('enabled');
const levelInputs = [...document.querySelectorAll('input[name="manualLevel"]')];
const commentsButton = document.getElementById('commentsEnabled');
const densityInputs = [...document.querySelectorAll('input[name="barrageDensity"]')];
const amountRange = document.getElementById('barrageAmountRange');
const amountInput = document.getElementById('barrageAmount');
const amountSummary = document.getElementById('amountSummary');
const barrageModeInputs = [...document.querySelectorAll('input[name="barrageMode"]')];
const detectionRateInput = document.getElementById('detectionRate');
const pointerRateInput = document.getElementById('pointerDetectionRate');
const hostsList = document.getElementById('excludedHosts');
const emptyHosts = document.getElementById('emptyHosts');
const message = document.getElementById('message');
const offNotice = document.getElementById('offNotice');
const resetButton = document.getElementById('resetSettings');
let settings = { ...KokodaShared.DEFAULTS };
let requestNumber = 0;
let busy = false;

function previewAmount(amount) {
  // Never write missing/invalid values into number and range inputs.
  if (!KokodaShared.validBarrageAmount(amount)) amount = KokodaShared.barrageAmount(settings);
  amountRange.value = String(amount);
  amountRange.style.setProperty('--fill', (amount / Number(amountRange.max) * 100) + '%');
  amountInput.value = String(amount);
  amountRange.setAttribute('aria-valuetext', `ピーク時${amount}件`);
  const budget = KokodaShared.barrageBudget(amount);
  amountSummary.textContent = `普段は最大${budget.maximum}件、紙吹雪は最大${budget.confetti}個`;
  densityInputs.forEach(input => { input.checked = KokodaShared.BARRAGE_PRESETS[input.value] === amount; });
}

function captureControlFocus() {
  const element = document.activeElement;
  if (!element || element === document.body) return null;
  const hostIndex = [...hostsList.querySelectorAll('button')].indexOf(element);
  return { element, hostIndex, hostname: hostIndex < 0 ? null : element.closest('li').querySelector('code').textContent };
}

function restoreControlFocus(previous) {
  // Disabling or replacing a focused control moves focus to BODY. Do not steal
  // focus if the user moved to another control while the request was pending.
  if (!previous || busy || (document.activeElement !== document.body && document.activeElement !== previous.element)) return;
  let target = previous.element;
  if (!target.isConnected && previous.hostIndex >= 0) {
    const buttons = [...hostsList.querySelectorAll('button')];
    target = buttons.find(button => button.closest('li').querySelector('code').textContent === previous.hostname)
      || buttons[Math.min(previous.hostIndex, buttons.length - 1)] || emptyHosts;
    if (target === emptyHosts) emptyHosts.tabIndex = -1;
  }
  if (target === emptyHosts && emptyHosts.hidden) target = hostsList.querySelector('button');
  if (target?.isConnected && !target.disabled) target.focus({ preventScroll: true });
}

function render() {
  const previousFocus = captureControlFocus();
  enabledButton.setAttribute('aria-checked', String(settings.enabled));
  enabledButton.textContent = settings.enabled ? 'ON' : 'OFF';
  offNotice.hidden = settings.enabled;
  levelInputs.forEach(input => { input.checked = Number(input.value) === settings.manualLevel; });
  commentsButton.setAttribute('aria-checked', String(settings.commentsEnabled));
  commentsButton.textContent = settings.commentsEnabled ? 'ON' : 'OFF';
  previewAmount(settings.barrageAmount);
  barrageModeInputs.forEach(input => { input.checked = input.value === settings.barrageMode; });
  detectionRateInput.value = String(settings.detectionRate);
  pointerRateInput.value = String(settings.pointerDetectionRate);
  hostsList.replaceChildren();
  settings.excludedHosts.forEach(hostname => {
    const item = document.createElement('li');
    item.className = 'host';
    const code = document.createElement('code');
    code.textContent = hostname;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.disabled = busy;
    remove.textContent = '除外を解除';
    remove.setAttribute('aria-label', `${hostname} の自動表示除外を解除`);
    remove.addEventListener('click', () => removeHost(hostname));
    item.append(code, remove);
    hostsList.append(item);
  });
  emptyHosts.hidden = settings.excludedHosts.length > 0;
  restoreControlFocus(previousFocus);
}

async function request(payload) {
  const sequence = ++requestNumber;
  const response = await chrome.runtime.sendMessage(payload);
  if (!response?.ok) throw new Error(response?.reason || '設定を更新できませんでした');
  if (sequence !== requestNumber) return;
  // An older worker or an incomplete response may omit newly added preferences.
  if (response.settings) settings = KokodaShared.normalizeSettings(response.settings);
  render();
}

function setBusy(value) {
  busy = value;
  enabledButton.disabled = busy;
  commentsButton.disabled = busy;
  resetButton.disabled = busy;
  levelInputs.forEach(input => { input.disabled = busy; });
  densityInputs.forEach(input => { input.disabled = busy; });
  amountRange.disabled = busy;
  amountInput.disabled = busy;
  detectionRateInput.disabled = busy;
  pointerRateInput.disabled = busy;
  barrageModeInputs.forEach(input => { input.disabled = busy; });
  hostsList.querySelectorAll('button').forEach(button => { button.disabled = busy; });
}

async function update(payload, successText) {
  if (busy) return;
  const previousFocus = captureControlFocus();
  setBusy(true);
  message.textContent = '';
  try {
    await request(payload);
    message.textContent = successText;
  } catch (error) {
    render();
    message.textContent = error.message;
  } finally {
    setBusy(false);
    restoreControlFocus(previousFocus);
  }
}

async function removeHost(hostname) {
  await update({ type: 'REMOVE_EXCLUDED_HOST', hostname }, `${hostname} の通常表示を再開しました。`);
}

chrome.storage?.onChanged?.addListener((changes, area) => {
  if (area === 'local' && Object.keys(changes).some(key => key in settings)) {
    void request({ type: 'GET_SETTINGS' }).catch(error => { message.textContent = error.message; });
  }
});

enabledButton.addEventListener('click', () => update(
  { type: 'SET_GLOBAL_ENABLED', enabled: !settings.enabled },
  settings.enabled ? '拡張全体を停止しました。' : '拡張全体を再開しました。'
));

levelInputs.forEach(input => input.addEventListener('change', () => {
  if (input.checked) void update({ type: 'SET_MANUAL_LEVEL', level: Number(input.value) }, `手動強調をLEVEL ${input.value}に変更しました。`);
}));

commentsButton.addEventListener('click', () => update(
  { type: 'SET_CHAOS_COMMENTS', enabled: !settings.commentsEnabled },
  settings.commentsEnabled ? 'コメント弾幕を停止しました。' : 'コメント弾幕を有効にしました。'
));

densityInputs.forEach(input => input.addEventListener('change', () => {
  if (input.checked) void update({ type: 'SET_BARRAGE_AMOUNT', value: KokodaShared.BARRAGE_PRESETS[input.value] }, '演出量を保存しました。');
}));

// Preview while dragging/typing; persist once on commit, not on every input event.
amountRange.addEventListener('input', () => previewAmount(Number(amountRange.value)));
amountInput.addEventListener('input', () => {
  if (amountInput.validity.valid) previewAmount(amountInput.valueAsNumber);
});
function saveAmount(input) {
  if (!input.reportValidity()) return;
  const value = Number(input.value);
  if (!KokodaShared.validBarrageAmount(value)) return;
  if (value !== settings.barrageAmount) void update({ type: 'SET_BARRAGE_AMOUNT', value }, `演出量をピーク時${value}件に保存しました。`);
}
amountRange.addEventListener('change', () => saveAmount(amountRange));
amountInput.addEventListener('change', () => saveAmount(amountInput));
amountInput.addEventListener('keydown', event => {
  if (event.key === 'Enter') { event.preventDefault(); saveAmount(amountInput); }
});

barrageModeInputs.forEach(input => input.addEventListener('change', () => {
  if (input.checked) void update({ type: 'SET_BARRAGE_MODE', value: input.value }, '弾幕の流し方を変更しました。');
}));

detectionRateInput.addEventListener('change', () => update(
  { type: 'SET_DETECTION_RATE', value: Number(detectionRateInput.value) }, '通常の判定頻度を保存しました。'
));
pointerRateInput.addEventListener('change', () => update(
  { type: 'SET_POINTER_DETECTION_RATE', value: Number(pointerRateInput.value) }, 'マウス移動中の判定頻度を保存しました。'
));

resetButton.addEventListener('click', () => {
  if (confirm('除外サイトと演出設定を削除して、拡張全体を停止しますか？')) {
    void update({ type: 'RESET_SETTINGS' }, '保存設定を初期化し、拡張全体を停止しました。');
  }
});

setBusy(true);
request({ type: 'GET_SETTINGS' })
  .catch(error => { message.textContent = error.message; })
  .finally(() => setBusy(false));
