(() => {
  'use strict';
  if (globalThis.KokodaDetector) return;

  const SELECTOR = 'button,a,[role="button"],[aria-label],[title],[alt],div,span,svg,input';
  const INPUT_ACTION = 'input[type="button"],input[type="submit"]';
  const ACTION = 'button,a,[role="button"],' + INPUT_ACTION;
  const CLOSE = /(?:^|[\s_-])(?:close|dismiss)(?:$|[\s_-])|閉じる/i;
  const SYMBOL = /^[×✕✖✗✘⨯╳]$/;
  const CONTEXT = /(?:^|[\s_-])(?:modal|dialog|popup|popover|overlay|ad|ads|advertisement)(?:$|[\s_-])/i;

  const label = element => [element.id, typeof element.className === 'string' ? element.className : element.getAttribute('class')].join(' ');

  const PRIVATE_TEXT = 'input,textarea,select,script,style,[contenteditable]';
  function labelContent(element, visibleOnly) {
    // Bound both text and descendant labels. Never read an input's live value.
    if (element.matches(INPUT_ACTION)) return { text: (element.getAttribute('value') || '').slice(0, 100), childNamed: false };
    const readNames = element.matches(ACTION);
    const readText = element.children.length <= 2 || readNames;
    if (!readText && !readNames) return { text: '', childNamed: false };
    let text = '', visited = 0, childNamed = false;
    const walk = (node, hiddenText = false) => {
      if (++visited > 32 || text.length > 100) return;
      if (node.nodeType === 3) {
        if (readText && !hiddenText) text += (node.nodeValue || '').slice(0, 101 - text.length);
        return;
      }
      if (!(node instanceof Element)) return;
      if (node !== element) {
        if (node.matches(PRIVATE_TEXT)) return;
        if (visibleOnly) {
          if (node.matches('[hidden],[inert],[aria-hidden="true"]')) return;
          const style = getComputedStyle(node);
          if (style.display === 'none' || Number.parseFloat(style.opacity) === 0) return;
          hiddenText = style.visibility === 'hidden' || style.visibility === 'collapse';
        }
        if (readNames && !hiddenText) childNamed ||= ['aria-label', 'title', 'alt'].some(name => {
          const value = node.getAttribute(name) || '';
          return CLOSE.test(value) || SYMBOL.test(value.trim());
        });
      }
      // Do not require a box: clipped accessible labels and display:contents are valid.
      // Visibility may be restored by a descendant; display:none/opacity:0 cannot be.
      for (const child of node.childNodes || []) { walk(child, hiddenText); if (visited > 32 || text.length > 100) break; }
    };
    walk(element);
    return visited > 32 || text.length > 100 ? { text: '', childNamed: false } : { text: text.trim(), childNamed };
  }

  function evidence(element, visibleOnly = false) {
    if ((element.matches('input') && !element.matches(INPUT_ACTION)) || element.closest('textarea,select,[contenteditable]')) {
      return { named: false, classed: false, exact: false, text: '' };
    }
    const attributes = [...element.attributes].filter(attribute =>
      ['aria-label', 'title', 'alt'].includes(attribute.name) || attribute.name.startsWith('data-'));
    const named = attributes.some(attribute =>
      CLOSE.test(attribute.value) || SYMBOL.test(attribute.value.trim()) || CLOSE.test(attribute.name));
    // Candidate discovery remains conservative so ancestor CSS changes can reveal
    // a previously hidden label without requiring a full subtree rescan.
    const { text, childNamed } = labelContent(element, visibleOnly);
    const exact = SYMBOL.test(text) || /^(close|dismiss|閉じる)[!！。\s]*$/i.test(text);
    return {
      named: named || !!childNamed,
      classed: CLOSE.test(label(element).replace(/([a-z])([A-Z])/g, '$1-$2')),
      exact,
      text
    };
  }

  function visibleRect(element) {
    if (!element.isConnected || element.closest('[hidden],[inert],[aria-hidden="true"]')) return null;
    if (typeof element.checkVisibility === 'function' && !element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return null;
    const rect = element.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1 || rect.bottom <= 0 || rect.right <= 0 || rect.top >= innerHeight || rect.left >= innerWidth) return null;
    return rect;
  }

  function assess(element) {
    const rect = visibleRect(element);
    if (!rect || element.matches(':disabled') || element.closest('[aria-disabled="true"]')) return null;
    const proof = evidence(element, true);
    const style = getComputedStyle(element);
    const clickable = element.matches(ACTION) || element.hasAttribute('onclick') || element.tabIndex >= 0 || style.cursor === 'pointer';
    let parent = element.parentElement;
    let context = null;
    for (let depth = 0; parent && depth < 7; depth += 1, parent = parent.parentElement) {
      if (parent.matches('dialog,[role="dialog"],[aria-modal="true"]') || CONTEXT.test(label(parent))) {
        context = parent;
        break;
      }
    }
    const small = rect.width <= 96 && rect.height <= 64;
    if (!(proof.named || proof.classed || proof.exact) || (!clickable && !(context && small && (proof.named || proof.classed)))) return null;
    if (!proof.named && !proof.classed && (!small || !clickable)) return null;
    if (rect.width > 240 || rect.height > 120 || (!proof.named && proof.text.length > 40)) return null;

    let score = (proof.named ? 7 : 0) + (proof.classed ? 5 : 0) + (proof.exact ? 4 : 0) +
      (clickable ? 3 : 0) + (small ? 2 : 0);
    let contextCorner = false;
    if (context) {
      score += 3;
      const parentRect = context.getBoundingClientRect();
      contextCorner = rect.top - parentRect.top < 72 && parentRect.right - rect.right < 72;
      if (contextCorner) score += 3;
    }
    if (rect.left > innerWidth * 0.7 && rect.top < innerHeight * 0.3) score += 1;
    if (['absolute', 'fixed'].includes(style.position)) score += 1;
    if (Number.parseInt(style.zIndex, 10) >= 100) score += 1;
    if (score < 9) return null;
    return { element, rect, score, context, contextCorner, proof, clickable, small };
  }

  function shouldHighlight(candidate, mode) {
    if (!candidate) return false;
    if (mode === 'highlight') return true;
    // Normal mode intentionally requires dialog/modal/popup/ad-like context.
    // This is a heuristic, not a claim that the ancestor is certainly an advertisement.
    return mode === 'normal' && !!candidate.context;
  }

  globalThis.KokodaDetector = Object.freeze({ SELECTOR, ACTION, evidence, visibleRect, assess, shouldHighlight });
})();
