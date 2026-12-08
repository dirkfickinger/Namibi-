// Voorbeeldfoto's van dieren die je nog niet hebt gespot, via de openbare Wikipedia-samenvatting.
// Er gaat alleen de (wetenschappelijke) naam van de soort naar Wikipedia – nooit iets van jou of je reis.
// De gegevens worden bewaard (kv 'refImages') en de foto's zelf door de service worker, zodat ze ook offline werken.
import { db } from './db.js';

const OK_IMG = /^https:\/\/upload\.wikimedia\.org\/[A-Za-z0-9/._~%()+,'-]+$/;
const OK_PAGE = /^https:\/\/(en|nl)\.wikipedia\.org\/wiki\/[^\s"'<>]+$/;
const DAY = 864e5;
const KEEP_FOUND = 60 * DAY, KEEP_NONE = 7 * DAY;

// Zoektermen, van precies naar ruim.
export function candidates(a) {
  const out = [];
  const add = (lang, t) => { t = (t || '').replace(/\s+/g, ' ').trim(); if (t && !out.some(([l, x]) => l === lang && x === t)) out.push([lang, t]); };
  const sci = (a.sci || '').split('/')[0].replace(/\(.*?\)/g, '').trim();
  if (sci) {
    const words = sci.split(' ').filter(w => !/^(spp?|sp)\.?$/i.test(w));
    if (!/\bspp?\./i.test(sci)) add('en', sci);
    if (words.length > 2) add('en', words.slice(0, 2).join(' '));
    if (words.length === 1 || /\bspp?\./i.test(sci)) add('en', words[0]);
  }
  add('nl', a.name);
  return out;
}

async function summary(lang, title) {
  const url = `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}?redirect=true`;
  const r = await fetch(url, { headers: { Accept: 'application/json' }, credentials: 'omit', referrerPolicy: 'no-referrer' });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`wiki ${r.status}`);
  const j = await r.json();
  if (j.type === 'disambiguation') return null;
  const src = j.thumbnail?.source;
  const page = j.content_urls?.mobile?.page || j.content_urls?.desktop?.page;
  if (typeof src !== 'string' || !OK_IMG.test(src)) return null;
  return { src, page: typeof page === 'string' && OK_PAGE.test(page) ? page : null, title: String(j.title || title).slice(0, 120) };
}

const pending = new Map();
// Geeft { src, page, title } of null (geen foto gevonden of offline zonder bewaarde gegevens).
export function refImage(a) {
  if (!a || a.custom || String(a.id).startsWith('c_')) return Promise.resolve(null);
  if (!pending.has(a.id)) pending.set(a.id, lookup(a).finally(() => pending.delete(a.id)));
  return pending.get(a.id);
}

async function lookup(a) {
  const all = await db.getKV('refImages', {});
  const hit = all[a.id];
  const fresh = hit && Date.now() - hit.at < (hit.src ? KEEP_FOUND : KEEP_NONE);
  if (fresh || (hit && !navigator.onLine)) return hit.src && OK_IMG.test(hit.src) ? hit : null;
  let found = null;
  try {
    for (const [lang, t] of candidates(a)) { found = await summary(lang, t); if (found) break; }
  } catch {
    return hit?.src && OK_IMG.test(hit.src) ? hit : null; // netwerkfout: oude gegevens gebruiken, niets onthouden
  }
  const rec = found ? { ...found, at: Date.now() } : { src: null, at: Date.now() };
  await db.setKV('refImages', { ...(await db.getKV('refImages', {})), [a.id]: rec });
  return found ? rec : null;
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Vult een element (met data-ref="<dier-id>") met de voorbeeldfoto, of een nette melding als die er niet is.
export async function fillRefImage(el, a, { hero = false } = {}) {
  if (!el) return;
  const r = await refImage(a).catch(() => null);
  if (!el.isConnected) return;
  if (!r) {
    if (!hero) el.innerHTML = `<div class="refnone"><span>${esc(a.emoji)}</span><div class="small muted">${navigator.onLine ? 'Geen voorbeeldfoto gevonden.' : 'Voorbeeldfoto niet beschikbaar zonder internet.'}${a.sci ? ` Zoek op <i>${esc(a.sci)}</i>.` : ''}</div></div>`;
    return;
  }
  const img = new Image();
  img.alt = `Voorbeeldfoto van ${a.name}`;
  img.referrerPolicy = 'no-referrer';
  img.decoding = 'async';
  img.onload = () => {
    if (!el.isConnected) return;
    el.classList.add('has-ref');
    el.innerHTML = '';
    el.append(img);
    const cap = document.createElement('div');
    cap.className = 'refcap';
    cap.innerHTML = `🔎 Voorbeeld – zo ziet hij eruit · foto: ${r.page ? `<a href="${esc(r.page)}" target="_blank" rel="noopener noreferrer">Wikipedia</a>` : 'Wikipedia'}`;
    el.append(cap);
  };
  img.onerror = () => { if (!hero && el.isConnected) el.innerHTML = `<div class="refnone"><span>${esc(a.emoji)}</span><div class="small muted">Voorbeeldfoto niet beschikbaar${navigator.onLine ? '' : ' zonder internet'}.</div></div>`; };
  img.src = r.src;
}

// Alle voorbeeldfoto's vooraf ophalen (voor onderweg zonder bereik). onProgress(klaar, totaal)
export async function downloadAll(animals, onProgress) {
  const list = animals.filter(a => !a.custom && !String(a.id).startsWith('c_'));
  let done = 0, ok = 0;
  const queue = [...list];
  const worker = async () => {
    while (queue.length) {
      const a = queue.shift();
      try {
        const r = await refImage(a);
        if (r) { const res = await fetch(r.src, { mode: 'cors', credentials: 'omit', referrerPolicy: 'no-referrer' }); if (res.ok) ok++; }
      } catch { /* volgende */ }
      onProgress?.(++done, list.length);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { ok, total: list.length };
}
