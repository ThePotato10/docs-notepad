// Relays the toolbar button and keyboard shortcut to the notepad in the active tab.
function toggle(tab) {
  if (!tab || !tab.id) return;
  chrome.tabs.sendMessage(tab.id, { type: 'docs-notepad-toggle' }).catch(() => {
    // Not a Google Doc tab (no content script there): nothing to toggle.
  });
}

chrome.action.onClicked.addListener(toggle);

chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== 'toggle-notepad') return;
  if (!tab) [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  toggle(tab);
});
