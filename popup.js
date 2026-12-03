/**
 * Popup Controller for Page Search & Replace (Manifest V3)
 * Injects content.js on demand into the active tab and communicates via messages.
 */

const findInput = document.getElementById('findInput');
const replaceInput = document.getElementById('replaceInput');
const caseSensitiveEl = document.getElementById('caseSensitive');
const wholeWordEl = document.getElementById('wholeWord');
const includeFormsEl = document.getElementById('includeForms');
const replaceBtn = document.getElementById('replaceBtn');
const undoBtn = document.getElementById('undoBtn');
const undoBadge = document.getElementById('undoBadge');
const statusEl = document.getElementById('status');

/**
 * Updates the status bar message and visual tone.
 * @param {string} message
 * @param {'neutral'|'success'|'error'} type
 */
function setStatus(message, type = 'neutral') {
  statusEl.textContent = message;
  statusEl.className = 'status' + (type !== 'neutral' ? ' ' + type : '');
}

/**
 * Updates the Undo button state and badge count.
 * @param {number} undoSteps
 */
function updateUndoUI(undoSteps = 0) {
  undoBadge.textContent = 'Undo: ' + undoSteps;
  undoBtn.disabled = undoSteps <= 0;
}

/**
 * Retrieves the currently active tab and verifies it allows script injection.
 * @returns {Promise<chrome.tabs.Tab>}
 */
async function getInjectableTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!tab || !tab.id) {
    throw new Error('Δεν βρέθηκε ενεργή καρτέλα.');
  }

  const url = tab.url || '';
  const restricted = /^(chrome|edge|about|chrome-extension):/i.test(url) ||
    url.startsWith('https://chrome.google.com/webstore') ||
    url.startsWith('https://chromewebstore.google.com');

  if (restricted) {
    throw new Error('Ο Chrome δεν επιτρέπει αλλαγές σε αυτή τη σελίδα συστήματος.');
  }

  return tab;
}

/**
 * Ensures content.js is injected into the active tab and sends a message to it.
 * @param {object} payload
 */
async function sendToActiveTab(payload) {
  const tab = await getInjectableTab();

  // Dynamic injection using activeTab + scripting (idempotent via guard in content.js)
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['content.js']
  });

  return chrome.tabs.sendMessage(tab.id, payload);
}

/**
 * Triggers Replace All on the active tab.
 */
async function handleReplace() {
  const findText = findInput.value;
  const replaceText = replaceInput.value;

  if (!findText) {
    setStatus('Πληκτρολόγησε πρώτα το κείμενο αναζήτησης.', 'error');
    findInput.focus();
    return;
  }

  try {
    const response = await sendToActiveTab({
      action: 'REPLACE_ALL',
      findText,
      replaceText,
      caseSensitive: caseSensitiveEl.checked,
      wholeWord: wholeWordEl.checked,
      includeForms: includeFormsEl.checked
    });

    if (!response || !response.ok) {
      throw new Error(response?.error || 'Αποτυχία αντικατάστασης.');
    }

    updateUndoUI(response.undoSteps);

    if (response.replacements === 0) {
      setStatus('Δεν βρέθηκαν αντιστοιχίες στη σελίδα.', 'neutral');
    } else {
      setStatus(
        `Έγιναν ${response.replacements} αντικαταστάσεις σε ${response.nodesModified} σημεία.`,
        'success'
      );
    }
  } catch (err) {
    setStatus(err.message || 'Προέκυψε σφάλμα.', 'error');
  }
}

/**
 * Triggers Undo of the last replacement batch on the active tab.
 */
async function handleUndo() {
  try {
    const response = await sendToActiveTab({ action: 'UNDO' });

    if (!response || !response.ok) {
      throw new Error(response?.error || 'Δεν υπάρχουν αλλαγές για αναίρεση.');
    }

    updateUndoUI(response.undoSteps);
    setStatus(`Επαναφέρθηκαν ${response.restoredNodes} σημεία.`, 'success');
  } catch (err) {
    setStatus(err.message || 'Αποτυχία αναίρεσης.', 'error');
  }
}

/**
 * Syncs existing undo history count when the popup opens.
 */
async function initPopup() {
  try {
    const response = await sendToActiveTab({ action: 'GET_STATUS' });
    if (response && response.ok) {
      updateUndoUI(response.undoSteps);
    }
  } catch {
    // Silently ignore on restricted pages until the user interacts
  }
}

// Event Listeners
replaceBtn.addEventListener('click', handleReplace);
undoBtn.addEventListener('click', handleUndo);

[findInput, replaceInput].forEach((input) => {
  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      handleReplace();
    }
  });
});

initPopup();
