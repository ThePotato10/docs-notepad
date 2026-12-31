# Docs Notepad

A small notepad that sits in the lower half of the empty space to the right of a Google Doc, leaving the upper half for comments and the Find bar. Each document has its own notes, saved in this browser.

## Install (unpacked)

1. Open `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and choose this folder.
3. Open (or reload) a Google Doc.

After you change any file here, click the reload icon on the extension's card, then reload the Doc tab.

## Use

- **Show/hide:** the › button, the "Notes" tab on the right edge, the extension's toolbar icon, or **Alt/⌥+Shift+N**. You can change the shortcut at `chrome://extensions/shortcuts`.
- **Resize:** drag the top edge of the notepad up or down. The height is remembered for all documents; double-click the edge to reset it.
- **Formatting:** toolbar buttons, plus ⌘/Ctrl+B / I / U, ⌘/Ctrl+Alt+1 for a section header, and ⌘/Ctrl+Shift+8 for bullets.
- **Quotes:** select text in the doc and press ⌘/Ctrl+C. The **❝ Quote** button lights up; click it to add the text as a quote. Click a quote to jump to it in the doc (this opens Docs' Find bar; press Esc to close it). Hover a quote and click × to remove it.

## Notes and limits

- Notes are stored in `chrome.storage.local`, keyed by the document ID. They stay on this computer and are deleted if you remove the extension.
- Docs draws the page on a canvas, so the extension can't read your selection directly. It captures text when you copy it instead.
- Jumping relies on Docs' Find bar. Docs' Find only matches within one paragraph, so for a quote spanning several paragraphs it searches for the longest line. If the text appears more than once, it goes to the first match; press Enter in the Find bar to step through the others.
- This depends on how Google Docs is built internally (element names, keyboard handling). If Google changes that, the quote capture or jump may stop working. The notepad shows a fallback message when the jump fails.
