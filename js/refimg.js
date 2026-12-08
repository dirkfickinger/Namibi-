// Voorbeeldfoto's van dieren die je nog niet hebt gespot, via Wikipedia.
// Er gaat alleen de (wetenschappelijke) naam van de soort naar Wikipedia – nooit iets van jou of je reis.
// De gegevens worden bewaard (kv 'refImg2') en de foto's zelf door de service worker, zodat ze ook offline werken.
import { db } from './db.js';

const KV = 'refImg2'; // nieuwe sleutel: oude "niet gevonden"-gegevens van de eerste versie tellen niet meer mee
const OK_IMG = /^https:\/\/upload\.wikimedia\.org\/[^\s"'<>\\]+$/;
const OK_PAGE = /^https:\/\/(en|nl)\.(m\.)?wikipedia\.org\/wiki\/[^\s"'<>\\]+$/;
const DAY = 864e5;
const KEEP_FOUND = 60 * DAY, KEEP_NONE = 2 * DAY;
const SIZE = 500; // standaardmaat van Wikimedia-miniaturen

// Zoektermen, van precies naar ruim.
export function candidates(a) {
  const en = [], nl = [];
  const add = (list, t) => { t = (t || '').replace(/\s+/g, ' ').trim(); if (t && !list.includes(t)) list.push(t); };
  for (const part of (a.sci || '').split('/')) {
    const sci = part.replace(/\(.*?\)/g, '').trim();
    if (!sci) continue;
    const spp = /\bspp?\.?$/i.test(sci) || /\bspp?\.\s/i.test(sci);
    const words = sci.split(' ').filter(w => !/^(spp?|sp)\.?$/i.test(w));
    if (!spp) add(en, sci);
    if (words.length > 2) add(en, words.slice(0, 2).join(' '));
    if (words.length === 1 || spp) add(en, words[0]);
  }
  add(nl, a.name);
  add(en, a.name);
  return { en, nl };
}

let lastError = '';
const opts = { credentials: 'omit', referrerPolicy: 'origin', headers: { Accept: 'application/json' } };

// MediaWiki-API: één verzoek voor alle zoektermen tegelijk; volgt doorverwijzingen.
async function viaActionApi(lang, titles) {
  if (!titles.length) return null;
  const q = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', origin: '*', redirects: '1',
    prop: 'pageimages|info', piprop: 'thumbnail', pithumbsize: String(SIZE), pilicense: 'any', inprop: 'url',
    titles: titles.slice(0, 20).join('|'),
  });
  const r = await fetch(`https://${lang}.wikipedia.org/w/api.php?${q}`, opts);
  if (!r.ok) throw new Error(`${lang}.wikipedia ${r.status}`);
  const j = await r.json();
  const qy = j.query || {};
  const map = t => {
    for (const n of qy.normalized || []) if (n.from === t) t = n.to;
    for (const n of qy.redirects || []) if (n.from === t) t = n.to;
    return t;
  };
  const pages = new Map((qy.pages || []).map(p => [p.title, p]));
  for (const t of titles) {
    const p = pages.get(map(t));
    const src = p?.thumbnail?.source;
    if (p && !p.missing && typeof src === 'string' && OK_IMG.test(src)) {
      return { src, page: typeof p.fullurl === 'string' && OK_PAGE.test(p.fullurl) ? p.fullurl : null, title: String(p.title).slice(0, 120) };
    }
  }
  return null;
}

// Reserve: de REST-samenvatting van één pagina.
async function viaSummary(lang, title) {
  const r = await fetch(`https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/ /g, '_'))}?redirect=true`, opts);
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`${lang}.wikipedia ${r.status}`);
  const j = await r.json();
  if (j.type === 'disambiguation') return null;
  const src = j.thumbnail?.source;
  const page = j.content_urls?.mobile?.page || j.content_urls?.desktop?.page;
  if (typeof src !== 'string' || !OK_IMG.test(src)) return null;
  return { src, page: typeof page === 'string' && OK_PAGE.test(page) ? page : null, title: String(j.title || title).slice(0, 120) };
}

async function search(a) {
  const { en, nl } = candidates(a);
  const errors = [];
  const tryIt = async fn => { try { return await fn(); } catch (e) { errors.push(e.message || String(e)); return null; } };
  const found = await tryIt(() => viaActionApi('en', en))
    || await tryIt(() => viaActionApi('nl', nl))
    || await tryIt(async () => { for (const t of en.slice(0, 2)) { const r = await viaSummary('en', t); if (r) return r; } return null; });
  // Alle routes mislukt door een fout (niet: "niets gevonden") → niet onthouden, later opnieuw proberen.
  if (!found && errors.length >= 3) { const e = new Error(errors.join('; ')); e.network = true; throw e; }
  return found;
}

const pending = new Map();
// Geeft { src, page, title } of null (geen foto gevonden of offline zonder bewaarde gegevens).
export function refImage(a) {
  if (!a || a.custom || String(a.id).startsWith('c_')) return Promise.resolve(null);
  if (!pending.has(a.id)) pending.set(a.id, lookup(a).finally(() => pending.delete(a.id)));
  return pending.get(a.id);
}

async function lookup(a) {
  const all = await db.getKV(KV, {});
  const hit = all[a.id];
  const valid = hit?.src && OK_IMG.test(hit.src) ? hit : null;
  const fresh = hit && Date.now() - hit.at < (hit.src ? KEEP_FOUND : KEEP_NONE);
  if (fresh || (hit && !navigator.onLine)) return valid;
  let found;
  try { found = await search(a); lastError = ''; }
  catch (e) { lastError = e.message || 'onbekende fout'; return valid; }
  const rec = found ? { ...found, at: Date.now() } : { src: null, at: Date.now() };
  await db.setKV(KV, { ...(await db.getKV(KV, {})), [a.id]: rec });
  return found ? rec : null;
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const noneHtml = (a, msg) => `<div class="refnone"><span>${esc(a.emoji)}</span><div class="small muted">${msg}</div></div>`;

// Vult een element met de voorbeeldfoto, of een nette melding als die er niet is.
export async function fillRefImage(el, a, { hero = false } = {}) {
  if (!el) return;
  const r = await refImage(a).catch(() => null);
  if (!el.isConnected) return;
  if (!r) {
    if (hero) return;
    const why = !navigator.onLine ? 'Voorbeeldfoto niet beschikbaar zonder internet.'
      : lastError ? `Wikipedia is nu niet bereikbaar (${esc(lastError.slice(0, 80))}). Probeer het later opnieuw.`
      : 'Geen voorbeeldfoto gevonden.';
    el.innerHTML = noneHtml(a, `${why}${a.sci ? ` Zoek op <i>${esc(a.sci)}</i>.` : ''}`);
    return;
  }
  const img = new Image();
  img.alt = `Voorbeeldfoto van ${a.name}`;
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
  img.onerror = () => { if (!hero && el.isConnected) el.innerHTML = noneHtml(a, `Voorbeeldfoto kon niet worden geladen${navigator.onLine ? '' : ' zonder internet'}.`); };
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
        if (r) { const res = await fetch(r.src, { mode: 'cors', credentials: 'omit' }).catch(() => fetch(r.src, { mode: 'no-cors' })); if (res.ok || res.type === 'opaque') ok++; }
      } catch { /* volgende */ }
      onProgress?.(++done, list.length);
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return { ok, total: list.length };
}
