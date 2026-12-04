/**
 * Popup Controller for Page Search & Replace (Phase 2 — Manifest V3)
 * Handles Regex validation, Highlight & Step-by-Step Replace, Undo,
 * and persistent per-domain auto-replace rules stored in chrome.storage.local.
 */

const STORAGE_KEY = 'psr_domain_rules';

const findInput = document.getElementById('findInput');
const replaceInput = document.getElementById('replaceInput');
const caseSensitiveEl = document.getElementById('caseSensitive');
const wholeWordEl = document.getElementById('wholeWord');
const wholeWordLabel = document.getElementById('wholeWordLabel');
const useRegexEl = document.getElementById('useRegex');
const includeFormsEl = document.getElementById('includeForms');

const highlightBtn = document.getElementById('highlightBtn');
const matchCounterEl = document.getElementById('matchCounter');
const prevBtn = document.getElementById('prevBtn');
const nextBtn = document.getElementById('nextBtn');
const clearBtn = document.getElementById('clearBtn');

const replaceNextBtn = document.getElementById('replaceNextBtn');
const replaceBtn = document.getElementById('replaceBtn');
const undoBtn = document.getElementById('undoBtn');
const undoBadge = document.getElementById('undoBadge');
const statusEl = document.getElementById('status');

const rulesCountEl = document.getElementById('rulesCount');
const currentDomainEl = document.getElementById('currentDomain');
const saveRuleBtn = document.getElementById('saveRuleBtn');
const rulesListEl = document.getElementById('rulesList');
const runRulesBtn = document.getElementById('runRulesBtn');

let activeHostname = null;

function setStatus(message, type = 'neutral') {
  statusEl.textContent = message;
  statusEl.className = 'status' + (type !== 'neutral' ? ' ' + type : '');
}

function updateUndoUI(undoSteps = 0) {
  undoBadge.textContent = 'Undo: ' + undoSteps;
  undoBtn.disabled = undoSteps <= 0;
}

function updateHighlightUI(activeIndex = 0, totalMatches = 0) {
  matchCounterEl.textContent = `${activeIndex} / ${totalMatches}`;
  const hasMatches = totalMatches > 0;
  prevBtn.disabled = !hasMatches;
  nextBtn.disabled = !hasMatches;
  clearBtn.disabled = !hasMatches;
}

function getSearchOptions() {
  return {
    findText: findInput.value,
    replaceText: replaceInput.value,
    caseSensitive: caseSensitiveEl.checked,
    wholeWord: !useRegexEl.checked && wholeWordEl.checked,
    useRegex: useRegexEl.checked,
    includeForms: includeFormsEl.checked
  };
}

/**
 * Validates regex syntax before sending to content script.
 */
function validateQuery(options) {
  if (!options.findText) {
    throw new Error('Please enter text to search for first.');
  }
  if (options.useRegex) {
    try {
      new RegExp(options.findText, options.caseSensitive ? 'gu' : 'giu');
    } catch (err) {
      throw new Error('Invalid Regex: ' + err.message);
    }
  }
}

async function getInjectableTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.id) {
    throw new Error('No active tab found.');
  }

  const url = tab.url || '';
  const restricted = /^(chrome|edge|about|chrome-extension):/i.test(url) ||
    url.startsWith('https://chrome.google.com/webstore') ||
    url.startsWith('https://chromewebstore.google.com');

  if (restricted) {
    throw new Error('Chrome restricts extensions from modifying this system page.');
  }

  return tab;
}

async function sendToActiveTab(payload) {
  const tab = await getInjectableTab();

  // Ensure content.js is present (idempotent guard inside content.js)
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['content.js']
  });

  return chrome.tabs.sendMessage(tab.id, payload);
}

/* ---------------- Search, Highlight & Replace Handlers ---------------- */

