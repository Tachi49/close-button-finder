// Private content-script source. Do not put extension URLs into the shared page DOM.
// Keep sheets local to each host so page edits cannot carry over to later hosts.
(() => {
  'use strict';
  const css = Object.freeze({
    guide: `
:host { pointer-events: none !important; }
:host([data-selecting]) .beacon { display: none; }
.beacon, .beacon * { box-sizing: border-box; pointer-events: none !important; }
.beacon { position: absolute; width: 0; height: 0; font-family: system-ui, 'Yu Gothic UI', Meiryo, sans-serif; --speed: 1.6s; }
.ring, .ring-glow {
  position: absolute;
  width: var(--w);
  height: var(--h);
  left: 0;
  top: 0;
  translate: -50% -50%;
  border-radius: 38%;
  animation: rainbow var(--speed) linear infinite, pulse 1.1s ease-in-out infinite alternate;
}
.ring {
  border: 4px solid #126efa;
  box-shadow: 0 0 0 2px #fff, inset 0 0 0 1px #fff, 0 0 14px #0374ff97, 0 0 35px #49b4ff75;
}
/* Fade a sibling layer to avoid animating a painted shadow. */
.ring-glow {
  box-shadow: 0 0 20px #007aff99, 0 0 48px #3261ff80;
  opacity: 0;
  animation: rainbow var(--speed) linear infinite, pulse 1.1s ease-in-out infinite alternate, glow 1.1s ease-in-out infinite alternate;
}
.arm { position: absolute; width: 0; height: 0; transform: rotate(var(--angle)); }
.arrow {
  position: absolute;
  right: var(--reach);
  top: -26px;
  font: 700 52px/1 Arial, sans-serif;
  color: #0869f4;
  -webkit-text-stroke: 4px #fff;
  paint-order: stroke fill;
  text-shadow: 0 2px 6px #0e264c50;
  animation: thrust .5s ease-in-out infinite alternate;
}
.arm:is(.arm-1,.arm-3,.arm-5,.arm-7) .arrow { color: #7242f5; animation-delay: -.25s; }
.caption {
  position: absolute;
  white-space: nowrap;
  font-size: clamp(18px, 1.25vw, 34px);
  line-height: 1.35;
  padding: .2em .6em .29em;
  border-radius: .75em;
  border: 1px solid #1769eb38;
  background: #fff;
  color: #0758c9;
  box-shadow: 0 2px 10px #152c5940;
  font-weight: 750;
  animation: shout .7s ease-in-out infinite alternate;
}
.caption-0 { right: var(--caption-x, 66px); bottom: var(--caption-y, 85px); rotate: -14deg; }
.caption-1 { left: var(--caption-x, 66px); top: var(--caption-y, 85px); rotate: -12deg; }
.caption-2 { left: var(--caption-x, 65px); bottom: var(--caption-y, 85px); rotate: 12deg; }
.caption-3 { right: var(--caption-x, 66px); top: var(--caption-y, 85px); rotate: 12deg; }
.rays {
  position: absolute;
  width: 192px;
  height: 192px;
  translate: -50% -50%;
  border-radius: 50%;
  background: repeating-conic-gradient(from 0deg, transparent 0deg 19deg, #1288ff8c 20deg 21deg, transparent 22deg 40deg);
  mask-image: radial-gradient(circle, transparent 28%, #000 50%, transparent 70%);
  animation: spin 6s linear infinite;
}
.spark {
  position: absolute;
  color: #714fff;
  font-size: 22px;
  text-shadow: 0 0 3px #fff, 0 0 6px #fff;
  transform: rotate(var(--angle)) translateX(84px);
  animation: twinkle .85s infinite alternate;
}
.beacon[data-level="3"] { --speed: 2.4s; }
.beacon[data-aiming] :is(.arm,.caption,.rays,.spark) { opacity: 0; transform: scale(.82); transition: opacity .18s ease, transform .18s ease; }
.beacon[data-aiming] :is(.ring,.ring-glow) { animation-duration: 2.4s; scale: .92; transition: scale .18s ease; }
:host([data-quiet]) .beacon[data-level="3"] :is(.ring-glow,.caption,.rays,.spark) { display: none; }
:host([data-quiet]) .beacon[data-level="3"] .arrow { animation: none; opacity: .72; }
:host([data-quiet]) .beacon[data-level="3"] .ring { animation: none; }
.beacon[data-level="1"] .ring { animation: none; border: 3px solid #ff6826; border-radius: 9px; box-shadow: 0 0 0 1px #fff, 0 0 8px #ff862d85; }
.beacon[data-level="1"] :is(.ring-glow,.arm,.caption,.rays,.spark) { display: none; }
.beacon[data-level="2"] :is(.arm-1,.arm-3,.arm-5,.arm-7,.caption-1,.caption-2,.caption-3,.rays,.spark) { display: none; }
@keyframes rainbow { to { filter: hue-rotate(360deg); } }
@keyframes pulse { to { scale: 1.16; } }
@keyframes glow { to { opacity: 1; } }
@keyframes thrust { to { translate: 10px 0; scale: 1.12; } }
@keyframes shout { to { scale: 1.055; } }
@keyframes spin { to { rotate: 360deg; filter: hue-rotate(360deg); } }
@keyframes twinkle { to { opacity: .4; scale: .75; } }
@media (prefers-reduced-motion: reduce) { .beacon * { animation: none !important; } .ring-glow { display: none; } }
`,
    toolbar: `
:host {
  all: initial !important; position: fixed !important; inset: 0 !important;
  width: 100vw !important; height: 100vh !important; margin: 0 !important;
  border: 0 !important; padding: 0 !important; background: transparent !important;
  overflow: visible !important; pointer-events: none !important; z-index: 2147483647 !important;
}
:host::backdrop { display: none !important; pointer-events: none !important; }
:host([data-hit-testing]) { visibility: hidden !important; }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
.selection-shield { position: fixed; inset: 0; pointer-events: auto; cursor: crosshair; z-index: 1; }
.selection-preview { z-index: 2; }
.picker-panel { z-index: 3; }
:host([data-selecting]) :is(.action-bar,.generated-close) { visibility: hidden; }
.action-bar,
.picker-panel,
.generated-close {
  pointer-events: auto;
  font: 14px/1.45 system-ui, 'Yu Gothic UI', Meiryo, sans-serif;
  color-scheme: light dark;
  --surface: #fff;
  --soft: #f0f2f6;
  --ink: #1c2536;
  --line: #122e5224;
  --blue: #0564dc;
  --tint: #e7f1ff;
}
@media (prefers-color-scheme: dark) {
  .action-bar, .picker-panel, .generated-close {
    --surface: #242529;
    --soft: #383a40;
    --ink: #f4f6f9;
    --line: #ffffff30;
    --blue: #89beff;
    --tint: #1d3e66;
  }
}
.action-bar, .picker-panel {
  position: fixed;
  left: 50%;
  translate: -50% 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  width: max-content;
  max-width: calc(100vw - 24px);
  border: 1px solid var(--line);
  border-radius: 20px;
  background: var(--surface);
  color: var(--ink);
  box-shadow: 0 2px 5px #071c3a12, 0 8px 32px #071c3a30;
}
.action-bar { bottom: 18px; padding: 7px; }
.action-bar strong {
  padding: 0 14px 0 8px;
  border-right: 1px solid var(--line);
  margin-right: 2px;
  white-space: nowrap;
  color: var(--blue);
}
.action-bar strong::before {
  content: "";
  display: inline-block;
  vertical-align: 2px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
  margin-right: 9px;
  box-shadow: 0 0 0 4px var(--tint);
}
.action-bar button, .picker-panel button {
  min-height: 38px;
  border: 1px solid transparent;
  border-radius: 13px;
  background: transparent;
  color: var(--ink);
  padding: 7px 12px;
  font: 600 13px/1.4 system-ui, 'Yu Gothic UI', Meiryo, sans-serif;
  cursor: pointer;
  white-space: nowrap;
}
.action-bar button:is(:hover, [aria-pressed="true"]):enabled, .picker-panel button:enabled:hover,
.action-bar button[data-action="create"] { background: var(--tint); color: var(--blue); }
.action-bar button[data-action="create"]:hover { box-shadow: inset 0 0 0 1px var(--blue); }
.action-bar button[data-action="end"], .picker-panel button.primary { background: #0564dc; color: white; }
.action-bar button[data-action="end"]:enabled:hover, .picker-panel button.primary:enabled:hover { background: #0049b0; color: white; }
.action-bar button:disabled, .picker-panel button:disabled { opacity: .46; cursor: default; }
.ui-status { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
.picker-panel {
  top: 18px;
  padding: 8px;
  display: grid;
  grid-template-columns: repeat(3, auto);
  align-items: stretch;
  gap: 5px;
  max-height: calc(100vh - 36px);
  overflow: auto;
  overscroll-behavior: contain;
}
.picker-panel[data-picked] { grid-template-columns: repeat(6, auto); }
.picker-panel button {
  padding-inline: 8px;
  background: var(--soft);
  border-radius: 11px;
}
.picker-panel .picker-cancel { background: transparent; color: var(--blue); }
.picker-description, .picker-warning {
  grid-column: 1 / -1;
  text-align: center;
  padding: 2px 5px 5px;
  font-weight: 600;
  font-size: 13px;
}
.picker-panel[data-picked] .picker-description {
  position: absolute;
  padding: 0;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.picker-warning { color: var(--ink); }
.selection-preview {
  position: fixed;
  border: 3px solid #006ef5;
  border-radius: 8px;
  background: #1674ff16;
  box-shadow: inset 0 0 0 1px white, 0 0 0 1px white, 0 0 18px #006ef540;
  pointer-events: none;
}
.generated-close {
  position: fixed;
  width: 48px;
  height: 48px;
  padding: 0;
  border: 3px solid white;
  border-radius: 50%;
  background: #075ed7;
  color: white;
  font: 500 36px/40px Arial, sans-serif;
  text-align: center;
  box-shadow: 0 0 0 1px #09275360, 0 4px 14px #0b254666;
  cursor: pointer;
}
.generated-close:hover { background: #0045aa; }
.generated-close:focus-visible,
.action-bar button:focus-visible,
.picker-panel button:focus-visible { outline: 3px solid var(--blue); outline-offset: 2px; }
@media (max-width: 720px) {
  .action-bar { flex-wrap: wrap; justify-content: center; }
  .action-bar strong { width: 100%; text-align: center; border: none; }
}
/* Keep all six actions in one row, with full names for assistive technology. */
@media (max-width: 578px) {
  .picker-panel[data-picked] button[data-picker-direction] { font-size: 0; min-width: 32px; }
  .picker-panel[data-picked] button[data-picker-direction]::before {
    content: attr(data-compact);
    font: 500 23px/1 Arial, sans-serif;
  }
}
@media (max-width: 495px) {
  .picker-panel { padding: 6px; max-width: calc(100vw - 12px); gap: 3px; }
  .picker-panel button { padding: 6px 5px; }
  .picker-panel[data-picked] [data-compact]:not([data-picker-direction]) { font-size: 0; }
  .picker-panel[data-picked] [data-compact]:not([data-picker-direction])::before {
    content: attr(data-compact);
    font-size: 13px;
  }
}
@media (max-width: 365px) {
  .picker-panel { padding: 5px; gap: 2px; }
  .picker-panel button { padding-inline: 3px; font-size: 12px; }
  .picker-panel[data-picked] button[data-picker-direction] { min-width: 28px; }
  .picker-panel[data-picked] [data-compact]:not([data-picker-direction])::before { font-size: 12px; }
  .picker-description { font-size: 12px; }
  .picker-panel button:focus-visible { outline-offset: -2px; }
}
@media (min-width: 280px) and (max-width: 310px) {
  .picker-panel button { padding-inline: 2px; font-size: 11px; }
  .picker-panel[data-picked] [data-compact]:not([data-picker-direction])::before { font-size: 11px; }
}
@media (max-width: 279px) {
  .picker-panel[data-picked] { grid-template-columns: repeat(3, auto); }
  .picker-panel button { padding-inline: 2px; }
}
.ui-status.ui-status-visible {
  position: fixed;
  bottom: calc(100% + 12px);
  left: 0;
  width: 100%;
  height: auto;
  overflow: visible;
  clip-path: none;
  padding: 10px;
  background: var(--surface);
  border: 1px solid var(--line);
  box-shadow: 0 3px 16px #071c3a22;
  border-radius: 12px;
  color: var(--ink);
  white-space: normal;
}
.action-bar .generated-close-fallback { position: static; width: auto; height: auto; background: #075ed7; color: white; box-shadow: none; }
.action-bar:has(.generated-close-fallback) { flex-wrap: wrap; }
.action-bar .generated-close-fallback { max-width: 100%; white-space: normal; overflow-wrap: anywhere; }
.picker-panel .ui-status.ui-status-visible { position: static; grid-column: 1 / -1; min-width: 0; white-space: normal; overflow-wrap: anywhere; }
@media (max-height: 480px) {
  .action-bar {
    width: max-content;
    max-height: calc(100vh - 36px);
    overflow: auto;
    overscroll-behavior: contain;
    flex-wrap: wrap;
  }
  /* Keep notices inside the scrollable toolbar instead of clipping them above it. */
  .action-bar .ui-status.ui-status-visible {
    position: static;
    flex-basis: 100%;
    max-width: 100%;
    overflow-wrap: anywhere;
  }
}
`,
    chaos: `
:host { pointer-events: none !important; }
*, *::before, *::after { box-sizing: border-box; pointer-events: none !important; }
.chaos-layer { position: fixed; inset: 0; overflow: hidden; contain: strict; font-family: system-ui, 'Yu Gothic UI', Meiryo, sans-serif; }
.accents { position: absolute; inset: 0; z-index: 4; }
/* A single compositor animation per wave. Children stay on its painted layer. */
.wave {
  position: absolute;
  display: grid;
  place-items: start;
  grid-template-rows: 0;
  width: max-content;
  z-index: 2;
  top: 0;
  left: 105vw;
  animation: danmaku-cross linear forwards;
}
.wave-back { z-index: 1; }
.danmaku {
  position: relative;
  grid-area: 1 / 1;
  white-space: nowrap;
  translate: 0 -50%;
  font-weight: 800;
  line-height: 1.08;
  letter-spacing: .03em;
  color: #fff;
  -webkit-text-stroke: 3.6px #102347;
  paint-order: stroke fill;
  text-shadow: 0 2px 5px rgba(16, 35, 71, .34);
}
.danmaku[data-role="sub"] {
  font-weight: 700;
  color: #e6f0ff;
  opacity: .74;
  -webkit-text-stroke: 2.8px #1e355e;
  text-shadow: none;
}
.danmaku[data-role="tint"] {
  color: #dbeafe;
  -webkit-text-stroke-width: 3.4px;
}
.danmaku:is([data-role="clean"], [data-role="hero"], [data-role="cheer"]) {
  -webkit-text-stroke: 0;
  text-shadow: none;
  letter-spacing: .015em;
  border: 1.5px solid rgba(255, 255, 255, .9);
  border-radius: 999px;
  padding: .2em .74em .24em;
}
.danmaku[data-role="clean"] {
  letter-spacing: .01em;
  padding: .18em .68em .22em .52em;
  background: rgba(255, 255, 255, .96);
  color: #0855c4;
  border-color: rgba(11, 99, 246, .28);
  box-shadow: 0 3px 10px rgba(12, 34, 74, .2);
}
.danmaku[data-role="clean"]::before {
  content: "";
  display: inline-block;
  width: .42em;
  height: .42em;
  border-radius: 50%;
  background: #0b63f6;
  margin-right: .42em;
  vertical-align: .12em;
}
.danmaku[data-role="hero"] {
  background: linear-gradient(135deg, #0b63f6, #5b42f3);
  box-shadow: 0 4px 14px rgba(11, 99, 246, .38);
}
.danmaku[data-role="cheer"] {
  background: linear-gradient(135deg, #0ea5e9, #2563eb);
  box-shadow: 0 4px 14px rgba(14, 165, 233, .36);
}
.headline {
  position: fixed;
  z-index: 4;
  left: 50%;
  top: 22%;
  translate: -50% -50%;
  color: #fff;
  background: #1356dd;
  border: 2px solid #ffffffe0;
  border-radius: .52em;
  padding: .17em .5em .24em;
  font-size: clamp(25px, 3.1vw, 70px);
  line-height: 1.25;
  width: max-content;
  max-width: 88vw;
  overflow-wrap: anywhere;
  text-align: center;
  font-weight: 800;
  box-shadow: 0 5px 20px #071b4540;
  animation: headline-out .25s ease-in var(--headline-hold, 2.1s) forwards;
}
/* Pop-in on an inner box that fills the headline; with both animations on one element (same
   opacity/scale properties) Chrome could not run them on the compositor. */
.headline-text { display: block; animation: headline-in .32s cubic-bezier(.18,.89,.32,1.4) both; }
.headline-search { background: #17233a; font-size: clamp(18px, 2vw, 32px); }
.headline-created { background: #673dd1; }
.headline-success { background: #c92562; }
.headline-undo { background: #087456; }
.courtesy {
  position: fixed;
  z-index: 6;
  padding: 7px 14px;
  border: 1px solid #12295029;
  border-radius: 20px;
  background: #fff;
  color: #122950;
  font-size: clamp(16px, 1.1vw, 24px);
  white-space: nowrap;
  font-weight: 700;
  box-shadow: 0 3px 14px #071b4533;
  animation: courtesy-in .18s ease-out both;
}
.confetti {
  position: fixed;
  z-index: 5;
  left: var(--x);
  top: -22px;
  width: 9px;
  height: 16px;
  border-radius: 2px;
  background: #ff315d;
  animation: confetti-fall 1s cubic-bezier(.17,.67,.4,1) var(--delay) forwards;
}
:host([data-quiet]) .chaos-layer,
:host([data-selecting]) .chaos-layer { display: none; }
@keyframes danmaku-cross { to { transform: translate3d(-100%, 0, 0); } }
@keyframes headline-in { from { opacity: 0; scale: .76; } to { opacity: 1; scale: 1; } }
@keyframes headline-out { to { opacity: 0; scale: 1.08; } }
@keyframes courtesy-in { from { opacity: 0; translate: 0 7px; } }
@keyframes confetti-fall { to { translate: var(--drift) 105vh; rotate: 540deg; opacity: .85; } }
@media (prefers-reduced-motion: reduce) {
  .wave, .danmaku, .headline, .headline-text, .confetti, .courtesy { display: none !important; animation: none !important; }
}
`
  });

  globalThis.KokodaStyles = Object.freeze({
    apply(shadow, kind) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css[kind]);
      shadow.adoptedStyleSheets = [sheet];
    }
  });
})();
