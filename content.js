/**
 * Content Script for Page Search & Replace (Phase 2)
 * Features:
 *  - Safe TreeWalker DOM traversal (ignores script/style/hidden nodes)
 *  - Regex mode with syntax validation & capture group ($1, $2) support
 *  - Highlight preview (<mark>) with Prev/Next navigation & Replace Next
 *  - Multi-step Undo stack
 *  - Automatic per-domain rules execution on page load via chrome.storage.local
 */

(() => {
  if (window.__pageSearchReplaceLoaded) {
    return;
  }
  window.__pageSearchReplaceLoaded = true;

  const STORAGE_KEY = 'psr_domain_rules';
  const STYLE_ID = 'psr-highlight-style';

  const undoStack = [];
  let highlightMarks = [];
  let activeMarkIndex = -1;

  const IGNORED_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE',
    'SVG', 'IFRAME', 'OBJECT', 'EMBED', 'HEAD', 'TITLE'
  ]);

  function escapeRegExp(str) {
    return str.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  }

  /**
   * Builds a Unicode-aware RegExp from plain text or raw Regex pattern.
   */
  function buildSearchRegex({ findText, caseSensitive, wholeWord, useRegex }) {
    const flags = caseSensitive ? 'gu' : 'giu';

    if (useRegex) {
      try {
        return new RegExp(findText, flags);
      } catch (err) {
        throw new Error('Invalid Regex: ' + err.message);
      }
    }

    const escaped = escapeRegExp(findText);
    let pattern = escaped;

    if (wholeWord) {
      const startsWithWordChar = /^[\p{L}\p{N}_]/u.test(findText);
      const endsWithWordChar = /[\p{L}\p{N}_]$/u.test(findText);
      const prefix = startsWithWordChar ? '(?<![\\p{L}\\p{N}_])' : '';
      const suffix = endsWithWordChar ? '(?![\\p{L}\\p{N}_])' : '';
      pattern = prefix + escaped + suffix;
    }

    return new RegExp(pattern, flags);
  }

  function isElementVisible(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) {
      return false;
    }

    let current = element;
    while (current && current !== document.documentElement) {
      if (IGNORED_TAGS.has(current.tagName)) return false;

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

  function ensureHighlightStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      mark[data-psr-mark="1"] {
        background: #fde047 !important;
        color: #0f172a !important;
        border-radius: 3px !important;
        padding: 0 1px !important;
        box-shadow: 0 0 0 1px rgba(202, 138, 4, 0.35) !important;
      }
      mark[data-psr-mark="1"][data-psr-active="1"] {
        background: #f97316 !important;
        color: #ffffff !important;
        box-shadow: 0 0 0 2px rgba(249, 115, 22, 0.5) !important;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function collectVisibleTextNodes() {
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

    const nodes = [];
    let current;
    while ((current = walker.nextNode())) {
      nodes.push(current);
    }
    return nodes;
  }

  /**
   * Unwraps all highlight <mark> tags and restores clean text nodes.
   */
  function clearHighlights() {
    const parents = new Set();
    const marks = document.querySelectorAll('mark[data-psr-mark="1"]');
    for (const mark of marks) {
      const parent = mark.parentNode;
      if (parent) {
        parent.replaceChild(document.createTextNode(mark.textContent || ''), mark);
        parents.add(parent);
      }
    }
    parents.forEach((p) => p.normalize());
    highlightMarks = [];
    activeMarkIndex = -1;
    return { ok: true, totalMatches: 0, activeIndex: 0 };
  }

  function setActiveMark(index) {
    highlightMarks.forEach((m) => m.removeAttribute('data-psr-active'));
    if (highlightMarks.length === 0) {
      activeMarkIndex = -1;
      return;
    }
    activeMarkIndex = ((index % highlightMarks.length) + highlightMarks.length) % highlightMarks.length;
    const active = highlightMarks[activeMarkIndex];
    active.setAttribute('data-psr-active', '1');
    active.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
  }

  /**
   * Highlights all matches in visible Text Nodes using <mark> elements.
   */
  function highlightMatches(options) {
    clearHighlights();
    ensureHighlightStyles();

    const regex = buildSearchRegex(options);
    const textNodes = collectVisibleTextNodes();

    for (const node of textNodes) {
      const text = node.nodeValue;
      regex.lastIndex = 0;

      let match;
      let lastIndex = 0;
      let hasMatch = false;
      const fragment = document.createDocumentFragment();

      while ((match = regex.exec(text)) !== null) {
        if (match[0].length === 0) {
          regex.lastIndex += 1;
          continue;
        }

        hasMatch = true;
        if (match.index > lastIndex) {
          fragment.appendChild(document.createTextNode(text.slice(lastIndex, match.index)));
        }

        const mark = document.createElement('mark');
        mark.setAttribute('data-psr-mark', '1');
        mark.textContent = match[0];
        fragment.appendChild(mark);
        highlightMarks.push(mark);

        lastIndex = match.index + match[0].length;
      }

      if (hasMatch) {
        if (lastIndex < text.length) {
          fragment.appendChild(document.createTextNode(text.slice(lastIndex)));
        }
        node.parentNode.replaceChild(fragment, node);
      }
    }

    if (highlightMarks.length > 0) {
      setActiveMark(0);
    }

    return {
      ok: true,
      totalMatches: highlightMarks.length,
      activeIndex: highlightMarks.length > 0 ? activeMarkIndex + 1 : 0
    };
  }

  function navigateMatch(direction) {
    highlightMarks = highlightMarks.filter((m) => m.isConnected);
    if (highlightMarks.length === 0) {
      activeMarkIndex = -1;
      return { ok: true, totalMatches: 0, activeIndex: 0 };
    }
    setActiveMark(activeMarkIndex + (direction >= 0 ? 1 : -1));
    return {
      ok: true,
      totalMatches: highlightMarks.length,
      activeIndex: activeMarkIndex + 1
    };
  }

  /**
   * Replaces only the currently highlighted match (step-by-step).
   */
  function performReplaceNext(options) {
    highlightMarks = highlightMarks.filter((m) => m.isConnected);

    if (highlightMarks.length === 0) {
      const res = highlightMatches(options);
      if (res.totalMatches === 0) {
        return { ok: false, error: 'No matches found on this page.' };
      }
      return {
        ok: true,
        highlightedOnly: true,
        remainingMatches: res.totalMatches,
        activeIndex: res.activeIndex,
        undoSteps: undoStack.length
      };
    }

    const mark = highlightMarks[activeMarkIndex];
    const originalText = mark.textContent || '';
    let newText = options.replaceText;

    if (options.useRegex) {
      const singleRegex = new RegExp(options.findText, options.caseSensitive ? 'u' : 'iu');
      newText = originalText.replace(singleRegex, options.replaceText);
    }

    const replacementNode = document.createTextNode(newText);
    mark.parentNode.replaceChild(replacementNode, mark);
    undoStack.push([{ type: 'text', node: replacementNode, originalValue: originalText }]);

    highlightMarks.splice(activeMarkIndex, 1);
    if (highlightMarks.length > 0) {
      setActiveMark(activeMarkIndex >= highlightMarks.length ? 0 : activeMarkIndex);
    } else {
      activeMarkIndex = -1;
    }

    return {
      ok: true,
      highlightedOnly: false,
      remainingMatches: highlightMarks.length,
      activeIndex: highlightMarks.length > 0 ? activeMarkIndex + 1 : 0,
      undoSteps: undoStack.length
    };
  }

  /**
   * Performs safe Search & Replace across all visible Text Nodes and optional form fields.
   */
  function performReplaceAll(options) {
    clearHighlights();
    const regex = buildSearchRegex(options);
    const changes = [];
    let totalReplacements = 0;

    const applyReplace = (sourceText) => {
      let count = 0;
      const updated = sourceText.replace(regex, (...args) => {
        const matchStr = args[0];
        if (matchStr.length === 0) return matchStr;
        count += 1;
        if (!options.useRegex) return options.replaceText;
        const singleRegex = new RegExp(options.findText, options.caseSensitive ? 'u' : 'iu');
        return matchStr.replace(singleRegex, options.replaceText);
      });
      return { updated, count };
    };

    const textNodes = collectVisibleTextNodes();
    for (const node of textNodes) {
      const original = node.nodeValue;
      const { updated, count } = applyReplace(original);
      if (count > 0 && updated !== original) {
        changes.push({ type: 'text', node, originalValue: original });
        node.nodeValue = updated;
        totalReplacements += count;
      }
    }

    if (options.includeForms) {
      const formFields = document.querySelectorAll(
        'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"]'
      );

      for (const field of formFields) {
        if (field.readOnly || field.disabled || !isElementVisible(field) || !field.value) {
          continue;
        }
        const original = field.value;
        const { updated, count } = applyReplace(original);
        if (count > 0 && updated !== original) {
          changes.push({ type: 'input', element: field, originalValue: original });
          field.value = updated;
          field.dispatchEvent(new Event('input', { bubbles: true }));
          totalReplacements += count;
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

  function performUndo() {
    if (undoStack.length === 0) {
      return { ok: false, error: 'No undo history available.', undoSteps: 0 };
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

    return { ok: true, restoredNodes, undoSteps: undoStack.length };
  }

  /**
   * Loads and executes enabled auto-replace rules for the current hostname.
   */
  async function applySavedDomainRules() {
    if (!chrome.storage || !chrome.storage.local) {
      return { ok: true, rulesApplied: 0, replacements: 0, undoSteps: undoStack.length };
    }

    const hostname = window.location.hostname;
    const data = await chrome.storage.local.get(STORAGE_KEY);
    const rules = (data[STORAGE_KEY] && data[STORAGE_KEY][hostname]) || [];
    const enabledRules = rules.filter((r) => r.enabled && r.findText);

    let totalReplacements = 0;
    for (const rule of enabledRules) {
      try {
        const res = performReplaceAll(rule);
        totalReplacements += res.replacements || 0;
      } catch {
        // Skip invalid rules gracefully
      }
    }

    return {
      ok: true,
      rulesApplied: enabledRules.length,
      replacements: totalReplacements,
      undoSteps: undoStack.length
    };
  }

  // Message Listener
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    try {
      if (message.action === 'GET_STATUS') {
        highlightMarks = highlightMarks.filter((m) => m.isConnected);
        sendResponse({
          ok: true,
          undoSteps: undoStack.length,
          totalMatches: highlightMarks.length,
          activeIndex: highlightMarks.length > 0 ? activeMarkIndex + 1 : 0
        });
        return;
      }
      if (message.action === 'HIGHLIGHT_MATCHES') {
        sendResponse(highlightMatches(message));
        return;
      }
      if (message.action === 'NAVIGATE_MATCH') {
        sendResponse(navigateMatch(message.direction));
        return;
      }
      if (message.action === 'CLEAR_HIGHLIGHTS') {
        sendResponse(clearHighlights());
        return;
      }
      if (message.action === 'REPLACE_NEXT') {
        sendResponse(performReplaceNext(message));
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
      if (message.action === 'APPLY_DOMAIN_RULES') {
        applySavedDomainRules().then(sendResponse);
        return true; // Keep message channel open for async response
      }

      sendResponse({ ok: false, error: 'Unknown command.' });
    } catch (error) {
      sendResponse({ ok: false, error: error.message || 'Internal error.' });
    }
  });

  // Auto-run saved rules for this domain when the page loads
  applySavedDomainRules();
})();
