'use strict';
const cards = document.getElementById('cards');
const result = document.getElementById('result');
let delayedTimer;
let moved = false;
function addCard(number, title, description, type) {
  const card = document.createElement('article'); card.className = `card modal ${type === 'delayed' ? 'delayed' : ''}`;
  const tag = document.createElement('span'); tag.className = 'number'; tag.textContent = `CASE ${number}`;
  const h = document.createElement('h2'); h.textContent = title;
  const p = document.createElement('p'); p.textContent = description;
  const close = document.createElement('button'); close.className = `modal-close ${type}`;
  close.textContent = type === 'word' ? '閉じる' : type === 'named' ? '⊗' : '×';
  if (type === 'named') { close.className = 'named'; close.setAttribute('aria-label', 'Close'); }
  close.addEventListener('click', () => { card.remove(); result.textContent = `CASE ${number} を手動で閉じました。装飾も消えれば成功。`; });
  card.append(tag, h, p, close); cards.append(card);
}
function spawn() {
  if (cards.querySelector('.delayed')) return;
  addCard('05', '遅れてやってきた刺客。', 'DOM追加後に案内が現れれば、動的検出は成功。', 'delayed');
}
function reset() {
  clearTimeout(delayedTimer); cards.replaceChildren(); moved = false;
  addCard('01', 'いつものモーダル。', '右上に、ごく普通の閉じるボタン。', 'normal');
  addCard('02', '押させる気、あります？', 'わずか7px。薄すぎる×を全力で案内します。', 'tiny');
  addCard('03', '見た目で判断するな。', 'aria-label="Close" が検出の手がかり。', 'named');
  addCard('04', '日本語でも、全力。', '「閉じる」の文字も見逃さない。', 'word');
  delayedTimer = setTimeout(spawn, 5000);
  result.textContent = '実験開始。5秒後に追加ポップアップが出現します。';
}
document.getElementById('reset').addEventListener('click', reset);
document.getElementById('spawn').addEventListener('click', spawn);
document.getElementById('move').addEventListener('click', () => { moved = !moved; cards.querySelectorAll('.card').forEach(card => { card.style.transform = moved ? 'translate(20px, 35px)' : ''; }); });
const dialog = document.getElementById('real-dialog');
document.getElementById('native').addEventListener('click', () => dialog.showModal());
dialog.querySelector('button').addEventListener('click', () => dialog.close());
document.getElementById('multiply').addEventListener('click', () => { result.textContent = '計算ボタン：閉じるボタンではありません。'; });
document.getElementById('disclose').addEventListener('click', () => { result.textContent = 'disclose は close と区別します。'; });
document.querySelector('.x-brand').addEventListener('click', event => { event.preventDefault(); result.textContent = 'Xブランドアイコン：閉じるボタンではありません。'; });
reset();
