// Functions run inside the tool page (serialized with call()). They read and
// drive the page's own form, so no tool needs its own code here.

export const call = (fn, ...args) => `(${fn})(...${JSON.stringify(args)})`;

// Form fields, file inputs and action buttons of the tool area in <main>.
// Skipped: read-only outputs, share/phone dialogs, the favourite star.
export function describeForm() {
  const main = document.querySelector('main') || document.body;
  const skip = (el) => el.closest('dialog, [data-share-link], [data-phone], [data-tool-lists], [data-share-code]')
    || el.hasAttribute('data-share-code') || el.hasAttribute('data-phone-url');
  const shown = (el) => !!(el.offsetParent || el.getClientRects().length);
  const text = (el) => (el?.innerText || el?.textContent || '').replace(/\s+/g, ' ').trim();
  const labelOf = (el) => {
    const by = el.getAttribute('aria-labelledby');
    if (by) return by.split(/\s+/).map((id) => text(document.getElementById(id))).join(' ').trim();
    return el.getAttribute('aria-label') || text(el.labels?.[0]) || el.placeholder || '';
  };
  const fields = [];
  const files = [];
  const groups = new Map();
  for (const el of main.querySelectorAll('input, select, textarea')) {
    if (skip(el) || el.readOnly || el.type === 'hidden') continue;
    if (el.type === 'file') {
      if (el.id) files.push({ id: el.id, accept: el.accept, multiple: el.multiple, label: labelOf(el) });
      continue;
    }
    if (el.type === 'radio') {
      if (!el.name) continue;
      let g = groups.get(el.name);
      if (!g) {
        const box = el.closest('fieldset, [role=radiogroup]');
        g = { id: el.name, type: 'radio', label: box ? labelOf(box) || text(box.querySelector('legend')) : '', options: [], default: null, visible: false };
        groups.set(el.name, g);
        fields.push(g);
      }
      g.options.push({ value: el.value, text: text(el.labels?.[0]) });
      if (el.checked) g.default = el.value;
      g.visible ||= shown(el);
      continue;
    }
    if (!el.id) continue;
    const f = { id: el.id, type: el.tagName === 'SELECT' ? 'select' : el.tagName === 'TEXTAREA' ? 'textarea' : el.type, label: labelOf(el), visible: shown(el) };
    if (el.tagName === 'SELECT') {
      f.options = [...el.options].map((o) => ({ value: o.value, text: text(o) }));
      f.default = el.value;
    } else if (el.type === 'checkbox') {
      f.default = el.checked;
    } else {
      f.default = el.value;
      for (const a of ['min', 'max', 'step', 'placeholder']) if (el.getAttribute(a)) f[a] = el.getAttribute(a);
    }
    if (el.disabled) f.disabled = true;
    fields.push(f);
  }
  const buttons = [...main.querySelectorAll('button[id]')].filter((b) => !skip(b))
    .map((b) => ({ id: b.id, text: text(b) || b.getAttribute('aria-label') || '', visible: shown(b) }));
  return { fields, files, buttons };
}

// Sets fields in the given order, as a person would: radio by click,
// others by value with the input and change events the page listens to.
export function setFields(values) {
  const fire = (el) => { el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); };
  for (const [id, value, type] of values) {
    const el = document.getElementById(id);
    if (type === 'radio') {
      const radio = [...document.getElementsByName(id)].find((r) => r.value === String(value));
      radio.click();
      if (!radio.checked) { radio.checked = true; fire(radio); }
    } else if (el.type === 'checkbox') {
      if (el.checked !== value) { el.checked = value; fire(el); }
    } else {
      const proto = el.tagName === 'SELECT' ? HTMLSelectElement : el.tagName === 'TEXTAREA' ? HTMLTextAreaElement : HTMLInputElement;
      Object.getOwnPropertyDescriptor(proto.prototype, 'value').set.call(el, String(value));
      fire(el);
    }
  }
  return true;
}

// Counts DOM changes so the runner can wait for a quiet page.
export function watchMutations() {
  window.__kadbenMutations = 0;
  new MutationObserver((r) => { window.__kadbenMutations += r.length; })
    .observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  return true;
}

// The page's working state: busy (a Cancel button shows), a go button to
// press, a result (output, download, result list) or an error shown.
export function pageState() {
  const main = document.querySelector('main') || document.body;
  const shown = (el) => !!el && !el.hidden && !!(el.offsetParent || el.getClientRects().length);
  const busy = [...main.querySelectorAll('[id$="cancel"]')].some(shown);
  const go = [...main.querySelectorAll('button[id$="-go"], button#go')].find((b) => shown(b) && !b.disabled);
  const result = [...main.querySelectorAll('#output, [id$="download"], [id$="-zip"], [id$="-results"] > li, [id$="-result"]')]
    .some((el) => shown(el) && !el.disabled && (el.innerText || el.value || el.href || '').trim());
  const error = [...main.querySelectorAll('.is-error, [role=alert], .error')].some((el) => shown(el) && el.innerText.trim());
  return { busy, go: go?.id || null, result, error, mutations: window.__kadbenMutations || 0 };
}

// What the page shows as the result: output texts, errors, and the controls
// that save files (a ZIP of all results is preferred over single links).
export function collectResult() {
  const main = document.querySelector('main') || document.body;
  const shown = (el) => !!el && !el.hidden && !!(el.offsetParent || el.getClientRects().length);
  const clip = (s) => (s.length > 20000 ? s.slice(0, 20000) + '\n[cut at 20000 characters]' : s);
  // innerText leaves out form values: add those of read-only boxes inside.
  const value = (el) => {
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return el.value.trim();
    const boxes = [...el.querySelectorAll('textarea[readonly], output')].filter(shown).map((b) => b.value).filter(Boolean);
    return [el.innerText.trim(), ...boxes].join('\n').trim();
  };
  const picked = [];
  const sel = '#output, #status, [id$="-out"], [id$="-output"], [id$="-result"], [id$="-results"], [id$="-status"], textarea[readonly]';
  for (const el of main.querySelectorAll(sel)) {
    if (!shown(el) || el.closest('dialog, [data-share-link], [data-share-code]') || el.hasAttribute('data-share-code')) continue;
    if (picked.some((p) => p.contains(el) || el.contains(p))) continue;
    picked.push(el);
  }
  const texts = picked.map((el) => ({ id: el.id || null, text: clip(value(el)) })).filter((t) => t.text);
  const errors = [...main.querySelectorAll('.is-error, [role=alert], .error')].filter(shown).map((el) => el.innerText.trim()).filter(Boolean);
  const usable = (el) => shown(el) && !el.disabled && !el.closest('dialog');
  const zip = [...main.querySelectorAll('[id$="-zip"]')].find(usable);
  let saves = zip ? [zip] : [...main.querySelectorAll('[id$="download"]')].filter(usable);
  if (!saves.length) saves = [...main.querySelectorAll('a[download]')].filter(usable).slice(0, 20);
  saves.forEach((el, i) => el.setAttribute('data-kadben-save', String(i)));
  return { texts, errors, saves: saves.length };
}

export function clickSave(i) {
  document.querySelector(`[data-kadben-save="${i}"]`).click();
  return true;
}

export function clickButton(id) {
  const b = document.getElementById(id);
  if (!b || b.disabled) return false;
  b.click();
  return true;
}
