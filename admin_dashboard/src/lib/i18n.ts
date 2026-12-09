/**
 * Hindi mode: swaps rendered English text for Hindi from public/hi.json.
 * ponytail: DOM-level dictionary instead of t() calls in every component. Ceiling: text
 * built from parts the extractor could not see (backend errors, dates) stays English.
 * Upgrade path: react-i18next keys if wording needs context per screen.
 * Find new keys with scripts/i18n-extract.cjs when UI copy changes; missing keys just stay English.
 */
const KEY = 'lang';
const SKIP = 'script,style,textarea,code,pre,[translate="no"],[contenteditable="true"]';
const ATTRS = ['placeholder', 'title', 'aria-label'];

let dict: Record<string, string> = {};
let patterns: [RegExp, string][] = [];
const cache = new Map<string, string | null>();

export function loadDict(d: Record<string, string>) {
  dict = d;
  cache.clear();
  // "Job #{0}" -> /^Job #(.+?)$/; longest first so specific templates win.
  patterns = Object.keys(d)
    .filter((k) => /\{\d+\}/.test(k))
    .sort((a, b) => b.length - a.length)
    .map((k) => [new RegExp('^' + k.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{\d+\}/g, '(.+?)') + '$'), d[k]] as [RegExp, string]);
}

function lookup(s: string): string | null {
  if (cache.has(s)) return cache.get(s)!;
  let hit: string | null = dict[s] ?? null;
  if (hit === null) {
    for (const [re, tpl] of patterns) {
      const m = s.match(re);
      if (m) {
        // Numbers and names pass through as is; words inside are translated too.
        hit = tpl.replace(/\{(\d+)\}/g, (_, i) => lookup(m[+i + 1]) ?? m[+i + 1]);
        break;
      }
    }
  }
  cache.set(s, hit);
  return hit;
}

export function tr(text: string): string | null {
  const core = text.trim();
  if (!/[A-Za-z]/.test(core)) return null;
  const hit = lookup(core.replace(/\s+/g, ' '));
  return hit === null ? null : text.replace(core, () => hit);
}

function translateNode(n: Node) {
  if (n.nodeType === Node.TEXT_NODE) {
    if (n.parentElement?.closest(SKIP)) return;
    const t = tr(n.nodeValue ?? '');
    if (t !== null && t !== n.nodeValue) n.nodeValue = t;
    return;
  }
  if (n.nodeType !== Node.ELEMENT_NODE) return;
  const el = n as Element;
  if (el.closest(SKIP)) return;
  translateAttrs(el);
  el.childNodes.forEach(translateNode);
}

function translateAttrs(el: Element) {
  for (const a of ATTRS) {
    const v = el.getAttribute(a);
    const t = v && tr(v);
    if (t && t !== v) el.setAttribute(a, t);
  }
}

function start() {
  document.documentElement.lang = 'hi';
  translateNode(document.body);
  new MutationObserver((list) => {
    for (const m of list) {
      if (m.type === 'childList') m.addedNodes.forEach(translateNode);
      else if (m.type === 'characterData') translateNode(m.target);
      else translateAttrs(m.target as Element);
    }
  }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  for (const fn of ['alert', 'confirm', 'prompt'] as const) {
    const orig = window[fn].bind(window) as (m?: string) => unknown;
    (window as unknown as Record<string, unknown>)[fn] = (m?: string) => orig(m && (tr(String(m)) ?? m));
  }
}

export const chosenLang = () => sessionStorage.getItem(KEY);

export async function applyLanguage(lang: 'en' | 'hi') {
  sessionStorage.setItem(KEY, lang);
  if (lang !== 'hi') return;
  const res = await fetch(`${import.meta.env.BASE_URL}hi.json`);
  loadDict(await res.json());
  start();
}

// Text is swapped in place, so a reload is the clean way to change language mid-session.
export function switchLanguage(lang: 'en' | 'hi') {
  sessionStorage.setItem(KEY, lang);
  window.location.reload();
}

// Reload within the same session keeps the choice without asking again.
if (typeof document !== 'undefined' && chosenLang() === 'hi') void applyLanguage('hi');