async function handleHighlight() {
  try {
    const options = getSearchOptions();
    validateQuery(options);

    const res = await sendToActiveTab({ action: 'HIGHLIGHT_MATCHES', ...options });
    if (!res || !res.ok) throw new Error(res?.error || 'Failed to highlight matches.');

    updateHighlightUI(res.activeIndex, res.totalMatches);
    if (res.totalMatches === 0) {
      setStatus('No matches found to highlight.', 'neutral');
    } else {
      setStatus(`Highlighted ${res.totalMatches} match(es).`, 'success');
    }
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

async function handleNavigate(direction) {
  try {
    const res = await sendToActiveTab({ action: 'NAVIGATE_MATCH', direction });
    if (!res || !res.ok) throw new Error(res?.error || 'Navigation failed.');
    updateHighlightUI(res.activeIndex, res.totalMatches);
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

async function handleClearHighlights() {
  try {
    const res = await sendToActiveTab({ action: 'CLEAR_HIGHLIGHTS' });
    if (res && res.ok) {
      updateHighlightUI(0, 0);
      setStatus('Highlights cleared.', 'neutral');
    }
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

async function handleReplaceNext() {
  try {
    const options = getSearchOptions();
    validateQuery(options);

    const res = await sendToActiveTab({ action: 'REPLACE_NEXT', ...options });
    if (!res || !res.ok) throw new Error(res?.error || 'No next match found.');

    updateUndoUI(res.undoSteps);
    updateHighlightUI(res.activeIndex, res.remainingMatches);

    if (res.highlightedOnly) {
      setStatus(`Highlighted ${res.remainingMatches} match(es). Click Replace Next again to replace.`, 'neutral');
    } else {
      setStatus(`Replaced 1 match (${res.remainingMatches} remaining).`, 'success');
    }
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

async function handleReplaceAll() {
  try {
    const options = getSearchOptions();
    validateQuery(options);

    const res = await sendToActiveTab({ action: 'REPLACE_ALL', ...options });
    if (!res || !res.ok) throw new Error(res?.error || 'Replacement failed.');

    updateUndoUI(res.undoSteps);
    updateHighlightUI(0, 0);

    if (res.replacements === 0) {
      setStatus('No matches found on this page.', 'neutral');
    } else {
      setStatus(
        `Replaced ${res.replacements} occurrence(s) across ${res.nodesModified} node(s).`,
        'success'
      );
    }
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

async function handleUndo() {
  try {
    const res = await sendToActiveTab({ action: 'UNDO' });
    if (!res || !res.ok) throw new Error(res?.error || 'Nothing to undo.');

    updateUndoUI(res.undoSteps);
    setStatus(`Restored ${res.restoredNodes} node(s).`, 'success');
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

/* ---------------- Persistent Domain Auto-Replace Rules ---------------- */

async function loadAllRules() {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  return data[STORAGE_KEY] || {};
}

async function saveAllRules(allRules) {
  await chrome.storage.local.set({ [STORAGE_KEY]: allRules });
}

async function renderRulesUI() {
  if (!activeHostname) {
    rulesCountEl.textContent = '0';
    rulesListEl.innerHTML = '<div class="rules-empty">Unavailable on this page.</div>';
    saveRuleBtn.disabled = true;
    runRulesBtn.disabled = true;
    return;
  }

  const allRules = await loadAllRules();
  const domainRules = allRules[activeHostname] || [];
  rulesCountEl.textContent = String(domainRules.length);
  rulesListEl.innerHTML = '';

  if (domainRules.length === 0) {
    rulesListEl.innerHTML = '<div class="rules-empty">No saved rules for this domain yet.</div>';
    runRulesBtn.disabled = true;
    return;
  }

  runRulesBtn.disabled = false;

  for (const rule of domainRules) {
    const item = document.createElement('div');
    item.className = 'rule-item';

    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.checked = rule.enabled;
    toggle.addEventListener('change', async () => {
      rule.enabled = toggle.checked;
      await saveAllRules(allRules);
      setStatus(rule.enabled ? 'Rule enabled.' : 'Rule disabled.', 'neutral');
    });

    const info = document.createElement('div');
    info.className = 'rule-info';

    const text = document.createElement('div');
    text.className = 'rule-text';
    text.textContent = `"${rule.findText}" → "${rule.replaceText}"`;
    info.appendChild(text);

    const tags = document.createElement('div');
    tags.className = 'rule-tags';
    if (rule.useRegex) tags.innerHTML += '<span class="rule-tag">Regex</span>';
    if (rule.caseSensitive) tags.innerHTML += '<span class="rule-tag">Aa</span>';
    if (rule.wholeWord) tags.innerHTML += '<span class="rule-tag">Word</span>';
    if (rule.includeForms) tags.innerHTML += '<span class="rule-tag">Forms</span>';
    info.appendChild(tags);

    const delBtn = document.createElement('button');
    delBtn.className = 'btn secondary icon';
    delBtn.type = 'button';
    delBtn.textContent = '✕';
    delBtn.title = 'Delete rule';
    delBtn.addEventListener('click', async () => {
      allRules[activeHostname] = domainRules.filter((r) => r.id !== rule.id);
      await saveAllRules(allRules);
      await renderRulesUI();
      setStatus('Rule deleted.', 'neutral');
    });

    item.append(toggle, info, delBtn);
    rulesListEl.appendChild(item);
  }
}

async function handleSaveRule() {
  try {
    if (!activeHostname) throw new Error('No valid domain found.');
    const options = getSearchOptions();
    validateQuery(options);

    const allRules = await loadAllRules();
    if (!allRules[activeHostname]) allRules[activeHostname] = [];

    allRules[activeHostname].push({
      id: Date.now().toString(36),
      ...options,
      enabled: true
    });

    await saveAllRules(allRules);
    await renderRulesUI();
    setStatus(`Saved auto-replace rule for ${activeHostname}.`, 'success');
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

async function handleRunRulesNow() {
  try {
    const res = await sendToActiveTab({ action: 'APPLY_DOMAIN_RULES' });
    if (!res || !res.ok) throw new Error(res?.error || 'Failed to apply rules.');

    updateUndoUI(res.undoSteps);
    setStatus(`Applied ${res.rulesApplied} rule(s) (${res.replacements} replacement(s)).`, 'success');
  } catch (err) {
    setStatus(err.message, 'error');
  }
}

/* ---------------- Initialization & UI Events ---------------- */

useRegexEl.addEventListener('change', () => {
  wholeWordEl.disabled = useRegexEl.checked;
  wholeWordLabel.classList.toggle('disabled', useRegexEl.checked);
});

document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => t.classList.remove('active'));
    document.querySelectorAll('.panel').forEach((p) => p.classList.remove('active'));
    tab.classList.add('active');
    document.getElementById('panel-' + tab.dataset.tab).classList.add('active');
  });
});

highlightBtn.addEventListener('click', handleHighlight);
prevBtn.addEventListener('click', () => handleNavigate(-1));
nextBtn.addEventListener('click', () => handleNavigate(1));
clearBtn.addEventListener('click', handleClearHighlights);
replaceNextBtn.addEventListener('click', handleReplaceNext);
replaceBtn.addEventListener('click', handleReplaceAll);
undoBtn.addEventListener('click', handleUndo);
saveRuleBtn.addEventListener('click', handleSaveRule);
runRulesBtn.addEventListener('click', handleRunRulesNow);

[findInput, replaceInput].forEach((input) => {
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') handleReplaceAll();
  });
});

async function initPopup() {
  try {
    const tab = await getInjectableTab();
    activeHostname = new URL(tab.url).hostname;
    currentDomainEl.textContent = activeHostname;
    await renderRulesUI();

    const res = await sendToActiveTab({ action: 'GET_STATUS' });
    if (res && res.ok) {
      updateUndoUI(res.undoSteps);
      updateHighlightUI(res.activeIndex, res.totalMatches);
    }
  } catch {
    currentDomainEl.textContent = 'Unavailable';
    await renderRulesUI();
  }
}

initPopup();
