// Docs Notepad: a per-document notepad overlaid on the right side of Google Docs.
(() => {
  const DOC_RE = /\/document\/(?:u\/\d+\/)?d\/([^/]+)/;
  const getDocId = () => (location.pathname.match(DOC_RE) || [])[1] || null;
  const noteKey = (id) => `doc:${id}`;
  const UI_KEY = 'ui';
  const HIGHLIGHT = '#fff2a8';
  const DEFAULT_HEIGHT = 0.5; // share of the space beside the doc
  const MIN_HEIGHT = 160;     // px

  let host = null, root = null, panel = null, tab = null, editor = null;
  let statusEl = null, toastEl = null, quoteBtn = null;
  let docId = getDocId();
  let collapsed = false;
  let heightFrac = DEFAULT_HEIGHT;
  let area = { bottom: 0, height: 0 }; // space available to the panel, set by layout()
  let resizing = false;
  let lastCopied = '';
  let saveTimer = null, toastTimer = null;
  let observer = null;
  let findSeq = 0;
  const pendingFinds = new Map();

  // ---------- Keep Google Docs from swallowing our typing ----------
  // Docs listens for keys on the whole page. This listener is registered before Docs'
  // scripts load, so it runs first; for events inside the notepad it handles our own
  // shortcuts and then stops the event from reaching Docs. Default actions (typing,
  // undo, Ctrl+B) still happen.
  const isOurs = (e) => !!(host && e.composedPath().includes(host));
  const shield = (e) => {
    if (!isOurs(e)) return;
    if (e.type === 'keydown') onKeydown(e);
    else if (e.type === 'paste') onPaste(e);
    else if (e.type === 'drop') onDrop(e);
    e.stopImmediatePropagation();
  };
  for (const t of ['keydown', 'keypress', 'keyup', 'beforeinput', 'input', 'paste', 'copy', 'cut',
                   'drop', 'compositionstart', 'compositionupdate', 'compositionend']) {
    window.addEventListener(t, shield, true);
  }

  // ---------- Messages from the page hook and the extension ----------
  window.addEventListener('message', (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'docs-notepad-hook') return;
    if (e.data.type === 'copied') {
      lastCopied = String(e.data.text || '');
      if (quoteBtn) {
        quoteBtn.classList.add('ready');
        quoteBtn.title = `Insert copied text as a quote:\n“${truncate(lastCopied, 120)}”`;
      }
    } else if (e.data.type === 'findResult') {
      const cb = pendingFinds.get(e.data.id);
      if (cb) { pendingFinds.delete(e.data.id); cb(e.data.result); }
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'docs-notepad-toggle' && panel) {
      setCollapsed(!collapsed);
      if (!collapsed) focusEditorEnd();
    }
  });

  // ---------- UI ----------
  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .panel, .tab {
      position: fixed; z-index: 2147483000;
      font-family: 'Google Sans', Roboto, Arial, sans-serif; color: #1f1f1f;
    }
    .panel {
      width: 300px; display: flex; flex-direction: column;
      background: #fff; border: 1px solid #dadce0; border-radius: 12px;
      box-shadow: 0 1px 3px rgba(60,64,67,.15), 0 4px 12px rgba(60,64,67,.12);
      overflow: hidden;
    }
    .resize {
      position: absolute; top: 0; left: 0; right: 0; height: 8px; z-index: 1;
      cursor: ns-resize; touch-action: none; user-select: none;
    }
    .resize::after {
      content: ''; position: absolute; top: 3px; left: 50%; width: 32px; height: 3px;
      margin-left: -16px; border-radius: 2px; background: #dadce0;
    }
    .resize:hover::after, .resize.active::after { background: #0b57d0; }
    .head {
      display: flex; align-items: center; gap: 8px;
      padding: 8px 8px 8px 14px; border-bottom: 1px solid #eceff1;
    }
    .title { font-size: 14px; font-weight: 500; }
    .status { font-size: 11px; color: #80868b; margin-left: auto; }
    .icon {
      border: 0; background: transparent; cursor: pointer; color: #444746;
      width: 28px; height: 28px; border-radius: 50%; font-size: 16px; line-height: 28px; padding: 0;
    }
    .icon:hover { background: #f1f3f4; }
    .toolbar {
      display: flex; align-items: center; gap: 2px; flex-wrap: wrap;
      padding: 4px 8px; border-bottom: 1px solid #eceff1; background: #f8fafd;
    }
    .toolbar button {
      border: 0; background: transparent; cursor: pointer; color: #444746;
      min-width: 28px; height: 28px; padding: 0 6px; border-radius: 6px;
      font: 500 13px 'Google Sans', Roboto, Arial, sans-serif;
    }
    .toolbar button:hover { background: #e9eef6; }
    .toolbar .sep { width: 1px; height: 18px; background: #dadce0; margin: 0 4px; }
    .toolbar .hl { background: ${HIGHLIGHT}; padding: 0 3px; border-radius: 2px; }
    .toolbar .quote { margin-left: auto; position: relative; }
    .toolbar .quote.ready { color: #0b57d0; background: #d3e3fd; }
    .toolbar .quote.ready::after {
      content: ''; position: absolute; top: 4px; right: 3px; width: 6px; height: 6px;
      border-radius: 50%; background: #0b57d0;
    }
    .editor {
      flex: 1; overflow-y: auto; padding: 12px 14px 24px; outline: none;
      font: 15px/1.5 Calibri, Carlito, 'Segoe UI', 'Helvetica Neue', sans-serif; color: #1f1f1f; word-wrap: break-word;
    }
    .editor.empty::before {
      content: attr(data-placeholder); color: #9aa0a6; pointer-events: none; display: block;
      white-space: pre-line;
    }
    .editor.empty > * { display: none; }
    .editor p, .editor div { margin: 0 0 4px; }
    .editor h3 { font-size: 16px; font-weight: 600; margin: 12px 0 4px; color: #0b57d0; }
    .editor h3:first-child { margin-top: 0; }
    .editor ul, .editor ol { margin: 2px 0 6px; padding-left: 22px; }
    .editor blockquote.q {
      position: relative; margin: 6px 0; padding: 6px 24px 6px 10px;
      border-left: 3px solid #0b57d0; background: #f0f4fb; border-radius: 0 6px 6px 0;
      font-style: italic; color: #3c4043; white-space: pre-wrap; cursor: pointer; user-select: text;
    }
    .editor blockquote.q:hover { background: #e3ebf8; }
    .editor blockquote.q.flash { background: #d3e3fd; }
    .editor blockquote.q .qdel {
      position: absolute; top: 2px; right: 4px; font-style: normal; color: #80868b;
      width: 18px; height: 18px; line-height: 18px; text-align: center; border-radius: 50%;
      visibility: hidden; cursor: pointer;
    }
    .editor blockquote.q:hover .qdel { visibility: visible; }
    .editor blockquote.q .qdel:hover { background: #c7d4ea; color: #1f1f1f; }
    .toast {
      position: absolute; left: 10px; right: 10px; bottom: 10px; padding: 8px 10px;
      background: #303134; color: #fff; font-size: 12px; line-height: 1.4; border-radius: 8px;
      opacity: 0; transform: translateY(6px); transition: opacity .15s, transform .15s; pointer-events: none;
    }
    .toast.show { opacity: 1; transform: none; }
    .tab {
      border: 1px solid #dadce0; border-right: 0; background: #fff; cursor: pointer;
      border-radius: 10px 0 0 10px; padding: 12px 6px; color: #444746;
      writing-mode: vertical-rl; font-size: 12px; font-weight: 500; letter-spacing: .5px;
      box-shadow: 0 1px 3px rgba(60,64,67,.2);
    }
    .tab:hover { background: #f1f3f4; }
    .hidden { display: none !important; }
  `;

  const mod = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  const alt = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌥' : 'Alt+';

  function build() {
    if (host) return;
    host = document.createElement('div');
    host.id = 'docs-notepad-host';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>${CSS}</style>
      <div class="panel hidden">
        <div class="resize" title="Drag to resize, double-click to reset"></div>
        <div class="head">
          <span class="title">Notes</span>
          <span class="status"></span>
          <button class="icon collapse" title="Hide notepad (${alt}Shift+N)">›</button>
        </div>
        <div class="toolbar">
          <button data-cmd="heading" title="Section header (${mod}${alt}1)">H</button>
          <button data-cmd="bold" title="Bold (${mod}B)"><b>B</b></button>
          <button data-cmd="italic" title="Italic (${mod}I)"><i>I</i></button>
          <button data-cmd="underline" title="Underline (${mod}U)"><u>U</u></button>
          <button data-cmd="highlight" title="Highlight"><span class="hl">ab</span></button>
          <button data-cmd="list" title="Bulleted list (${mod}Shift+8)">• ≡</button>
          <span class="sep"></span>
          <button data-cmd="quote" class="quote" title="Copy text in the doc first (${mod}C), then click here">❝ Quote</button>
        </div>
        <div class="editor" contenteditable="true" spellcheck="true"></div>
        <div class="toast"></div>
      </div>
      <button class="tab hidden" title="Show notepad (${alt}Shift+N)">Notes</button>
    `;
    panel = root.querySelector('.panel');
    tab = root.querySelector('.tab');
    editor = root.querySelector('.editor');
    statusEl = root.querySelector('.status');
    toastEl = root.querySelector('.toast');
    quoteBtn = root.querySelector('.quote');

    editor.dataset.placeholder =
      'Notes for this document.\n\nTip: copy text in the doc, then click ❝ Quote. Click a quote later to jump back to it.';

    // Mouse events: keep Docs' page-level handlers from reacting to clicks in the notepad.
    for (const t of ['mousedown', 'mouseup', 'click', 'dblclick', 'pointerdown', 'pointerup', 'contextmenu', 'wheel']) {
      host.addEventListener(t, (e) => e.stopPropagation());
    }

    root.querySelector('.collapse').addEventListener('click', () => setCollapsed(true));
    tab.addEventListener('click', () => { setCollapsed(false); focusEditorEnd(); });

    setupResize(root.querySelector('.resize'));

    const toolbar = root.querySelector('.toolbar');
    toolbar.addEventListener('mousedown', (e) => e.preventDefault()); // keep the text selection
    toolbar.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-cmd]');
      if (btn) runCommand(btn.dataset.cmd);
    });

    editor.addEventListener('click', onEditorClick);
    editor.addEventListener('blur', flushSave);

    observer = new MutationObserver(() => { updateEmpty(); scheduleSave(); });
    observer.observe(editor, { childList: true, subtree: true, characterData: true, attributes: true });

    document.documentElement.appendChild(host);
    try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch (_) {}

    chrome.storage.local.get(UI_KEY).then((r) => {
      const ui = r[UI_KEY] || {};
      if (ui.heightFrac) heightFrac = ui.heightFrac;
      layout();
      setCollapsed(!!ui.collapsed, false);
    }).catch(() => setCollapsed(false, false));

    loadNote();
    layout();
    window.addEventListener('resize', layout);
    setInterval(tick, 1000);
  }

  // Place the panel in the empty space to the right of the page, below Docs' toolbar
  // and left of Docs' side-panel icon strip.
  // The panel sits at the bottom of that space. By default it takes half, so comments in
  // the upper half and Docs' Find bar (top right) stay visible; dragging its top edge
  // changes the share it takes.
  function layout() {
    if (!host) return;
    const ed = document.getElementById('docs-editor') ||
               document.querySelector('.kix-appview-editor');
    let areaTop = 120, right = 72, bottom = 16;
    if (ed) {
      const r = ed.getBoundingClientRect();
      if (r.width > 0) {
        areaTop = r.top + 12;
        right = Math.max(8, window.innerWidth - r.right + 24); // clear the scrollbar
        bottom = Math.max(8, window.innerHeight - r.bottom + 12);
      }
    }
    const areaHeight = window.innerHeight - bottom - areaTop;
    area = { bottom: window.innerHeight - bottom, height: areaHeight };
    let top = areaTop + Math.round(areaHeight * (1 - heightFrac));

    // Never cover the Find bar while it's open.
    const findBottom = findBarBottom();
    if (findBottom) top = Math.max(top, findBottom + 12);
    top = Math.min(top, window.innerHeight - bottom - MIN_HEIGHT); // keep at least a usable sliver

    panel.style.top = `${top}px`;
    panel.style.right = `${right}px`;
    panel.style.bottom = `${bottom}px`;
    tab.style.top = `${top}px`;
    tab.style.right = `${right - 16}px`;
  }

  function setupResize(handle) {
    let grabOffset = 0, moved = false;
    handle.addEventListener('mousedown', (e) => e.preventDefault()); // keep the text selection
    handle.addEventListener('mousemove', (e) => e.stopPropagation());
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      grabOffset = e.clientY - panel.getBoundingClientRect().top;
      moved = false;
      resizing = true;
      handle.classList.add('active');
      handle.setPointerCapture(e.pointerId); // keep tracking outside the panel
    });
    handle.addEventListener('pointermove', (e) => {
      e.stopPropagation();
      if (!resizing || area.height <= 0) return;
      const height = Math.max(MIN_HEIGHT, area.bottom - (e.clientY - grabOffset));
      heightFrac = Math.min(1, height / area.height);
      moved = true;
      layout();
    });
    handle.addEventListener('lostpointercapture', () => {
      resizing = false;
      handle.classList.remove('active');
      if (moved) saveUI();
    });
    handle.addEventListener('dblclick', () => {
      heightFrac = DEFAULT_HEIGHT;
      layout();
      saveUI();
    });
  }

  function findBarBottom() {
    for (const el of document.querySelectorAll('.docs-findinput-input, input[aria-label="Find in document"]')) {
      if (!el.getClientRects().length) continue;
      const bar = el.closest('[class*="findbar"], [id*="findbar"]') || el;
      const r = bar.getBoundingClientRect();
      if (r.height > 0) return r.bottom;
    }
    return 0;
  }

  function tick() {
    if (!host) return;
    if (!host.isConnected) document.documentElement.appendChild(host);
    layout();
    const id = getDocId();
    if (id !== docId) {
      flushSave();
      docId = id;
      loadNote();
    }
  }

  function setCollapsed(value, persist = true) {
    collapsed = value;
    panel.classList.toggle('hidden', collapsed);
    tab.classList.toggle('hidden', !collapsed);
    if (persist) saveUI();
  }

  function saveUI() {
    safeStorage(() => chrome.storage.local.set({ [UI_KEY]: { collapsed, heightFrac } }));
  }

  // ---------- Saving and loading ----------
  function loadNote() {
    if (!docId) return;
    const id = docId;
    safeStorage(() => chrome.storage.local.get(noteKey(id)).then((r) => {
      if (id !== docId) return;
      const note = r[noteKey(id)];
      setEditorHTML(note ? note.html : '');
      setStatus(note ? 'Saved' : '');
    }));
  }

  function setEditorHTML(html) {
    editor.innerHTML = html || '';
    if (observer) observer.takeRecords(); // loading isn't an edit
    updateEmpty();
  }

  function scheduleSave() {
    setStatus('Saving…');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(save, 500);
  }

  function flushSave() {
    if (saveTimer) { clearTimeout(saveTimer); save(); }
  }

  function save() {
    saveTimer = null;
    if (!docId) return;
    const key = noteKey(docId);
    const op = isEmpty()
      ? chrome.storage.local.remove(key)
      : chrome.storage.local.set({
          [key]: {
            html: editor.innerHTML,
            title: document.title.replace(/\s*-\s*Google Docs\s*$/, ''),
            updated: Date.now(),
          },
        });
    safeStorage(() => op.then(() => setStatus('Saved')));
  }

  // Keep the panel height in step across tabs, and the notes across tabs of the same doc.
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local' || !editor) return;
    const ui = changes[UI_KEY] && changes[UI_KEY].newValue;
    if (ui && ui.heightFrac && !resizing) { heightFrac = ui.heightFrac; layout(); }
    if (!docId) return;
    const change = changes[noteKey(docId)];
    if (!change || root.activeElement === editor) return;
    const html = change.newValue ? change.newValue.html : '';
    if (html !== editor.innerHTML) setEditorHTML(html);
  });

  function safeStorage(fn) {
    try {
      const p = fn();
      if (p && p.catch) p.catch(onStorageError);
    } catch (err) { onStorageError(err); }
  }

  function onStorageError() {
    // Usually "Extension context invalidated" after the extension is reloaded.
    setStatus('Not saved: reload page');
  }

  function setStatus(text) { if (statusEl) statusEl.textContent = text; }

  function isEmpty() {
    return editor.textContent.trim() === '' && !editor.querySelector('blockquote, li, h3');
  }

  function updateEmpty() { editor.classList.toggle('empty', isEmpty()); }

  // ---------- Editing ----------
  const getSel = () => (root.getSelection ? root.getSelection() : document.getSelection());

  function selectionInEditor() {
    const sel = getSel();
    return !!(sel && sel.rangeCount && editor.contains(sel.anchorNode));
  }

  function focusEditorEnd() {
    editor.focus();
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    const sel = getSel();
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function ensureCaret() {
    if (!selectionInEditor()) focusEditorEnd();
    else editor.focus();
  }

  function closestInEditor(selector) {
    const sel = getSel();
    let node = sel && sel.anchorNode;
    if (!node || !editor.contains(node)) return null;
    if (node.nodeType !== 1) node = node.parentElement;
    const el = node && node.closest(selector);
    return el && editor.contains(el) ? el : null;
  }

  function isHighlighted() {
    const sel = getSel();
    let node = sel && sel.anchorNode;
    if (node && node.nodeType !== 1) node = node.parentElement;
    while (node && node !== editor) {
      const bg = node.style && node.style.backgroundColor;
      if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') return true;
      node = node.parentElement;
    }
    return false;
  }

  function runCommand(cmd) {
    if (cmd === 'quote') return insertQuoteFromCopy();
    ensureCaret();
    switch (cmd) {
      case 'heading':
        document.execCommand('formatBlock', false, closestInEditor('h3') ? 'p' : 'h3');
        break;
      case 'bold': case 'italic': case 'underline':
        document.execCommand(cmd);
        break;
      case 'highlight':
        document.execCommand('styleWithCSS', false, true);
        document.execCommand('hiliteColor', false, isHighlighted() ? 'transparent' : HIGHLIGHT);
        document.execCommand('styleWithCSS', false, false);
        break;
      case 'list':
        document.execCommand('insertUnorderedList');
        break;
    }
  }

  function onKeydown(e) {
    const m = e.metaKey || e.ctrlKey;
    if (m && e.altKey && e.code === 'Digit1') { e.preventDefault(); runCommand('heading'); }
    else if (m && e.shiftKey && e.code === 'Digit8') { e.preventDefault(); runCommand('list'); }
  }

  // Paste and drop as plain text so outside styling doesn't leak in.
  function onPaste(e) {
    const text = e.clipboardData && e.clipboardData.getData('text/plain');
    if (text == null) return;
    e.preventDefault();
    document.execCommand('insertText', false, text);
  }

  function onDrop(e) {
    const text = e.dataTransfer && e.dataTransfer.getData('text/plain');
    e.preventDefault();
    if (text) { ensureCaret(); document.execCommand('insertText', false, text); }
  }

  // ---------- Quotes ----------
  async function insertQuoteFromCopy() {
    let text = lastCopied;
    if (!text) {
      try { text = await navigator.clipboard.readText(); } catch (_) {}
    }
    text = String(text || '').replace(/\r\n?/g, '\n').trim();
    if (!text) {
      toast(`Select text in the doc and press ${mod}C first, then click ❝ Quote.`);
      return;
    }
    insertQuote(text);
    lastCopied = '';
    quoteBtn.classList.remove('ready');
    quoteBtn.title = `Copy text in the doc first (${mod}C), then click here`;
  }

  function makeQuote(text) {
    const bq = document.createElement('blockquote');
    bq.className = 'q';
    bq.contentEditable = 'false';
    bq.dataset.q = text;
    bq.title = 'Click to find this in the document';
    const body = document.createElement('span');
    body.className = 'qt';
    body.textContent = text;
    const del = document.createElement('span');
    del.className = 'qdel';
    del.title = 'Remove quote';
    del.textContent = '×';
    bq.append(body, del);
    return bq;
  }

  function insertQuote(text) {
    ensureCaret();
    const sel = getSel();
    const range = sel.getRangeAt(0);

    // Find the top-level block holding the caret.
    let block = range.startContainer;
    while (block && block !== editor && block.parentNode !== editor) block = block.parentNode;

    const bq = makeQuote(text);
    if (!block || block === editor) {
      editor.appendChild(bq);
    } else if (block.nodeName !== 'BLOCKQUOTE' && block.textContent.trim() === '' &&
               !(block.querySelector && block.querySelector('blockquote'))) {
      block.replaceWith(bq); // caret was on an empty line: use it
    } else {
      block.after(bq);
    }

    // Give the caret a line to land on after the quote.
    let next = bq.nextSibling;
    if (!next || next.nodeName === 'BLOCKQUOTE') {
      next = document.createElement('p');
      next.appendChild(document.createElement('br'));
      bq.after(next);
    }
    const r = document.createRange();
    r.setStart(next, 0);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function onEditorClick(e) {
    const del = e.target.closest('.qdel');
    if (del) {
      e.preventDefault();
      del.closest('blockquote.q').remove();
      return;
    }
    const bq = e.target.closest('blockquote.q');
    if (bq && editor.contains(bq)) {
      // Don't jump if the user is selecting text inside the quote.
      const sel = getSel();
      if (sel && !sel.isCollapsed && bq.contains(sel.anchorNode)) return;
      jumpTo(bq);
    }
  }

  // Texts to try in Docs' Find, best first. The page hook tries each until one
  // gets a match. Docs' Find matches within a single paragraph, so each is taken
  // from one line of the quote and trimmed to a reasonable length on a word boundary.
  function searchTextsFor(quote) {
    const clip = (s) => {
      s = s.trim();
      if (s.length > 120) {
        s = s.slice(0, 120);
        const cut = Math.max(s.lastIndexOf(' '), s.lastIndexOf(' '));
        if (cut > 60) s = s.slice(0, cut);
      }
      return s.trim();
    };
    const longest = (arr) => arr.slice().sort((a, b) => b.length - a.length)[0] || '';
    const lines = quote.split('\n').map((l) => l.trim()).filter(Boolean);
    const line = longest(lines);

    // 1. The line exactly as copied (keeps curly quotes, "…", non-breaking spaces).
    // 2. The same with odd whitespace turned into plain spaces.
    // 3. The longest stretch of plain words and punctuation, skipping characters
    //    like “ ” ’ … that may be stored differently in the doc than on the clipboard.
    //    Docs stores an auto-corrected "…" as one character but copies it out as "...",
    //    so also try converting it back, and never let the plain stretch span one.
    const plain = line.replace(/[\s ]+/g, ' ');
    const ellipsis = (s) => s.replace(/\.\.\./g, '…');
    const segments = line.split(/\.{3,}|[^A-Za-z0-9 ,.;:!?()'"\-]+/).map((s) => s.trim());
    const safe = longest(segments.filter((s) => s.length >= 12));

    const out = [];
    for (const t of [clip(line), clip(ellipsis(line)), clip(plain), clip(ellipsis(plain)), clip(safe)]) {
      if (t && !out.includes(t)) out.push(t);
    }
    return out;
  }

  function jumpTo(bq) {
    const texts = searchTextsFor(bq.dataset.q || bq.textContent);
    if (!texts.length) return;
    const text = texts[0];
    bq.classList.add('flash');
    setTimeout(() => bq.classList.remove('flash'), 400);

    const id = ++findSeq;
    const timeout = setTimeout(() => {
      if (pendingFinds.delete(id)) findFailed(text);
    }, 8000);
    pendingFinds.set(id, (result) => {
      clearTimeout(timeout);
      layout(); // the Find bar just opened: step out of its way
      if (result === 'notfound') {
        toast('Couldn\u2019t find this quote in the doc. It may have been edited or deleted.');
      } else if (result !== 'found') {
        findFailed(text);
      }
    });
    window.postMessage({ source: 'docs-notepad-cs', type: 'find', id, texts }, location.origin);
  }

  async function findFailed(text) {
    let copied = false;
    try { await navigator.clipboard.writeText(text); copied = true; } catch (_) {}
    toast(copied
      ? `Couldn't open Find automatically. The quote is copied: press ${mod}F and paste.`
      : `Couldn't open Find automatically. Press ${mod}F and search for the quote.`);
  }

  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 4500);
  }

  function truncate(s, n) {
    s = s.replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  // ---------- Start ----------
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', build);
  else build();
})();
