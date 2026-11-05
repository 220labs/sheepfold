// The spacesheep view's page: draws what src/view.ts builds and says what the user did. No
// framework: a few hundred rows at most, and the extension takes no runtime dependency.
(function () {
  'use strict';
  const vscode = acquireVsCodeApi();
  const saved = vscode.getState() || {};

  const search = document.getElementById('search');
  const line = document.getElementById('line');
  const list = document.getElementById('list');
  const hover = document.getElementById('hover');

  /** Open or shut as the user left it, by row id; anything else starts as the extension says. */
  const changed = new Map(saved.changed || []);
  let nodes = [];
  let searching = false;
  /** Row id → { element, signature }: an unchanged row keeps its element, so a turning mark never restarts. */
  const drawn = new Map();

  const remember = () => vscode.setState({ query: search.value, changed: [...changed] });

  const isOpen = (n) => (searching ? n.open : changed.has(n.id) ? changed.get(n.id) : n.open);

  function flatten(from, depth, out) {
    for (const n of from) {
      out.push({ n, depth });
      if (n.children.length && isOpen(n)) flatten(n.children, depth + 1, out);
    }
    return out;
  }

  function img(src, theme) {
    const el = document.createElement('img');
    el.className = `mark ${theme}`;
    el.src = src;
    el.alt = '';
    return el;
  }

  function span(cls, text) {
    const el = document.createElement('span');
    el.className = cls;
    el.textContent = text;
    return el;
  }

  function drawRow(n, depth) {
    const row = document.createElement('div');
    row.className = `row ${n.kind}`;
    row.dataset.id = n.id;
    row.tabIndex = -1;
    row.setAttribute('role', 'treeitem');
    row.style.setProperty('--depth', String(depth));
    if (n.context) row.dataset.vscodeContext = JSON.stringify({ ...n.context, preventDefaultContextMenuItems: true });
    const twistie = span('twistie', '');
    if (n.children.length) {
      twistie.classList.add('can');
      if (isOpen(n)) twistie.classList.add('open');
      row.ariaExpanded = String(isOpen(n));
    }
    row.append(twistie);
    if (n.icon) row.append(img(n.icon.light, 'light'), img(n.icon.dark, 'dark'));
    else if (n.kind === 'dispatched') row.append(span('glyph', '⇉'));
    else if (n.kind === 'more') row.append(span('glyph', '…'));
    row.append(span('label', n.label));
    if (n.glyph) row.append(span(`tier ${n.glyph.shape} ${n.glyph.level}`, ''));
    if (n.description) row.append(span('desc', n.description));
    if (n.matched) row.append(span('found', n.matched));
    row.node = n;
    return row;
  }

  function render() {
    const keep = new Set();
    const rows = flatten(nodes, 0, []).map(({ n, depth }) => {
      keep.add(n.id);
      // Its own fields only: a child that changes must not redraw, and restart, its parent's mark.
      const { children, ...own } = n;
      const signature = JSON.stringify([own, children.length, depth, isOpen(n)]);
      const was = drawn.get(n.id);
      if (was && was.signature === signature) {
        was.element.node = n;
        return was.element;
      }
      const element = drawRow(n, depth);
      drawn.set(n.id, { element, signature });
      return element;
    });
    for (const id of drawn.keys()) if (!keep.has(id)) drawn.delete(id);
    const focused = document.activeElement;
    // Only what moved is touched: re-attaching a row would restart its mark's animation.
    let at = list.firstElementChild;
    for (const row of rows) {
      if (row === at) at = at.nextElementSibling;
      else list.insertBefore(row, at);
    }
    while (at) {
      const next = at.nextElementSibling;
      at.remove();
      at = next;
    }
    if (focused && focused !== document.activeElement && focused.isConnected) focused.focus();
  }

  function welcome(w) {
    const box = document.createElement('div');
    box.className = 'welcome';
    for (const t of w.text) {
      const p = document.createElement('p');
      p.textContent = t;
      box.append(p);
    }
    for (const a of w.actions) {
      const b = document.createElement('button');
      b.textContent = a.label;
      b.addEventListener('click', () => vscode.postMessage({ type: 'run', action: a.action }));
      box.append(b);
    }
    return box;
  }

  function toggle(n) {
    changed.set(n.id, !isOpen(n));
    remember();
    render();
  }

  function activate(row, onTwistie) {
    const n = row.node;
    if (!n) return;
    if (onTwistie && n.children.length) return toggle(n);
    if (n.kind === 'session') return vscode.postMessage({ type: 'open', id: n.sessionId });
    if (n.kind === 'more') return vscode.postMessage({ type: 'more', scope: n.scope });
    if (n.children.length) toggle(n);
  }

  list.addEventListener('click', (e) => {
    const row = e.target.closest('.row');
    if (row) activate(row, Boolean(e.target.closest('.twistie')));
  });

  // Keys: arrows walk the rows, left and right shut and open, Enter acts, Escape goes back to the bar.
  list.addEventListener('keydown', (e) => {
    const row = document.activeElement.closest && document.activeElement.closest('.row');
    if (!row) return;
    const n = row.node;
    let to = null;
    if (e.key === 'ArrowDown') to = row.nextElementSibling;
    else if (e.key === 'ArrowUp') to = row.previousElementSibling || search;
    else if (e.key === 'Enter' || e.key === ' ') activate(row, false);
    else if (e.key === 'ArrowRight' && n.children.length && !isOpen(n)) toggle(n);
    else if (e.key === 'ArrowLeft' && n.children.length && isOpen(n)) toggle(n);
    else if (e.key === 'Escape') to = search;
    else return;
    e.preventDefault();
    if (to) to.focus();
  });

  // No debounce: a filter over a hundred rows costs less than a timer, and Chromium clamps timers
  // to a second in a window it thinks is in the background.
  function sendQuery() {
    remember();
    vscode.postMessage({ type: 'query', text: search.value });
  }
  search.addEventListener('input', sendQuery);
  search.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && list.firstElementChild && list.firstElementChild.classList.contains('row')) {
      e.preventDefault();
      list.firstElementChild.focus();
    } else if (e.key === 'Enter') {
      // The one row found, or the first: a search that lands is one key from the session.
      const first = list.querySelector('.row.session');
      if (first) activate(first, false);
    } else if (e.key === 'Escape' && search.value) {
      search.value = '';
      sendQuery();
    }
  });
  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
      e.preventDefault();
      search.focus();
      search.select();
    }
  });

  // The hover: on the whole row, above it where there is room, and it stays while the pointer is
  // on it, so an id can be selected and copied.
  const SHOW_MS = 350;
  const HIDE_MS = 150;
  let showing = null;
  let showTimer;
  let hideTimer;

  function fillHover(h, matched) {
    hover.replaceChildren();
    const title = document.createElement('div');
    title.className = 'title';
    title.textContent = h.title;
    hover.append(title);
    if (h.fields.length) {
      const dl = document.createElement('dl');
      for (const [label, value] of h.fields) {
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');
        dt.textContent = label;
        dd.textContent = value;
        if (label === matched) {
          dt.classList.add('hit');
          dd.classList.add('hit');
        }
        dl.append(dt, dd);
      }
      hover.append(dl);
    }
    for (const t of h.lines) {
      const p = document.createElement('div');
      p.className = 'note';
      p.textContent = t;
      hover.append(p);
    }
  }

  function placeHover(row) {
    const r = row.getBoundingClientRect();
    hover.hidden = false;
    hover.style.left = '8px';
    hover.style.top = '0';
    hover.style.width = `${Math.min(window.innerWidth - 16, 360)}px`;
    const h = hover.offsetHeight;
    const above = r.top - h - 2;
    const below = r.bottom + 2;
    const room = window.innerHeight - h - 8;
    hover.style.top = `${above >= 8 ? above : Math.max(8, Math.min(below, room))}px`;
  }

  function hideHover() {
    clearTimeout(showTimer);
    hover.hidden = true;
    showing = null;
  }

  list.addEventListener('mouseover', (e) => {
    const row = e.target.closest('.row');
    clearTimeout(hideTimer);
    if (row && row === showing) return;
    clearTimeout(showTimer);
    const n = row && row.node;
    // Off the rows, or on one with nothing to say: the card goes.
    if (!n || !n.hover) {
      hideTimer = setTimeout(hideHover, HIDE_MS);
      return;
    }
    // Between rows of an open hover there is no wait: the next one follows the pointer.
    showTimer = setTimeout(() => {
      if (!row.isConnected) return;
      showing = row;
      fillHover(row.node.hover, row.node.matched);
      placeHover(row);
    }, showing ? 60 : SHOW_MS);
  });
  list.addEventListener('mouseleave', () => {
    clearTimeout(showTimer);
    hideTimer = setTimeout(hideHover, HIDE_MS);
  });
  hover.addEventListener('mouseenter', () => clearTimeout(hideTimer));
  hover.addEventListener('mouseleave', () => {
    hideTimer = setTimeout(hideHover, HIDE_MS);
  });
  list.addEventListener('scroll', hideHover);
  window.addEventListener('blur', hideHover);
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hideHover();
  });

  window.addEventListener('message', (e) => {
    const m = e.data;
    if (m.type === 'focusSearch') {
      search.focus();
      search.select();
      return;
    }
    if (m.type !== 'state') return;
    searching = m.searching;
    search.classList.toggle('bad', m.bad);
    line.textContent = m.line || '';
    if (m.welcome) {
      nodes = [];
      drawn.clear();
      list.replaceChildren(welcome(m.welcome));
      return;
    }
    if (list.querySelector('.welcome')) list.replaceChildren();
    nodes = m.nodes;
    render();
    // The row under the pointer may have been redrawn with newer words.
    if (showing && !showing.isConnected) hideHover();
  });

  if (saved.query) search.value = saved.query;
  vscode.postMessage({ type: 'ready', query: search.value });
})();
