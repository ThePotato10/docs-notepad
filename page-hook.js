// Runs in the page's own JavaScript world (not the extension's isolated world).
// Two jobs:
//   1. Notice when you copy text in the Google Doc, so the notepad can offer it as a quote.
//      Docs draws the document on a canvas, so the text is only visible at the moment Docs
//      puts it on the clipboard.
//   2. Drive Docs' own Find bar when you click a quote, which scrolls the doc to it.
(() => {
  const ORIGIN = 'https://docs.google.com';
  const FLAG = '__docsNotepadInstrumented';

  // In a child frame (Docs' hidden typing iframe), ask the top frame to instrument us.
  if (window !== window.top) {
    try {
      if (typeof window.top.__docsNotepadInstrument === 'function') {
        window.top.__docsNotepadInstrument(window);
      }
    } catch (_) {}
    return;
  }
  if (window.__docsNotepadInstrument) return;

  // ---------- 1. Copy capture ----------
  let copyPending = false;
  let copyGotText = false;

  const clean = (s) => String(s || '').replace(/[​‌‍﻿]/g, '').trim();

  function report(text) {
    text = clean(text);
    if (!text) return;
    copyGotText = true;
    window.postMessage({ source: 'docs-notepad-hook', type: 'copied', text }, ORIGIN);
  }

  function instrument(win) {
    try {
      if (!win || win[FLAG]) return;
      win[FLAG] = true;

      // Catch Docs writing plain text to the clipboard during a copy/cut.
      const proto = win.DataTransfer && win.DataTransfer.prototype;
      if (proto && proto.setData) {
        const orig = proto.setData;
        proto.setData = function (type, data) {
          try {
            if (copyPending && /^text(\/plain)?$/i.test(String(type))) report(data);
          } catch (_) {}
          return orig.apply(this, arguments);
        };
      }

      const onCopyStart = (e) => {
        if (isFromNotepad(e)) return;
        copyPending = true;
        copyGotText = false;
        setTimeout(() => {
          // Fallback: use the frame's selection if Docs didn't hand us text.
          if (!copyGotText) {
            try { report(win.getSelection && win.getSelection().toString()); } catch (_) {}
          }
          copyPending = false;
        }, 0);
      };
      const onCopyEnd = (e) => {
        if (isFromNotepad(e) || copyGotText) return;
        try { report(e.clipboardData && e.clipboardData.getData('text/plain')); } catch (_) {}
      };
      for (const type of ['copy', 'cut']) {
        win.addEventListener(type, onCopyStart, true);
        win.addEventListener(type, onCopyEnd, false);
      }
    } catch (_) {
      // Cross-origin or torn-down frame: skip it.
    }
  }

  function isFromNotepad(e) {
    const host = document.getElementById('docs-notepad-host');
    return !!(host && e.composedPath && e.composedPath().includes(host));
  }

  window.__docsNotepadInstrument = instrument;
  instrument(window);

  // Docs creates its hidden text iframe after load; keep an eye out for it.
  const scanFrames = () => {
    for (const f of document.querySelectorAll('iframe')) {
      try { if (f.contentWindow && f.contentDocument) instrument(f.contentWindow); } catch (_) {}
    }
  };
  setInterval(scanFrames, 1000);
  document.addEventListener('DOMContentLoaded', scanFrames);

  // ---------- 2. Jump to a quote via Docs' Find bar ----------
  const isMac = /Mac|iPhone|iPad/.test(navigator.platform);

  function visible(el) {
    return !!(el && el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden');
  }

  function findInput() {
    const candidates = document.querySelectorAll(
      '.docs-findinput-input, #docs-findbar-input input, input[aria-label="Find in document"]'
    );
    for (const el of candidates) if (visible(el)) return el;
    return null;
  }

  function pressCtrlF(target) {
    const ev = new KeyboardEvent('keydown', {
      key: 'f', code: 'KeyF', keyCode: 70, which: 70,
      ctrlKey: !isMac, metaKey: isMac, bubbles: true, cancelable: true, composed: true,
    });
    try { Object.defineProperty(ev, 'keyCode', { get: () => 70 }); } catch (_) {}
    try { Object.defineProperty(ev, 'which', { get: () => 70 }); } catch (_) {}
    target.dispatchEvent(ev);
  }

  function waitFor(fn, ms) {
    return new Promise((resolve) => {
      const start = Date.now();
      const tick = () => {
        const v = fn();
        if (v || Date.now() - start > ms) return resolve(v || null);
        setTimeout(tick, 50);
      };
      tick();
    });
  }

  // Returns 'found', 'notfound' (Find ran but nothing matched), or 'nofind'
  // (couldn't open Docs' Find bar).
  async function findInDoc(texts) {
    let input = findInput();
    if (!input) {
      const frame = document.querySelector('.docs-texteventtarget-iframe');
      let target = null;
      try {
        const d = frame && frame.contentDocument;
        target = d && (d.querySelector('[contenteditable="true"]') || d.body);
      } catch (_) {}
      if (target) {
        pressCtrlF(target);
        input = await waitFor(findInput, 700);
      }
      if (!input) {
        pressCtrlF(document);
        input = await waitFor(findInput, 700);
      }
    }
    if (!input) return 'nofind';

    // Try each candidate until Docs reports a match.
    for (const text of texts) {
      const before = countText(input);
      typeInto(input, text);
      // Wait for the count to change from the previous search (or give it a moment).
      await waitFor(() => { const c = countText(input); return c && c !== before; }, 700);
      const total = matchTotal(input);
      if (total === null) {
        // No count shown: Docs may not have searched yet. Press Enter to run it.
        for (const type of ['keydown', 'keypress', 'keyup']) pressKey(input, type, 'Enter', 'Enter', 13);
        return 'found';
      }
      if (total > 0) return 'found';
    }
    return 'notfound';
  }

  function typeInto(input, text) {
    input.focus();
    input.select();
    // Type through the browser's editing machinery, so Docs sees real
    // (trusted) input events the way it would from the keyboard.
    let typed = false;
    try { typed = document.execCommand('insertText', false, text); } catch (_) {}
    if (!typed || input.value !== text) {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setValue.call(input, text);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    // Some versions of Docs also search on key release.
    pressKey(input, 'keyup', 'End', 'End', 35);
  }

  function pressKey(target, type, key, code, keyCode) {
    const ev = new KeyboardEvent(type, { key, code, keyCode, which: keyCode, bubbles: true, cancelable: true });
    try { Object.defineProperty(ev, 'keyCode', { get: () => keyCode }); } catch (_) {}
    try { Object.defineProperty(ev, 'which', { get: () => keyCode }); } catch (_) {}
    try { Object.defineProperty(ev, 'charCode', { get: () => (type === 'keypress' ? keyCode : 0) }); } catch (_) {}
    target.dispatchEvent(ev);
  }

  // Docs' find bar shows "1 of 3" (or "0 of 0") once a search has run.
  function findBar(input) {
    return input.closest('[class*="findbar"], [id*="findbar"]') ||
           (input.parentElement && input.parentElement.parentElement) || document.body;
  }
  function countText(input) {
    const m = (findBar(input).textContent || '').match(/\b\d+\s+of\s+\d+\b|no results/i);
    return m ? m[0] : '';
  }
  // Number of matches Docs reports, or null if it shows no count.
  function matchTotal(input) {
    const c = countText(input);
    if (!c) return null;
    if (/no results/i.test(c)) return 0;
    return Number(c.match(/of\s+(\d+)/i)[1]);
  }

  window.addEventListener('message', async (e) => {
    if (e.source !== window || !e.data || e.data.source !== 'docs-notepad-cs') return;
    if (e.data.type === 'find') {
      const texts = (Array.isArray(e.data.texts) ? e.data.texts : [e.data.text])
        .map((t) => String(t || '')).filter(Boolean);
      let result = 'nofind';
      try { result = await findInDoc(texts); } catch (_) {}
      window.postMessage({ source: 'docs-notepad-hook', type: 'findResult', id: e.data.id, result }, ORIGIN);
    }
  });
})();
