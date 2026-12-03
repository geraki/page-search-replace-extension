/**
 * Content Script for Page Search & Replace (Phase 1 — MVP)
 * Safely traverses visible DOM Text Nodes using TreeWalker without breaking
 * HTML structure or event listeners, and maintains a multi-step Undo stack.
 */

(() => {
  // Prevent duplicate message listeners if injected multiple times on the same tab
  if (window.__pageSearchReplaceLoaded) {
    return;
  }
  window.__pageSearchReplaceLoaded = true;

  // Multi-step Undo history stored in memory for the lifetime of the page
  const undoStack = [];

  // Tags whose inner text must never be modified
  const IGNORED_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'SVG',
    'IFRAME',
    'OBJECT',
    'EMBED',
    'HEAD',
    'TITLE'
  ]);

  /**
   * Escapes special RegExp characters in plain-text search queries.
   * @param {string} str
   * @returns {string}
   */
  function escapeRegExp(str) {
    return str.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  }

  /**
   * Builds a Unicode-aware RegExp (supports Greek and all non-ASCII scripts).
   * Standard JS \b only works for ASCII, so we use Unicode property escapes.
   * @param {string} findText
   * @param {boolean} caseSensitive
   * @param {boolean} wholeWord
   * @returns {RegExp}
   */
  function buildSearchRegex(findText, caseSensitive, wholeWord) {
    const escaped = escapeRegExp(findText);
    let pattern = escaped;

    if (wholeWord) {
      const startsWithWordChar = /^[\p{L}\p{N}_]/u.test(findText);
      const endsWithWordChar = /[\p{L}\p{N}_]$/u.test(findText);
      const prefix = startsWithWordChar ? '(?<![\\p{L}\\p{N}_])' : '';
      const suffix = endsWithWordChar ? '(?![\\p{L}\\p{N}_])' : '';
      pattern = prefix + escaped + suffix;
    }

    const flags = caseSensitive ? 'gu' : 'giu';
    return new RegExp(pattern, flags);
  }

  /**
   * Checks whether an element is visually rendered on the page.
   * @param {Element|null} element
   * @returns {boolean}
   */
  function isElementVisible(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }

    let current = element;
    while (current && current !== document.documentElement) {
      if (IGNORED_TAGS.has(current.tagName)) {
        return false;
      }

      const style = window.getComputedStyle(current);
      if (
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse' ||
        parseFloat(style.opacity) === 0
      ) {
        return false;
      }

      current = current.parentElement;
    }

    return true;
  }

  /**
   * Performs safe Search & Replace across visible Text Nodes and optional form fields.
   * @param {object} options
   */
  function performReplaceAll({ findText, replaceText, caseSensitive, wholeWord, includeForms }) {
    const regex = buildSearchRegex(findText, caseSensitive, wholeWord);
    const changes = [];
    let totalReplacements = 0;

    // 1. Traverse all visible Text Nodes via TreeWalker
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT,
      {
        acceptNode(node) {
          if (!node.nodeValue || !node.nodeValue.trim()) {
            return NodeFilter.FILTER_REJECT;
          }
          const parent = node.parentElement;
          if (!parent || !isElementVisible(parent)) {
            return NodeFilter.FILTER_REJECT;
          }
          return NodeFilter.FILTER_ACCEPT;
        }
      }
    );

    // Collect nodes first to avoid mutating the tree while walking
    const textNodes = [];
    let currentNode;
    while ((currentNode = walker.nextNode())) {
      textNodes.push(currentNode);
    }

    for (const node of textNodes) {
      const original = node.nodeValue;
      let matchCount = 0;

      // Use function replacer so '$' sequences in replaceText are inserted literally
      const updated = original.replace(regex, () => {
        matchCount += 1;
        return replaceText;
      });

      if (matchCount > 0 && updated !== original) {
        changes.push({ type: 'text', node, originalValue: original });
        node.nodeValue = updated;
        totalReplacements += matchCount;
      }
    }

    // 2. Optionally process visible text inputs and textareas
    if (includeForms) {
      const formFields = document.querySelectorAll(
        'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"]'
      );

      for (const field of formFields) {
        if (field.readOnly || field.disabled || !isElementVisible(field)) {
          continue;
        }

        const original = field.value;
        if (!original) continue;

        let matchCount = 0;
        const updated = original.replace(regex, () => {
          matchCount += 1;
          return replaceText;
        });

        if (matchCount > 0 && updated !== original) {
          changes.push({ type: 'input', element: field, originalValue: original });
          field.value = updated;
          // Dispatch input event so reactive frameworks (React/Vue) detect the change
          field.dispatchEvent(new Event('input', { bubbles: true }));
          totalReplacements += matchCount;
        }
      }
    }

    if (changes.length > 0) {
      undoStack.push(changes);
    }

    return {
      ok: true,
      replacements: totalReplacements,
      nodesModified: changes.length,
      undoSteps: undoStack.length
    };
  }

  /**
   * Reverts the most recent batch of replacements.
   */
  function performUndo() {
    if (undoStack.length === 0) {
      return { ok: false, error: 'Δεν υπάρχει ιστορικό για αναίρεση.', undoSteps: 0 };
    }

    const lastBatch = undoStack.pop();
    let restoredNodes = 0;

    for (const entry of lastBatch) {
      if (entry.type === 'text' && entry.node) {
        entry.node.nodeValue = entry.originalValue;
        restoredNodes += 1;
      } else if (entry.type === 'input' && entry.element) {
        entry.element.value = entry.originalValue;
        entry.element.dispatchEvent(new Event('input', { bubbles: true }));
        restoredNodes += 1;
      }
    }

    return {
      ok: true,
      restoredNodes,
      undoSteps: undoStack.length
    };
  }

  // Listen for commands from popup.js
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    try {
      if (message.action === 'GET_STATUS') {
        sendResponse({ ok: true, undoSteps: undoStack.length });
        return;
      }

      if (message.action === 'REPLACE_ALL') {
        sendResponse(performReplaceAll(message));
        return;
      }

      if (message.action === 'UNDO') {
        sendResponse(performUndo());
        return;
      }

      sendResponse({ ok: false, error: 'Άγνωστη εντολή.' });
    } catch (error) {
      sendResponse({ ok: false, error: error.message || 'Εσωτερικό σφάλμα.' });
    }
  });
})();
