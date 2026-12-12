import { db, uid, savePhoto, photoURL, deletePhoto, exportBackup, importBackup, readBackup, backupIsEncrypted, lock, migrateCovers } from './db.js';
import { ANIMALS, CATEGORIES } from './data/animals.js';
import { REGIONS, ATTRACTIONS, ACCOMMODATIONS, SUPERMARKET_CHAINS, SUPERMARKETS, TOWNS, TEMPLATES } from './data/places.js';
import { ACTIVITIES, ACT_CATS } from './data/activities.js';
import { FACTS, SECTIONS, EMERGENCY, EMERGENCY_NOTE, PHRASES, PACKING, TIPS } from './data/info.js';
import { BORDERS } from './data/borders.js';
import * as cloud from './cloud.js';
import { WEATHER_PLACES, describe as wxDescribe, fetchWeather } from './weather.js';
import { readGps } from './exif.js';
import { fillRefImage, downloadAll as downloadRefImages } from './refimg.js';
import { BOOK_CSS, buildBook, standaloneHtml } from './photobook.js';

// ============ Beveiliging: niet in een frame laten draaien (clickjacking) ============
if (window.top !== window.self) {
  document.body.textContent = 'Deze app kan om veiligheidsredenen niet in een frame worden geopend.';
  throw new Error('framed');
}

// ============ Helpers ============
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const view = $('#view');
const todayISO = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
const parseISO = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const daysBetween = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 86400000);
const fmtDate = (iso, opts = { weekday: 'short', day: 'numeric', month: 'long' }) => iso ? parseISO(iso).toLocaleDateString('nl-NL', opts) : '';
const fmtDateLong = iso => fmtDate(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const mapsSearch = q => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
const mapsRoute = q => `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(q)}`;
const isApple = /iPhone|iPad|iPod|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;
// Opent de kaart-app van het toestel; werkt ook zonder internet als je daar offline kaarten hebt gedownload.
const nativeMap = (lat, lng, name) => isApple
  ? `https://maps.apple.com/?ll=${lat},${lng}&q=${encodeURIComponent(name)}`
  : `geo:${lat},${lng}?q=${lat},${lng}(${encodeURIComponent(name)})`;
const regionName = id => REGIONS.find(r => r.id === id)?.name ?? '';
const stars = n => { n = Math.min(3, Math.max(1, Math.round(Number(n)) || 1)); return '★'.repeat(n) + '☆'.repeat(3 - n); };
const rarityLabel = n => ({ 1: 'Algemeen', 2: 'Regelmatig', 3: 'Zeldzaam' })[n] || '';

function toast(msg, ms = 2200) {
  $$('.toast').forEach(t => t.remove());
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

async function hydrate(root = view) {
  for (const img of $$('img[data-photo]', root)) {
    if (img.src) continue;
    const url = await photoURL(img.dataset.photo);
    if (url) img.src = url; else img.closest('.ph, .pv')?.remove();
  }
}

// Open panelen; bij navigatie naar een ander scherm worden ze gesloten.
const openSheets = new Set();
function closeSheetsForNavigation() { for (const e of [...openSheets]) if (e.hash !== location.hash) e.close('nav'); }
function openSheet(html, { onClose } = {}) {
  const bd = document.createElement('div');
  bd.className = 'sheet-backdrop';
  bd.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><div class="grab"></div>${html}</div>`;
  document.body.append(bd);
  document.body.style.overflow = 'hidden';
  let closed = false;
  const entry = { hash: location.hash };
  const close = (reason) => {
    if (closed) return; closed = true;
    openSheets.delete(entry);
    bd.remove(); if (!openSheets.size) document.body.style.overflow = '';
    onClose?.(reason);
  };
  entry.close = close; openSheets.add(entry);
  bd.addEventListener('click', e => { if (e.target === bd) close('cancel'); });
  $$('[data-close]', bd).forEach(b => b.addEventListener('click', () => close('cancel')));
  return { root: $('.sheet', bd), close };
}

function lightbox(url, actionsHtml = '', bind) {
  const lb = document.createElement('div');
  lb.className = 'lightbox';
  lb.innerHTML = `<img src="${url}" alt=""><button aria-label="Sluiten">✕</button>${actionsHtml ? `<div style="position:absolute;bottom:calc(20px + env(safe-area-inset-bottom));left:0;right:0;display:flex;gap:10px;justify-content:center;flex-wrap:wrap;padding:0 16px">${actionsHtml}</div>` : ''}`;
  document.body.append(lb);
  const close = () => lb.remove();
  $('button[aria-label]', lb).onclick = close;
  lb.addEventListener('click', e => { if (e.target === lb || e.target.tagName === 'IMG') close(); });
  bind?.(lb, close);
}

function confirmSheet(msg, okLabel = 'Verwijderen') {
  return new Promise(resolve => {
    const s = openSheet(`<p style="font-size:1.05rem">${esc(msg)}</p>
      <div class="row"><button class="btn secondary block" data-close>Annuleren</button><button class="btn block" style="background:var(--danger)" id="ok">${esc(okLabel)}</button></div>`,
      { onClose: r => resolve(r === 'ok') });
    $('#ok', s.root).onclick = () => s.close('ok');
  });
}

// Fotokiezer voor formulieren
function photoPicker(wrap, initial = [], opts = {}) {
  const ids = [...initial];
  const added = [], removed = [];
  const render = () => {
    wrap.innerHTML = ids.map(id => `<div class="pv"><img data-photo="${esc(id)}" alt=""><button type="button" data-rm="${esc(id)}" aria-label="Verwijder foto">✕</button></div>`).join('')
      + `<label class="add" title="Foto toevoegen">📷<input type="file" accept="image/*" multiple hidden></label>`;
    hydrate(wrap);
  };
  wrap.addEventListener('change', async e => {
    if (e.target.type !== 'file') return;
    const files = [...e.target.files];
    if (!files.length) return;
    toast(files.length > 1 ? `${files.length} foto's verwerken…` : 'Foto verwerken…');
    for (const f of files) {
      try {
        if (opts.onGps) { const g = await readGps(f); if (g) opts.onGps(g); }
        const id = await savePhoto(f); ids.push(id); added.push(id);
      }
      catch { toast('Kon een foto niet lezen.'); }
    }
    $$('.toast').forEach(t => t.remove());
    e.target.value = '';
    render();
  });
  wrap.addEventListener('click', e => {
    const rm = e.target.closest('[data-rm]');
    if (!rm) return;
    const id = rm.dataset.rm;
    ids.splice(ids.indexOf(id), 1); removed.push(id); render();
  });
  render();
  return {
    get ids() { return [...ids]; },
    async commit() { for (const id of removed) await deletePhoto(id); },
    async cancel() { for (const id of added) await deletePhoto(id); },
  };
}

function getLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Locatie niet beschikbaar'));
    navigator.geolocation.getCurrentPosition(
      p => resolve({ lat: +p.coords.latitude.toFixed(5), lng: +p.coords.longitude.toFixed(5) }),
      reject, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  });
}

// Locatie van een verhaal of waarneming: uit de foto, je huidige locatie of zelf aanwijzen op de kaart.
const geoHtml = () => `<div class="row wrap" style="margin-top:6px;gap:6px"><button type="button" class="btn secondary sm" data-geo>📍 Huidige locatie</button><button type="button" class="btn secondary sm" data-geo-map>🗺️ Kies op kaart</button></div>
    <div class="row small" style="margin-top:2px;min-height:30px"><span class="muted" data-geo-label style="flex:1"></span><button type="button" class="btn ghost sm" data-geo-clear hidden>✕ Wissen</button></div>`;
function bindLocationButton(root, state) {
  const btn = $('[data-geo]', root);
  if (!btn) return () => {};
  const label = $('[data-geo-label]', root), clear = $('[data-geo-clear]', root), mapBtn = $('[data-geo-map]', root);
  const show = () => {
    const has = Number.isFinite(state.lat) && Number.isFinite(state.lng);
    label.textContent = has ? `📍 ${state.lat}, ${state.lng}${state.src ? ` · ${state.src}` : ''}` : 'Nog geen locatie (nodig om het op de kaart te zien)';
    if (clear) clear.hidden = !has;
  };
  show();
  btn.onclick = async () => {
    btn.disabled = true; btn.textContent = 'Zoeken…';
    try { Object.assign(state, await getLocation(), { src: 'huidige locatie' }); show(); }
    catch { toast('Locatie niet gevonden. Sta locatietoegang toe of probeer buiten.'); }
    btn.disabled = false; btn.textContent = '📍 Huidige locatie';
  };
  if (mapBtn) mapBtn.onclick = async () => { const p = await pickOnMap(Number.isFinite(state.lat) ? state : null); if (p) { Object.assign(state, p, { src: 'gekozen op de kaart' }); show(); } };
  if (clear) clear.onclick = () => { state.lat = undefined; state.lng = undefined; state.src = ''; show(); };
  // Voor foto's met GPS: alleen invullen als er nog geen locatie is.
  return g => { if (!Number.isFinite(state.lat)) { Object.assign(state, g, { src: 'uit de foto' }); show(); toast('📍 Plek overgenomen uit de foto'); } };
}

function pickOnMap(initial) {
  return new Promise(resolve => {
    let chosen = initial ? { lat: initial.lat, lng: initial.lng } : null, map = null;
    const sh = openSheet(`<h2>🗺️ Waar was het?</h2>
      <p class="small muted" style="margin-top:0">Tik op de plek waar je het dier zag of de foto nam. Zoom in voor meer precisie.</p>
      <div id="pickMap" class="planmap" style="height:50vh;max-height:520px"></div>
      <div class="small muted" id="pickLbl" style="margin-top:6px">Nog geen plek gekozen</div>
      <div class="row" style="margin-top:12px"><span class="spacer"></span><button class="btn secondary" data-close>Annuleren</button><button class="btn" id="pickOk" ${chosen ? '' : 'disabled'}>Deze plek</button></div>`,
    { onClose: r => { try { map?.remove(); } catch { /* al weg */ } resolve(r === 'ok' ? chosen : null); } });
    $('#pickOk', sh.root).onclick = () => sh.close('ok');
    (async () => {
      try {
        const m = await makeBaseMap($('#pickMap', sh.root), { cleanup: false });
        map = m.map;
        let marker = null;
        const set = ll => {
          chosen = { lat: +ll.lat.toFixed(5), lng: +ll.lng.toFixed(5) };
          if (marker) marker.setLatLng(ll); else marker = m.L.marker(ll, { icon: m.L.divIcon({ className: 'pin', html: '🐾', iconSize: [26, 26], iconAnchor: [13, 13] }) }).addTo(map);
          $('#pickLbl', sh.root).textContent = `📍 ${chosen.lat}, ${chosen.lng}`;
          $('#pickOk', sh.root).disabled = false;
        };
        if (chosen) { set(m.L.latLng(chosen.lat, chosen.lng)); map.setView([chosen.lat, chosen.lng], 11); }
        map.on('click', e => set(e.latlng));
      } catch { $('#pickMap', sh.root).innerHTML = '<div class="empty">De kaart kon niet geladen worden.</div>'; }
    })();
  });
}

// ============ Data-toegang ============
async function allAnimals() {
  const custom = await db.getKV('customAnimals', []);
  return [...ANIMALS, ...custom];
}
// Het dierenboek is altijd gezamenlijk: je eigen waarnemingen én die van je reisgenoten in gedeelde reizen.
async function sightingsByAnimal() {
  const map = new Map();
  for (const s of await db.all('sightings')) {
    if (!map.has(s.animalId)) map.set(s.animalId, []);
    map.get(s.animalId).push(s);
  }
  for (const list of map.values()) list.sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  return map;
}
async function coverFor(animalId, sightings) {
  const c = (await db.getKV('covers', {}))[animalId];
  const all = (sightings || []).flatMap(s => s.photos || []);
  if (c && all.includes(c)) return c;
  return all[0] || null;
}
async function trips() {
  return (await db.all('trips')).sort((a, b) => (b.start || '').localeCompare(a.start || ''));
}
async function currentTrip() {
  const list = await trips();
  const t = todayISO();
  return list.find(x => x.start <= t && t <= x.end)
    || list.filter(x => x.start > t).sort((a, b) => a.start.localeCompare(b.start))[0]
    || list[0] || null;
}

// ============ Router ============
const routes = [];
const route = (pattern, fn, opts = {}) => routes.push({ re: new RegExp('^' + pattern.replace(/:(\w+)/g, '([^/]+)') + '$'), fn, ...opts });

let currentCleanup = null;
// Schermen worden na elkaar opgebouwd; komt er tijdens het opbouwen een nieuwe aanvraag,
// dan volgt nog één ronde zodat altijd het laatst gevraagde scherm zichtbaar is.
let renderBusy = null, renderAgain = false;
function render() {
  if (renderBusy) { renderAgain = true; return renderBusy; }
  renderBusy = (async () => { do { renderAgain = false; await renderOnce(); } while (renderAgain); })().finally(() => { renderBusy = null; });
  return renderBusy;
}
async function renderOnce() {
  if (await lock.isEnabled() && !lock.isUnlocked()) { showLockScreen(); return; }
  if (!render.migrated) { render.migrated = true; await migrateCovers().catch(() => {}); }
  let path;
  try { path = decodeURIComponent(location.hash.slice(1) || '/'); } catch { path = '/'; }
  currentCleanup?.(); currentCleanup = null;
  $$('.fab').forEach(f => f.remove());
  $('#topActions').innerHTML = '';
  for (const r of routes) {
    const m = path.match(r.re);
    if (!m) continue;
    $$('.bottomnav a').forEach(a => a.classList.toggle('active', a.dataset.tab === r.tab));
    const back = $('#backBtn');
    back.hidden = !r.parent;
    back.onclick = () => { if (history.length > 1 && sessionStorage.getItem('nav')) history.back(); else location.hash = typeof r.parent === 'function' ? r.parent(...m.slice(1)) : r.parent; };
    setTitle(r.title || 'Namibië');
    view.innerHTML = '';
    view.onclick = null;
    view.className = '';
    try { await r.fn(...m.slice(1)); } catch (e) { console.error(e); view.innerHTML = `<div class="empty"><div class="big">🌵</div>Er ging iets mis: ${esc(e.message)}</div>`; }
    // Is de app vergrendeld terwijl deze pagina nog laadde? Dan niets laten staan.
    if (lockSettings.enabled && !lock.isUnlocked()) { showLockScreen(); return; }
    hydrate();
    window.scrollTo(0, 0);
    return;
  }
  location.hash = '#/';
}
const setTitle = t => { $('#title').textContent = t; document.title = t === 'Namibië' ? 'Namibië Reisapp' : `${t} · Namibië`; };
window.addEventListener('hashchange', () => { sessionStorage.setItem('nav', '1'); closeSheetsForNavigation(); render(); });

function fab(label, onClick) {
  const b = document.createElement('button');
  b.className = 'fab'; b.textContent = '+'; b.setAttribute('aria-label', label);
  b.onclick = onClick;
  document.body.append(b);
}

// ============ HOME ============
const initial = (name, email) => esc(((name || email || '?').trim()[0] || '?').toUpperCase());
async function accountSummary() {
  if (!cloud.configured()) return null;
  const me = ME || await refreshMe().catch(() => null);
  if (!me) return { loggedIn: false };
  const [name, all, last, pending] = await Promise.all([cloud.myDisplayName(), db.all('trips'), db.getKV('lastSync', 0), cloud.pendingCount()]);
  return { loggedIn: true, me, name, shared: all.filter(t => t.cloud && !t.cloud.removed).length, last, pending };
}
// ---- Tijdlijn op het beginscherm: wat er is gebeurd in je gedeelde reizen ----
const sameDay = (a, b) => new Date(a).toDateString() === new Date(b).toDateString();
function dayLabel(ts) {
  const now = Date.now();
  if (sameDay(ts, now)) return 'Vandaag';
  if (sameDay(ts, now - 864e5)) return 'Gisteren';
  return new Date(ts).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' });
}
const itemTime = x => Math.max(x.updated || 0, x.created || 0) || Date.parse(x.date || '') || 0;

async function timelineItems(onlyShared) {
  const [allTrips, entries, sightings, feed] = await Promise.all([db.all('trips'), db.all('entries'), db.all('sightings'), cloud.configured() ? cloud.feed() : []]);
  const tripsById = new Map(allTrips.filter(t => !onlyShared || isShared(t)).map(t => [t.id, t]));
  const out = [];
  const edited = x => x.editedBy && x.updated && x.created && x.updated - x.created > 60e3;
  for (const e of entries) {
    const trip = tripsById.get(e.tripId); if (!trip) continue;
    out.push({ kind: 'entry', at: itemTime(e), trip, x: e, who: edited(e) ? e.editedBy : e.by, edit: edited(e) });
  }
  for (const s of sightings) {
    const trip = tripsById.get(s.tripId); if (!trip) continue;
    out.push({ kind: 'sighting', at: itemTime(s), trip, x: s, who: edited(s) ? s.editedBy : s.by, edit: edited(s) });
  }
  for (const ev of feed) {
    const trip = tripsById.get(ev.tripId);
    if (trip && ev.kind === 'plan') out.push({ kind: 'plan', at: ev.at, trip, ev, who: ev.who });
  }
  if (cloud.configured()) {
    const ents = new Map(entries.map(e => [e.id, e]));
    for (const r of Object.values(await db.getKV('reactions', {}))) {
      const trip = tripsById.get(r.tripId);
      if (!trip || r.deleted || r.kind !== 'comment' || !ents.has(r.target)) continue;
      out.push({ kind: 'comment', at: r.created || 0, trip, r, entry: ents.get(r.target), who: r.by });
    }
  }
  return out.sort((a, b) => b.at - a.at);
}

function timelineHtml(items, { names, animals, shared }) {
  const who = id => !id || id === ME?.id ? 'Jij' : (names[id] || 'Een reisgenoot');
  const q = v => `“${v}”`;
  let last = '';
  return items.map(it => {
    const d = dayLabel(it.at), head = d !== last ? `<div class="tl-day">${esc(d)}</div>` : '';
    last = d;
    const base = `#/reis/${encodeURIComponent(it.trip.id)}`;
    let ico = '🗺️', text = '', href = base, photos = [], sub = '';
    if (it.kind === 'entry') {
      const e = it.x;
      ico = '📔'; href = base;
      text = it.edit ? `bewerkte het verhaal${e.title ? ` ${q(e.title)}` : ''}` : `schreef een verhaal${e.title ? `: ${q(e.title)}` : ''}`;
      sub = (e.text || '').replace(/\s+/g, ' ').slice(0, 110);
      photos = e.photos || [];
    } else if (it.kind === 'sighting') {
      const s = it.x, a = animals.find(y => y.id === s.animalId);
      ico = a?.emoji || '🐾'; href = `${base}/dieren/${encodeURIComponent(s.animalId)}`;
      text = it.edit ? `bewerkte de waarneming van ${a ? a.name : 'een dier'}` : `spotte ${a ? a.name : 'een dier'}`;
      sub = [s.place, s.note].filter(Boolean).join(' · ').slice(0, 110);
      photos = s.photos || [];
    } else if (it.kind === 'comment') {
      ico = '💬'; href = base;
      text = `reageerde op ${q(it.entry.title || 'een verhaal')}`;
      sub = it.r.text.replace(/\s+/g, ' ').slice(0, 110);
    } else {
      href = `${base}/plan`;
      text = feedText(it.ev, animals);
    }
    const name = who(it.who);
    return `${head}<a class="tl-item" href="${href}">
      <span class="tl-dot">${esc(ico)}</span>
      <div class="tl-body">
        <div class="tl-text">${shared ? `<b>${esc(name)}</b> ` : ''}${esc(shared ? text : text.charAt(0).toUpperCase() + text.slice(1))}</div>
        ${sub ? `<div class="tl-sub">${esc(sub)}</div>` : ''}
        ${photos.length ? `<div class="tl-photos">${photos.slice(0, 3).map(p => `<img data-photo="${esc(p)}" alt="">`).join('')}${photos.length > 3 ? `<span class="tl-more">+${photos.length - 3}</span>` : ''}</div>` : ''}
        <div class="tl-meta">${shared ? '👥 ' : '🧳 '}${esc(it.trip.name)} · ${esc(new Date(it.at).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' }))}</div>
      </div></a>`;
  }).join('');
}

route('/', async () => {
  setTimeout(() => refreshHomeWeather(), 50);
  const [trip, sMap, animals, entries, visited, bookings] = await Promise.all([
    currentTrip(), sightingsByAnimal(), allAnimals(), db.all('entries'), db.getKV('visited', []), db.getKV('bookings', [])]);
  const t = todayISO();
  const got = animals.filter(a => sMap.has(a.id)).length;
  const photoCount = (await db.all('photos')).length;
  const acc = await accountSummary();
  const unread = acc?.loggedIn ? await cloud.unreadCount() : 0;
  $('#topActions').innerHTML = (acc?.loggedIn ? bellHtml(unread) : '') + (acc
    ? `<a class="icon-btn" href="#/account" aria-label="Mijn account">${acc.loggedIn ? `<span class="avatar sm">${initial(acc.name, acc.me.email)}</span>` : '👤'}</a>`
    : `<a class="icon-btn" href="#/instellingen" aria-label="Instellingen">⚙️</a>`);

  let heroTitle = 'Welkom in Namibië', heroSub = 'Jouw reisgids, dagboek en dierencollectie – ook offline.', kicker = 'Land van de oneindige horizon';
  if (trip) {
    const total = daysBetween(trip.start, trip.end) + 1;
    if (t < trip.start) { const n = daysBetween(t, trip.start); kicker = esc(trip.name); heroTitle = `Nog ${n} ${n === 1 ? 'dag' : 'dagen'}!`; heroSub = `Vertrek op ${fmtDate(trip.start)}. Tijd om je paklijst af te vinken.`; }
    else if (t <= trip.end) { const n = daysBetween(trip.start, t) + 1; kicker = esc(trip.name); heroTitle = `Dag ${n} van ${total}`; heroSub = fmtDateLong(t); }
    else { kicker = esc(trip.name); heroTitle = 'Wat een reis!'; heroSub = `${total} dagen Namibië – blader terug door je dagboek.`; }
  }
  const tonight = bookings.find(b => b.checkin && b.checkin <= t && (!b.checkout || t < b.checkout));
  const tip = TIPS[(new Date().getDate() + new Date().getMonth()) % TIPS.length];
  const todayStop = trip && t >= trip.start && t <= trip.end ? stopOnDate(trip, t) : null;

  // Tijdlijn: wat er is gebeurd in je gedeelde reizen (zonder gedeelde reis: je eigen reizen).
  const sharedTrips = (await db.all('trips')).filter(isShared);
  const hasShared = sharedTrips.length > 0;
  const tlAll = await timelineItems(hasShared);
  const TL_MAX = 25;
  const tl = tlAll.slice(0, TL_MAX);
  const names = hasShared ? await cloud.profileNames() : {};
  const shareHint = !acc ? ''
    : !acc.loggedIn ? `<a class="card tight row" href="#/account" style="text-decoration:none;color:inherit"><span style="font-size:1.6rem">👥</span><div style="flex:1"><b>Samen reizen</b><div class="small muted">Log in en deel een reis: dan zie je hier alles wat je reisgenoten schrijven, spotten en plannen.</div></div><span class="chev">›</span></a>`
    : !hasShared ? `<a class="card tight row" href="#/reis" style="text-decoration:none;color:inherit"><span style="font-size:1.6rem">👥</span><div style="flex:1"><b>Deel een reis</b><div class="small muted">Nodig je reisgenoten uit of open hun uitnodiging. Dan zie je hier wat de groep beleeft.</div></div><span class="chev">›</span></a>` : '';
  const timeline = `
    <div class="section-title"><h2>${hasShared ? 'Tijdlijn gedeelde reizen' : 'Tijdlijn'}</h2>${acc?.loggedIn ? `<a href="#/meldingen" class="small">🔔 Meldingen ›</a>` : ''}</div>
    ${tl.length ? `<div class="hometl" id="timeline">${timelineHtml(tl, { names, animals, shared: hasShared })}</div>
      ${tlAll.length > TL_MAX ? `<p class="small muted" style="text-align:center">Oudere activiteit vind je in <a href="#/reis">Gedeelde reizen</a>.</p>` : ''}`
      : `<div class="empty" style="padding:24px 12px"><div class="big">🕰️</div>${hasShared ? 'Nog niets gebeurd in je gedeelde reizen. Schrijf een verhaal of spot een dier – je reisgenoten zien het hier ook.' : 'Hier verschijnt wat je schrijft, spot en plant in je reizen.'}</div>`}
    ${shareHint}`;

  view.innerHTML = `
    <section class="hero">
      <div class="kicker">${kicker}</div>
      <h1>${heroTitle}</h1>
      <p>${heroSub}</p>
      <div class="tree" aria-hidden="true">🌳</div>
    </section>

    ${todayStop ? `<a class="card tight" href="#/reis/${encodeURIComponent(trip.id)}/plan" style="display:block;text-decoration:none;color:inherit">
      <div class="small muted">📍 Vandaag volgens je reisplan</div><b>${esc(todayStop.stop.name)}</b>${todayStop.stop.stay ? ` <span class="muted">· 🛏️ ${esc(todayStop.stop.stay)}</span>` : ''}
      ${todayStop.next && todayStop.stop.leave === addDays(t, 1) ? `<div class="small" style="margin-top:4px">Morgen: → ${esc(todayStop.next.name)} (ca. ${todayStop.stop.km} km, ${fmtHours(todayStop.stop.km)})</div>` : ''}
      ${todayStop.stop.nights === 0 && todayStop.next ? `<div class="small" style="margin-top:4px">Vandaag door naar ${esc(todayStop.next.name)} (ca. ${todayStop.stop.km} km)</div>` : ''}</a>` : ''}
    ${!todayStop && tonight ? `<a class="card tight row" href="#/ontdek/overnachten" style="text-decoration:none;color:inherit"><span style="font-size:1.6rem">🛏️</span><div><div class="small muted">Vannacht slaap je in</div><b>${esc(tonight.name)}</b>${tonight.place ? ` <span class="muted">· ${esc(tonight.place)}</span>` : ''}</div></a>` : ''}

    <a class="card tight row" id="wxHome" href="#/weer" style="text-decoration:none;color:inherit">${wxHomeHtml(await db.getKV('weather', null), trip, todayStop)}</a>

    <div class="stats">
      <a class="stat" href="#/collectie"><b>${got}<small style="font-size:.8rem;color:var(--muted)">/${animals.length}</small></b><span>Dieren</span></a>
      <a class="stat" href="#/reis"><b>${entries.length}</b><span>Verhalen</span></a>
      <a class="stat" href="#/ontdek"><b>${visited.length}</b><span>Plekken bezocht</span></a>
    </div>

    <div class="quick">
      <a href="#/reis/nieuw"><span class="ico">✍️</span>Verhaal</a>
      <a href="#/spot"><span class="ico">📸</span>Dier gespot</a>
      <a href="${trip ? `#/reis/${encodeURIComponent(trip.id)}/plan` : '#/reis'}"><span class="ico">🗺️</span>Reisplan</a>
      <a href="#/ontdek/activiteiten"><span class="ico">🎯</span>Activiteiten</a>
      <a href="#/paklijst"><span class="ico">🎒</span>Paklijst</a>
      <a href="#/nood"><span class="ico">🆘</span>Nood</a>
      <a href="#/ontdek/kaart"><span class="ico">🧭</span>Kaart</a>
      <a href="#/weer"><span class="ico">🌤️</span>Weer</a>
    </div>

    ${timeline}

    <div class="card" style="background:var(--accent-soft);border-color:transparent;margin-top:16px">
      <div class="small" style="font-weight:800;color:var(--accent-2)">💡 TIP VAN DE DAG</div>
      <div>${esc(tip)}</div>
    </div>

    <p class="small muted" style="text-align:center">${photoCount} foto's veilig opgeslagen op dit toestel · <a href="#/instellingen">Back-up maken</a></p>
  `;
}, { tab: 'home', title: 'Namibië' });

// Snel een dier spotten
route('/spot', async () => {
  const animals = await allAnimals();
  const sMap = await sightingsByAnimal();
  setTitle('Welk dier zag je?');
  view.innerHTML = `
    <input class="search" id="q" placeholder="Zoek een dier… (bijv. olifant)" autocomplete="off">
    <div class="list" id="res"></div>
    <a class="btn secondary block" href="#/collectie/nieuw">＋ Eigen soort toevoegen</a>`;
  const res = $('#res');
  const draw = q => {
    const f = q.trim().toLowerCase();
    const list = animals.filter(a => !f || a.name.toLowerCase().includes(f) || (a.sci || '').toLowerCase().includes(f));
    res.innerHTML = list.map(a => `<a class="list-item" href="#/collectie/${encodeURIComponent(a.id)}?spot">
      <span class="lead">${esc(a.emoji)}</span><div class="body"><div class="title">${esc(a.name)}</div><div class="sub">${esc(a.sci || '')}</div></div>
      ${sMap.has(a.id) ? '<span class="tag gold">✓ verzameld</span>' : '<span class="chev">›</span>'}</a>`).join('') || '<div class="empty">Niets gevonden. Voeg een eigen soort toe.</div>';
  };
  $('#q').addEventListener('input', e => draw(e.target.value));
  draw('');
  $('#q').focus();
}, { tab: 'collectie', title: 'Dier gespot', parent: '#/' });

// ============ DAGBOEK ============
route('/reis', async () => {
  const list = await trips();
  const entries = await db.all('entries');
  if (!list.length) {
    view.innerHTML = `<div class="empty"><div class="big">👥</div><h2>Nog geen reizen</h2>
      <p>Maak een reis aan en deel hem met je reisgenoten: samen een reisplan, dagboek en dierenboek. Of open de uitnodiging die je hebt gekregen.</p>
      <button class="btn" id="new">＋ Nieuwe reis</button>
      ${cloud.configured() ? '<div style="margin-top:10px"><button class="btn ghost" id="openInv">🔗 Uitnodiging van een reisgenoot openen</button></div>' : ''}</div>`;
    $('#new').onclick = () => tripForm();
    $('#openInv')?.addEventListener('click', openInviteSheet);
    return;
  }
  view.innerHTML = `<div class="list">${list.map(tr => {
    const n = entries.filter(e => e.tripId === tr.id).length;
    return `<a class="list-item" href="#/reis/${encodeURIComponent(tr.id)}"><span class="lead">🧳</span><div class="body"><div class="title">${esc(tr.name)}</div>
      <div class="sub">${tr.cloud && !tr.cloud.removed ? '👥 gedeeld · ' : ''}${fmtDate(tr.start, { day: 'numeric', month: 'short', year: 'numeric' })} – ${fmtDate(tr.end, { day: 'numeric', month: 'short', year: 'numeric' })} · ${n} ${n === 1 ? 'verhaal' : 'verhalen'}</div></div><span class="chev">›</span></a>`;
  }).join('')}</div>
  <button class="btn secondary block" id="new">＋ Nieuwe reis</button>
  ${cloud.configured() ? '<button class="btn ghost block" id="openInv" style="margin-top:6px">🔗 Uitnodiging openen</button>' : ''}`;
  $('#new').onclick = () => tripForm();
  $('#openInv')?.addEventListener('click', openInviteSheet);
}, { tab: 'reis', title: 'Gedeelde reizen' });

route('/reis/nieuw', async () => {
  const trip = await currentTrip();
  if (!trip) { location.replace('#/reis'); toast('Maak eerst een reis aan.'); return; }
  location.replace('#/reis/' + trip.id);
  const place = sessionStorage.getItem('prefillPlace') || '';
  sessionStorage.removeItem('prefillPlace');
  setTimeout(() => entryForm(trip, null, place), 50);
}, { tab: 'reis' });

function tripForm(trip) {
  const isNew = !trip;
  trip = trip || { id: uid(), name: 'Mijn Namibië-reis', start: todayISO(), end: todayISO(), created: Date.now() };
  const s = openSheet(`
    <h2>${isNew ? 'Nieuwe reis' : 'Reis bewerken'}</h2>
    <label class="f">Naam</label><input class="input" id="name" value="${esc(trip.name)}">
    <div class="row"><div style="flex:1"><label class="f">Vertrek</label><input class="input" type="date" id="start" value="${esc(trip.start)}"></div>
    <div style="flex:1"><label class="f">Terug</label><input class="input" type="date" id="end" value="${esc(trip.end)}"></div></div>
    <label class="f">Reisgenoten (optioneel)</label><input class="input" id="who" value="${esc(trip.who || '')}" placeholder="Bijv. Anna, Tom">
    <div class="row" style="margin-top:18px">
      ${isNew ? '' : '<button class="btn danger" id="del">Verwijderen</button>'}
      <span class="spacer"></span><button class="btn secondary" data-close>Annuleren</button><button class="btn" id="save">Opslaan</button></div>`);
  $('#save', s.root).onclick = async () => {
    trip.name = $('#name', s.root).value.trim() || 'Mijn reis';
    trip.start = $('#start', s.root).value; trip.end = $('#end', s.root).value;
    if (trip.end < trip.start) trip.end = trip.start;
    trip.who = $('#who', s.root).value.trim();
    await db.put('trips', trip);
    await cloud.changed(trip.id, 'trip', 'trip');
    s.close('ok');
    if (isNew) location.hash = '#/reis/' + encodeURIComponent(trip.id) + '/plan'; else render();
  };
  $('#del', s.root)?.addEventListener('click', async () => {
    s.close('ok');
    if (!(await confirmSheet(`"${trip.name}" en alle verhalen en foto's daarin verwijderen?`))) return;
    if (trip.cloud && !trip.cloud.removed) {
      const owner = trip.cloud.role === 'owner';
      if (!(await confirmSheet(owner ? 'Dit is een gedeelde reis. Het delen wordt gestopt en de reis wordt ook voor je reisgenoten van de server verwijderd.' : 'Dit is een gedeelde reis. Je verlaat de reis; voor je reisgenoten blijft hij bestaan.', owner ? 'Stoppen en verwijderen' : 'Verlaten en verwijderen'))) return;
      try { owner ? await cloud.stopSharing(trip) : await cloud.leaveTrip(trip); }
      catch (e) { toast('Lukt niet zonder internet: ' + e.message, 4000); return; }
    }
    for (const sg of await db.byIndex('sightings', 'tripId', trip.id)) if (!isMine(sg)) { for (const p of sg.photos || []) await deletePhoto(p); await db.del('sightings', sg.id); }
    for (const e of await db.byIndex('entries', 'tripId', trip.id)) { for (const p of e.photos || []) await deletePhoto(p); await db.del('entries', e.id); }
    await db.del('trips', trip.id);
    location.hash = '#/reis';
  });
}

route('/reis/:id', async id => {
  const trip = await db.get('trips', id);
  if (!trip) { location.hash = '#/reis'; return; }
  setTitle(trip.name);
  const entries = (await db.byIndex('entries', 'tripId', id)).sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
  const total = daysBetween(trip.start, trip.end) + 1;
  const photos = entries.reduce((n, e) => n + (e.photos?.length || 0), 0);
  const km = entries.reduce((n, e) => n + (Number(e.km) || 0), 0);

  $('#topActions').innerHTML = `<button class="icon-btn" id="editTrip" aria-label="Reis bewerken">✏️</button>`;
  $('#editTrip').onclick = () => tripForm(trip);

  const names = trip.cloud ? await cloud.profileNames() : {};
  const shared = isShared(trip);
  const reacts = shared ? await cloud.reactions(trip.id) : [];
  view.innerHTML = tripTabs(trip, 'dagboek') + `
    <div class="card">
      <div class="muted small">${fmtDateLong(trip.start)} – ${fmtDateLong(trip.end)}</div>
      ${trip.who ? `<div class="small">👥 ${esc(trip.who)}</div>` : ''}
      <div class="stats" style="margin:12px 0 0">
        <div class="stat"><b>${total}</b><span>Dagen</span></div>
        <div class="stat"><b>${photos}</b><span>Foto's</span></div>
        <div class="stat"><b>${km.toLocaleString('nl-NL')}</b><span>Km gereden</span></div>
      </div>
      ${entries.length ? `<a class="btn secondary sm" href="#/reis/${encodeURIComponent(trip.id)}/fotoboek" style="margin-top:12px">📖 Fotoboek maken</a>` : ''}
    </div>
    ${entries.length ? `<div class="timeline">${entries.map(e => {
      const day = daysBetween(trip.start, e.date) + 1;
      return `<article class="card entry" data-id="${esc(e.id)}">
        <div class="date">${day >= 1 && day <= total ? `Dag ${day} · ` : ''}${fmtDate(e.date)}</div>
        <h3 style="margin:2px 0 4px">${esc(e.title || 'Zonder titel')}</h3>
        ${!isMine(e) || e.editedBy ? `<div class="small" style="color:var(--sky)">✍️ ${esc(isMine(e) ? 'Jij' : names[e.by] || 'Reisgenoot')}${e.editedBy && e.editedBy !== e.by ? ` · bewerkt door ${esc(e.editedBy === ME?.id ? 'jou' : names[e.editedBy] || 'een reisgenoot')}` : ''}</div>` : ''}
        ${e.place || e.stay ? `<div class="small muted">${e.place ? `📍 ${esc(e.place)}` : ''}${e.place && e.stay ? ' · ' : ''}${e.stay ? `🛏️ ${esc(e.stay)}` : ''}${Number(e.km) > 0 ? ` · 🚙 ${esc(Number(e.km))} km` : ''}</div>` : ''}
        ${e.text ? `<div class="text" style="margin-top:8px">${esc(e.text)}</div>` : ''}
        ${e.photos?.length ? `<div class="photos">${e.photos.map(p => `<img data-photo="${esc(p)}" data-lb alt="">`).join('')}</div>` : ''}
        <div class="row" style="margin-top:8px"><span class="spacer"></span>
          ${e.lat ? `<a class="btn ghost sm" href="${esc(mapsSearch(Number(e.lat) + ',' + Number(e.lng)))}" target="_blank" rel="noopener">🗺️ Kaart</a>` : ''}
          ${canEditItem(trip, e) ? `<button class="btn ghost sm" data-edit="${esc(e.id)}">Bewerken</button>` : ''}</div>
        ${shared ? `<div class="react" data-react="${esc(e.id)}">${reactHtml(trip, e, reacts.filter(r => r.target === e.id), names)}</div>` : ''}
      </article>`;
    }).join('')}</div>` : `<div class="empty"><div class="big">✍️</div>Nog geen verhalen. Tik op ＋ om je eerste dag vast te leggen.</div>`}
  `;
  view.onclick = ev => {
    const ed = ev.target.closest('[data-edit]');
    if (ed) entryForm(trip, entries.find(x => x.id === ed.dataset.edit));
    const img = ev.target.closest('img[data-lb]');
    if (img?.src) lightbox(img.src);
    if (shared) reactClick(ev, trip, entries);
  };
  view.onsubmit = ev => { if (shared) reactSubmit(ev, trip, entries); };
  if (canEditTrip(trip)) fab('Nieuw verhaal', () => entryForm(trip));
}, { tab: 'reis', parent: '#/reis' });

// ---- Reacties en likes (🐾 "Mooi!") op verhalen in een gedeelde reis; ook kijkers mogen reageren ----
const timeAgo = ts => {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'zojuist';
  if (m < 60) return `${m} min`;
  if (m < 24 * 60) return `${Math.round(m / 60)} u`;
  return new Date(ts).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' });
};
function reactHtml(trip, e, list, names) {
  const me = ME?.id;
  const likes = list.filter(r => r.kind === 'like');
  const cmts = list.filter(r => r.kind === 'comment');
  const iLike = !!me && likes.some(r => r.by === me);
  const nm = id => id === me ? 'Jij' : (names[id] || 'Reisgenoot');
  const likers = [...new Set(likes.map(r => r.by))].sort((a, b) => (b === me) - (a === me)).map(nm);
  const owner = trip.cloud?.role === 'owner';
  return `
    <div class="react-bar">
      <button class="paw ${iLike ? 'on' : ''}" data-like="${esc(e.id)}" aria-pressed="${iLike}" ${me ? '' : 'disabled'} aria-label="${iLike ? 'Niet meer mooi vinden' : 'Mooi!'}"><span class="pi">🐾</span><span>${iLike ? 'Mooi!' : 'Mooi'}</span>${likes.length ? `<span class="cnt">${likes.length}</span>` : ''}</button>
      <button class="cbtn" data-cfocus="${esc(e.id)}" ${me ? '' : 'disabled'}><span class="pi">💬</span><span>${cmts.length ? `${cmts.length} ${cmts.length === 1 ? 'reactie' : 'reacties'}` : 'Reageer'}</span></button>
    </div>
    ${likers.length ? `<div class="likers">🐾 ${esc(likers.length > 3 ? `${likers.slice(0, 2).join(', ')} en ${likers.length - 2} anderen` : likers.join(likers.length === 2 ? ' en ' : ', '))} ${likers.length === 1 && likers[0] !== 'Jij' ? 'vindt' : 'vinden'} dit mooi</div>` : ''}
    ${cmts.length ? `<div class="cmts">${cmts.map(c => `
      <div class="cmt" data-cid="${esc(c.id)}">
        <span class="avatar sm">${initial(nm(c.by) === 'Jij' ? names[me] || 'J' : nm(c.by))}</span>
        <div class="bubble"><div class="who"><b>${esc(nm(c.by))}</b><span>${esc(timeAgo(c.created || Date.now()))}${c.edited ? ' · bewerkt' : ''}</span>
          ${c.by === me || owner ? `<button class="x" data-cdel="${esc(c.id)}" aria-label="Reactie verwijderen">✕</button>` : ''}</div>
          <div class="txt">${esc(c.text)}</div></div>
      </div>`).join('')}</div>` : ''}
    ${me ? `<form class="cform" data-cform="${esc(e.id)}"><input class="input" name="c" maxlength="2000" placeholder="Schrijf een reactie…" autocomplete="off" enterkeyhint="send"><button class="btn sm" type="submit" aria-label="Plaatsen">➤</button></form>`
      : `<div class="small muted" style="margin-top:6px"><a href="#/account">Log in</a> om te reageren.</div>`}`;
}
async function refreshReact(trip, entryId) {
  const el = $(`.react[data-react="${CSS.escape(entryId)}"]`);
  if (!el) return;
  const [list, names] = await Promise.all([cloud.reactions(trip.id, entryId), cloud.profileNames()]);
  const keep = $('input', el)?.value || '';
  el.innerHTML = reactHtml(trip, { id: entryId }, list, names);
  if (keep && $('input', el)) $('input', el).value = keep;
}
async function reactClick(ev, trip) {
  const like = ev.target.closest('[data-like]');
  if (like) {
    like.disabled = true;
    let on = false;
    try { on = await cloud.toggleLike(trip.id, like.dataset.like); if (on) like.classList.add('pop'); } catch (err) { toast(err.message || 'Mislukt'); }
    setTimeout(() => refreshReact(trip, like.dataset.like), on ? 380 : 0);
    return;
  }
  const f = ev.target.closest('[data-cfocus]');
  if (f) { $(`.cform[data-cform="${CSS.escape(f.dataset.cfocus)}"] input`)?.focus(); return; }
  const del = ev.target.closest('[data-cdel]');
  if (del) {
    const box = del.closest('.react');
    if (!(await confirmSheet('Deze reactie verwijderen?', 'Verwijderen'))) return;
    try { await cloud.removeReaction(trip.id, del.dataset.cdel); } catch (err) { toast(err.message || 'Mislukt'); }
    refreshReact(trip, box.dataset.react);
  }
}
async function reactSubmit(ev, trip) {
  const form = ev.target.closest('[data-cform]');
  if (!form) return;
  ev.preventDefault();
  const input = $('input', form);
  const text = input.value.trim();
  if (!text) return;
  input.disabled = true;
  try { await cloud.addComment(trip.id, form.dataset.cform, text); input.value = ''; }
  catch (err) { toast(err.message || 'Reageren mislukt'); }
  input.disabled = false;
  await refreshReact(trip, form.dataset.cform);
}

// ============ Fotoboek ============
route('/reis/:id/fotoboek', async id => {
  const trip = await db.get('trips', id);
  if (!trip) { location.hash = '#/reis'; return; }
  setTitle('Fotoboek');
  const [entries, sightings, animals, names] = await Promise.all([
    db.byIndex('entries', 'tripId', id), tripSightings(trip), allAnimals(), cloud.profileNames()]);
  entries.sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.created || 0) - (b.created || 0));
  const reacts = isShared(trip) ? await cloud.reactions(trip.id) : [];
  const plan = trip.plan?.length ? planSchedule(trip, trip.plan) : [];
  const saved = await db.getKV('bookOpts', {});
  const opts = { route: true, animals: true, animalPhotos: false, comments: true, newPage: true, ...saved };
  const coverOpts = [...entries.flatMap(e => e.photos || []), ...sightings.flatMap(s => s.photos || [])];
  const { html, photoCount, days } = buildBook({ trip, entries, sightings, animals, names, reactions: reacts, plan, meId: ME?.id, opts });
  const opt = (k, label) => `<label class="bk-opt"><input type="checkbox" data-opt="${k}" ${opts[k] ? 'checked' : ''}> ${label}</label>`;
  view.innerHTML = `
    <style>${BOOK_CSS}</style>
    <div class="card no-print">
      <div class="row"><div style="font-size:2rem">📖</div><div style="flex:1"><b>Fotoboek van ${esc(trip.name)}</b>
        <div class="small muted">${days} ${days === 1 ? 'dag' : 'dagen'} · ${entries.length} ${entries.length === 1 ? 'verhaal' : 'verhalen'} · ${photoCount} foto's</div></div></div>
      <div class="bk-opts">
        ${opt('route', '🗺️ Route')}${opt('animals', '🦁 Dieren')}${opt('animalPhotos', '📷 Alle dierfoto\'s')}${isShared(trip) ? opt('comments', '💬 Reacties') : ''}${opt('newPage', '📄 Elke dag op een nieuwe pagina')}
      </div>
      ${coverOpts.length > 1 ? `<button class="btn ghost sm" id="pickCover" style="margin-top:6px">🖼️ Omslagfoto kiezen</button>` : ''}
      <div class="row" style="margin-top:12px;flex-wrap:wrap;gap:8px">
        <button class="btn" id="print">🖨️ Afdrukken / PDF</button>
        <button class="btn secondary" id="dl">💾 Download (HTML)</button>
      </div>
      <p class="small muted" style="margin:10px 0 0">Kies bij afdrukken <b>"Opslaan als PDF"</b> (formaat A4, achtergrondafbeeldingen aan). Die PDF kun je laten afdrukken bij een fotoboek- of printservice. Lukt afdrukken niet op je telefoon? Gebruik <b>Download</b> en open het bestand op een computer.</p>
    </div>
    <div id="book">${html}</div>`;
  const book = $('#book');
  hydrate(book);
  $$('[data-opt]').forEach(c => c.onchange = async () => { await db.setKV('bookOpts', { ...opts, [c.dataset.opt]: c.checked }); rerender(); });
  $('#pickCover')?.addEventListener('click', () => {
    const s = openSheet(`<h2>Omslagfoto</h2><div class="gallery">${coverOpts.slice(0, 120).map(p => `<div class="ph" data-c="${esc(p)}"><img data-photo="${esc(p)}" alt=""></div>`).join('')}</div>
      <div class="row" style="margin-top:14px"><span class="spacer"></span><button class="btn secondary" data-close>Sluiten</button></div>`);
    hydrate(s.root);
    $$('[data-c]', s.root).forEach(el => el.onclick = async () => { await db.setKV('bookOpts', { ...opts, cover: el.dataset.c }); s.close('ok'); rerender(); });
  });
  const ready = async () => {
    const imgs = $$('img', book);
    await hydrate(book);
    await Promise.all(imgs.map(i => i.complete && i.src ? 0 : new Promise(r => { i.onload = i.onerror = r; setTimeout(r, 4000); })));
  };
  $('#print').onclick = async e => {
    e.target.disabled = true; const t = e.target.textContent; e.target.textContent = 'Foto\'s laden…';
    await ready();
    e.target.disabled = false; e.target.textContent = t;
    document.body.classList.add('printing-book');
    try { window.print(); } catch { toast('Afdrukken wordt hier niet ondersteund. Gebruik Download.'); }
    setTimeout(() => document.body.classList.remove('printing-book'), 1000);
  };
  $('#dl').onclick = async e => {
    const b = e.target; b.disabled = true; b.textContent = 'Bezig…';
    try {
      await ready();
      const out = await standaloneHtml($('.pbook', book), trip.name, async pid => (await db.get('photos', pid))?.blob);
      const blob = new Blob([out], { type: 'text/html' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `Fotoboek ${trip.name.replace(/[\\/:*?"<>|]+/g, '').slice(0, 60)}.html`;
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      toast('Fotoboek gedownload ✓ Open het op een computer en kies Afdrukken → Opslaan als PDF.', 6000);
    } catch (err) { toast(err.message || 'Downloaden mislukt'); }
    b.disabled = false; b.textContent = '💾 Download (HTML)';
  };
}, { tab: 'reis', parent: id => `#/reis/${encodeURIComponent(id)}` });

// ============ Dierenboek van een reis (bij een gedeelde reis: van de hele groep) ============
async function tripSightings(trip) {
  return (await db.all('sightings')).filter(x => x.tripId === trip.id)
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || (b.created || 0) - (a.created || 0));
}
const isShared = trip => !!(trip?.cloud && !trip.cloud.removed);
let tripBookFilter = 'alle';
const whoName = (names, x) => isMine(x) ? 'Jij' : (names[x.by] || 'Reisgenoot');

route('/reis/:id/dieren', async id => {
  const trip = await db.get('trips', id);
  if (!trip) { location.hash = '#/reis'; return; }
  setTitle(trip.name);
  $('#topActions').innerHTML = `<button class="icon-btn" id="editTrip" aria-label="Reis bewerken">✏️</button>`;
  $('#editTrip').onclick = () => tripForm(trip);
  const [animals, list, names] = await Promise.all([allAnimals(), tripSightings(trip), cloud.profileNames()]);
  const by = new Map();
  for (const x of list) { if (!by.has(x.animalId)) by.set(x.animalId, []); by.get(x.animalId).push(x); }
  const spotted = animals.filter(a => by.has(a.id));
  const todo = animals.length - spotted.length;
  const photoCount = list.reduce((n, x) => n + (x.photos?.length || 0), 0);
  const people = new Map();
  for (const x of list) { const k = isMine(x) ? 'me' : x.by; people.set(k, { name: whoName(names, x), n: (people.get(k)?.n || 0) + 1 }); }
  const pct = Math.round(spotted.length / animals.length * 100);

  const tripHref = a => `#/reis/${encodeURIComponent(trip.id)}/dieren/${encodeURIComponent(a.id)}`;
  const slot = (a, i) => {
    const l = by.get(a.id);
    const n = '#' + String(i + 1).padStart(3, '0');
    if (!l) return `<a class="slot" href="${tripHref(a)}"><span class="num">${n}</span><span class="stars">${stars(a.rarity || 1)}</span><span class="emoji">${esc(a.emoji)}</span><span class="nm">${esc(a.name)}</span></a>`;
    const cover = l.find(x => x.photos?.length)?.photos[0];
    const who = isShared(trip) ? [...new Set(l.map(x => whoName(names, x)))] : [];
    return `<a class="slot got ${cover ? '' : 'noimg'}" href="${tripHref(a)}">
      ${who.length ? `<span class="by">${esc(who.length > 1 ? `${who.length} personen` : who[0])}</span>` : ''}${l.length > 1 ? `<span class="count">${l.length}×</span>` : ''}
      ${cover ? `<img data-photo="${esc(cover)}" alt="">` : `<span class="emoji">${esc(a.emoji)}</span>`}<span class="nm">${esc(a.name)}</span></a>`;
  };
  const cats = [...CATEGORIES, { id: 'eigen', name: 'Eigen soorten' }];
  const f = tripBookFilter;
  const pass = a => f === 'alle' || (f === 'got' && by.has(a.id)) || (f === 'todo' && !by.has(a.id));
  let book = '';
  for (const c of cats) {
    const items = animals.map((a, i) => [a, i]).filter(([a]) => a.cat === c.id && pass(a));
    if (!items.length) continue;
    const gotHere = animals.filter(a => a.cat === c.id && by.has(a.id)).length;
    const totHere = animals.filter(a => a.cat === c.id).length;
    book += `<div class="section-title"><h3 style="margin:0">${esc(c.name)}</h3><span class="small muted">${gotHere}/${totHere}</span></div>
      <div class="collection">${items.map(([a, i]) => slot(a, i)).join('')}</div>`;
  }

  view.innerHTML = tripTabs(trip, 'dieren') + `
    <div class="card">
      <div class="row"><div style="font-size:2rem">🦁</div><div style="flex:1"><b>${isShared(trip) ? 'Ons dierenboek' : 'Dierenboek van deze reis'}</b>
        <div class="small muted">${spotted.length} van ${animals.length} soorten verzameld · ${list.length} ${list.length === 1 ? 'waarneming' : 'waarnemingen'} · ${photoCount} ${photoCount === 1 ? 'foto' : "foto's"}</div></div>
        <b style="font-size:1.4rem;color:var(--accent)">${pct}%</b></div>
      <div class="progress" style="margin-top:10px"><div style="width:${pct}%"></div></div>
      ${list.length ? `<a class="btn secondary sm" href="#/reis/${encodeURIComponent(trip.id)}/dieren/kaart" style="margin-top:10px">🗺️ Op de kaart met het reisplan</a>` : ''}
      ${isShared(trip) ? `<div class="note" style="margin-top:10px">👥 Gedeeld: iedereen in deze reis ziet hier welke dieren de groep al heeft gespot – en welke nog gevonden moeten worden. Tik op een leeg vakje voor een voorbeeldfoto.</div>` : ''}
      ${people.size && isShared(trip) ? `<div class="who-chips">${[...people.values()].map(p => `<span>${esc(p.name)} · ${p.n}</span>`).join('')}</div>` : ''}
    </div>
    <div class="chips">${[['alle', 'Alle'], ['got', `Verzameld (${spotted.length})`], ['todo', `Nog te vinden (${todo})`]].map(([k, nm]) => `<button class="chip ${f === k ? 'active' : ''}" data-tf="${k}">${esc(nm)}</button>`).join('')}</div>
    ${book || `<div class="empty"><div class="big">${f === 'todo' ? '🏆' : '🐾'}</div>${f === 'todo' ? 'Alles gevonden – wat een groep!' : canEditTrip(trip) ? `Nog geen dieren in deze reis. Tik op ＋ als je een dier ziet${isShared(trip) ? ' – je reisgenoten zien het meteen' : ''}.` : 'Nog geen dieren gespot in deze reis.'}</div>`}
    <p class="small muted" style="text-align:center;margin:16px 70px 0">Je eigen waarnemingen staan ook in <a href="#/collectie">je persoonlijke dierenboek</a>.</p>`;
  $$('[data-tf]', view).forEach(b => b.onclick = () => { tripBookFilter = b.dataset.tf; rerender(); });
  if (canEditTrip(trip)) fab('Dier gespot', () => { location.hash = `#/reis/${encodeURIComponent(trip.id)}/spot`; });
}, { tab: 'reis', parent: '#/reis' });

route('/reis/:id/spot', async id => {
  const trip = await db.get('trips', id);
  if (!trip || !canEditTrip(trip)) { location.hash = trip ? `#/reis/${encodeURIComponent(id)}/dieren` : '#/reis'; return; }
  setTitle('Welk dier zag je?');
  const [animals, list] = await Promise.all([allAnimals(), tripSightings(trip)]);
  const seen = new Set(list.map(x => x.animalId));
  view.innerHTML = `<div class="small muted" style="margin:0 2px 8px">Voor de reis <b>${esc(trip.name)}</b>${isShared(trip) ? ' · 👥 de hele groep ziet het' : ''}</div>
    <input class="search" id="q" placeholder="Zoek een dier… (bijv. olifant)" autocomplete="off">
    <div class="list" id="res"></div>
    <a class="btn secondary block" href="#/collectie/nieuw">＋ Eigen soort toevoegen</a>`;
  const draw = q => {
    const f = q.trim().toLowerCase();
    const l = animals.filter(a => !f || a.name.toLowerCase().includes(f) || (a.sci || '').toLowerCase().includes(f));
    $('#res').innerHTML = l.map(a => `<a class="list-item" href="#" data-a="${esc(a.id)}">
      <span class="lead">${esc(a.emoji)}</span><div class="body"><div class="title">${esc(a.name)}</div><div class="sub">${esc(a.sci || '')}</div></div>
      ${seen.has(a.id) ? '<span class="tag gold">✓ al gespot</span>' : '<span class="chev">›</span>'}</a>`).join('') || '<div class="empty">Niets gevonden. Voeg een eigen soort toe.</div>';
  };
  $('#q').addEventListener('input', e => draw(e.target.value));
  $('#res').onclick = e => {
    const b = e.target.closest('[data-a]'); if (!b) return;
    e.preventDefault();
    const a = animals.find(x => x.id === b.dataset.a);
    sightingForm(a, null, { trip, onSaved: () => { location.hash = `#/reis/${encodeURIComponent(trip.id)}/dieren`; } });
  };
  draw('');
  $('#q').focus();
}, { tab: 'reis', parent: id => `#/reis/${encodeURIComponent(id)}/dieren` });

route('/reis/:id/dieren/kaart', async id => {
  const trip = await db.get('trips', id);
  if (!trip) { location.hash = '#/reis'; return; }
  setTitle(trip.name);
  await animalMap({ sightings: await tripSightings(trip), routeTrip: trip, linkTrip: trip,
    title: isShared(trip) ? '👥 Waar de groep dieren zag' : '🦁 Waar je dieren zag' });
}, { tab: 'reis', parent: id => `#/reis/${encodeURIComponent(id)}/dieren` });

route('/reis/:id/dieren/:animal', async (id, animalId) => {
  const trip = await db.get('trips', id);
  const a = (await allAnimals()).find(x => x.id === animalId);
  if (!trip || !a) { location.hash = trip ? `#/reis/${encodeURIComponent(id)}/dieren` : '#/reis'; return; }
  setTitle(a.name);
  const list = (await tripSightings(trip)).filter(x => x.animalId === a.id);
  const names = await cloud.profileNames();
  const photos = list.flatMap(x => (x.photos || []).map(p => ({ p, x })));
  view.innerHTML = `
    <div class="card"><div class="row"><span style="font-size:2.2rem">${esc(a.emoji)}</span><div style="flex:1"><h2 style="margin:0">${esc(a.name)}</h2>
      ${a.sci ? `<div class="small muted" style="font-style:italic">${esc(a.sci)}</div>` : ''}</div><a class="btn ghost sm" href="#/collectie/${encodeURIComponent(a.id)}">ℹ️ Info</a></div>
      <div class="small muted" style="margin-top:6px">${list.length ? `${list.length} ${list.length === 1 ? 'waarneming' : 'waarnemingen'} in ${esc(trip.name)}` : `<span class="tag">Nog te vinden</span> in ${esc(trip.name)}`}</div></div>
    ${photos.length ? '' : `<div class="refbox" id="ref"><div class="refnone"><span>${esc(a.emoji)}</span><div class="small muted">Voorbeeldfoto laden…</div></div></div>`}
    ${!list.length && (a.where || a.fact) ? `<div class="card tight">${a.where ? `<div class="small">🔎 <b>Waar te zien:</b> ${esc(a.where)}</div>` : ''}${a.fact ? `<div class="small muted" style="margin-top:4px">${esc(a.fact)}</div>` : ''}</div>` : ''}
    ${canEditTrip(trip) ? `<button class="btn block" id="spot" style="margin-bottom:14px">📸 ${list.length ? 'Waarneming toevoegen' : 'Gespot! Toevoegen aan het boek'}</button>` : ''}
    ${photos.length ? `<div class="section-title"><h2>Foto's</h2><span class="small muted">${photos.length}</span></div>
      <div class="gallery">${photos.map(({ p, x }) => `<div class="ph" data-p="${esc(p)}"><img data-photo="${esc(p)}" alt="">
        ${isShared(trip) ? `<div style="position:absolute;left:0;right:0;bottom:0;padding:12px 6px 4px;background:linear-gradient(transparent,rgba(0,0,0,.7));color:#fff;font-size:.68rem;font-weight:700">${esc(whoName(names, x))}</div>` : ''}</div>`).join('')}</div>` : ''}
    ${list.length ? `<div class="section-title"><h2>Waarnemingen</h2></div><div class="list">${list.map(x => `
      <div class="list-item" data-s="${esc(x.id)}"><span class="lead">${isShared(trip) ? '👤' : '👁️'}</span><div class="body">
        <div class="title">${fmtDate(x.date)}${x.place ? ` · ${esc(x.place)}` : ''}</div>
        <div class="sub">${isShared(trip) ? `${esc(whoName(names, x))} · ` : ''}${esc(x.note || (x.photos?.length ? `${x.photos.length} foto('s)` : 'Zonder foto'))}</div></div>
        ${canEditItem(trip, x) ? '<span class="chev">›</span>' : ''}</div>`).join('')}</div>`
      : '<div class="empty">Nog geen waarnemingen van dit dier in deze reis.</div>'}`;
  const back = () => rerender();
  $('#spot')?.addEventListener('click', () => sightingForm(a, null, { trip, onSaved: back }));
  $$('[data-s]').forEach(el => el.onclick = () => {
    const x = list.find(y => y.id === el.dataset.s);
    if (!canEditItem(trip, x)) return toast(`Waarneming van ${whoName(names, x)}`);
    sightingForm(a, x, { trip, onSaved: back });
  });
  $$('.gallery .ph').forEach(el => el.onclick = () => { const img = $('img', el); if (img?.src) lightbox(img.src); });
  fillRefImage($('#ref'), a);
}, { tab: 'reis', parent: id => `#/reis/${encodeURIComponent(id)}/dieren` });

function entryForm(trip, entry, prefillPlace = '') {
  const isNew = !entry;
  const t = todayISO();
  entry = entry ? { ...entry } : { id: uid(), tripId: trip.id, date: (t >= trip.start && t <= trip.end) ? t : trip.start, title: '', place: prefillPlace, text: '', photos: [], created: Date.now() };
  const geo = { lat: entry.lat, lng: entry.lng };
  const oldPhotos = [...(entry.photos || [])];
  const s = openSheet(`
    <h2>${isNew ? 'Nieuw verhaal' : 'Verhaal bewerken'}</h2>
    <label class="f">Datum</label><input class="input" type="date" id="date" value="${esc(entry.date)}">
    <label class="f">Titel</label><input class="input" id="title" value="${esc(entry.title)}" placeholder="Bijv. Zonsopkomst bij Dune 45">
    <label class="f">Plaats</label><input class="input" id="place" value="${esc(entry.place)}" placeholder="Bijv. Sossusvlei" list="placeList">
    <datalist id="placeList">${ATTRACTIONS.map(a => `<option value="${esc(a.name)}">`).join('')}</datalist>
    ${geoHtml()}
    <label class="f">Verhaal</label><textarea class="input" id="text" placeholder="Wat heb je vandaag beleefd?">${esc(entry.text)}</textarea>
    <label class="f">Foto's</label><div class="photo-pick" id="pp"></div>
    <div class="row"><div style="flex:1"><label class="f">Overnachting</label><input class="input" id="stay" value="${esc(entry.stay || '')}" placeholder="Lodge / camping"></div>
    <div style="width:110px"><label class="f">Km gereden</label><input class="input" type="number" inputmode="numeric" id="km" value="${esc(entry.km || '')}"></div></div>
    <div class="row" style="margin-top:18px">
      ${isNew ? '' : '<button class="btn danger" id="del">Verwijderen</button>'}
      <span class="spacer"></span><button class="btn secondary" data-close>Annuleren</button><button class="btn" id="save">Opslaan</button></div>`,
    { onClose: r => { if (r !== 'ok') pp.cancel(); } });
  const pp = photoPicker($('#pp', s.root), entry.photos || [], { onGps: g => setGeo(g) });
  const setGeo = bindLocationButton(s.root, geo);
  $('#save', s.root).onclick = async () => {
    Object.assign(entry, {
      date: $('#date', s.root).value || t, title: $('#title', s.root).value.trim(), place: $('#place', s.root).value.trim(),
      text: $('#text', s.root).value, stay: $('#stay', s.root).value.trim(), km: $('#km', s.root).value, photos: pp.ids, lat: geo.lat, lng: geo.lng, updated: Date.now(),
    });
    if (!isMine(entry)) entry.editedBy = ME?.id; // verhaal van een reisgenoot bewerkt: auteur blijft behouden
    await pp.commit();
    await db.put('entries', entry);
    await cloud.changed(entry.tripId, 'entry', entry.id, [...new Set([...oldPhotos, ...entry.photos])]);
    s.close('ok'); toast('Opgeslagen ✓'); render();
  };
  $('#del', s.root)?.addEventListener('click', async () => {
    s.close('cancel');
    if (!(await confirmSheet('Dit verhaal en de foto\'s verwijderen?'))) return;
    for (const p of entry.photos || []) await deletePhoto(p);
    await db.del('entries', entry.id);
    await cloud.changed(entry.tripId, 'entry', entry.id, oldPhotos);
    render();
  });
}

// ============ COLLECTIE ============
let collFilter = 'alle';
route('/collectie', async () => {
  const hasGroup = (await db.all('sightings')).some(s => !isMine(s));
  const [animals, sMap] = await Promise.all([allAnimals(), sightingsByAnimal()]);
  const got = animals.filter(a => sMap.has(a.id)).length;
  const pct = Math.round(got / animals.length * 100);
  const covers = new Map();
  for (const a of animals) if (sMap.has(a.id)) covers.set(a.id, await coverFor(a.id, sMap.get(a.id)));

  const cats = [...CATEGORIES, { id: 'eigen', name: 'Eigen soorten' }];
  const filters = [['alle', 'Alle'], ['got', `Verzameld (${got})`], ['todo', 'Nog te vinden'], ...cats.map(c => [c.id, c.name])];
  const pass = a => collFilter === 'alle' || (collFilter === 'got' && sMap.has(a.id)) || (collFilter === 'todo' && !sMap.has(a.id)) || a.cat === collFilter;

  const slot = (a, i) => {
    const list = sMap.get(a.id);
    const n = '#' + String(i + 1).padStart(3, '0');
    if (!list) return `<a class="slot" href="#/collectie/${encodeURIComponent(a.id)}"><span class="num">${n}</span><span class="stars">${stars(a.rarity)}</span><span class="emoji">${esc(a.emoji)}</span><span class="nm">${esc(a.name)}</span></a>`;
    const cover = covers.get(a.id);
    return `<a class="slot got ${cover ? '' : 'noimg'}" href="#/collectie/${encodeURIComponent(a.id)}"><span class="num">${n}</span>${list.length > 1 ? `<span class="count">${list.length}×</span>` : ''}
      ${cover ? `<img data-photo="${esc(cover)}" alt="">` : `<span class="emoji">${esc(a.emoji)}</span>`}<span class="nm">${esc(a.name)}</span></a>`;
  };

  let html = `
    <div class="card">
      <div class="row"><div style="font-size:2rem">📖</div><div style="flex:1"><b>${hasGroup ? 'Ons dierenboek' : 'Mijn dierenboek'}</b><div class="small muted">${got} van ${animals.length} soorten verzameld${hasGroup ? ' – samen met je reisgenoten' : ''}</div></div><b style="font-size:1.4rem;color:var(--accent)">${pct}%</b></div>
      <div class="progress" style="margin-top:10px"><div style="width:${pct}%"></div></div>
      <a class="btn secondary sm" href="#/collectie/kaart" style="margin-top:10px">🗺️ Bekijk waar je dieren zag</a>
      ${badges(got, sMap, animals)}
    </div>
    <div class="chips">${filters.map(([id, nm]) => `<button class="chip ${collFilter === id ? 'active' : ''}" data-f="${id}">${esc(nm)}</button>`).join('')}</div>`;
  for (const c of cats) {
    const items = animals.map((a, i) => [a, i]).filter(([a]) => a.cat === c.id && pass(a));
    if (!items.length) continue;
    const gotHere = animals.filter(a => a.cat === c.id && sMap.has(a.id)).length;
    const totHere = animals.filter(a => a.cat === c.id).length;
    html += `<div class="section-title"><h3 style="margin:0">${esc(c.name)}</h3><span class="small muted">${gotHere}/${totHere}</span></div>
      <div class="collection">${items.map(([a, i]) => slot(a, i)).join('')}</div>`;
  }
  html += `<div style="margin-top:20px"><a class="btn secondary block" href="#/collectie/nieuw">＋ Eigen soort toevoegen</a></div>`;
  view.innerHTML = html;
  $$('.chip', view).forEach(b => b.onclick = () => { collFilter = b.dataset.f; render(); });
  fab('Dier gespot', () => { location.hash = '#/spot'; });
}, { tab: 'collectie', title: 'Dierencollectie' });

function badges(got, sMap, animals) {
  const has = id => sMap.has(id);
  const list = [
    { e: '🐣', n: 'Eerste waarneming', ok: got >= 1 },
    { e: '🔟', n: '10 soorten', ok: got >= 10 },
    { e: '🏅', n: '25 soorten', ok: got >= 25 },
    { e: '🏆', n: '50 soorten', ok: got >= 50 },
    { e: '👑', n: 'Grote Vijf', ok: ['olifant', 'leeuw', 'luipaard', 'buffel'].every(has) && (has('zwarteneushoorn') || has('wittenneushoorn')) },
    { e: '🐈', n: 'Katachtigen (leeuw, luipaard, cheetah)', ok: ['leeuw', 'luipaard', 'jachtluipaard'].every(has) },
    { e: '🌊', n: 'Kustkenner (3 zeedieren)', ok: animals.filter(a => a.cat === 'zee' && has(a.id)).length >= 3 },
    { e: '💎', n: 'Zeldzaam (3 zeldzame soorten)', ok: animals.filter(a => a.rarity === 3 && has(a.id)).length >= 3 },
  ];
  return `<div class="row wrap" style="margin-top:12px;gap:6px">${list.map(b => `<span class="tag ${b.ok ? 'gold' : ''}" title="${esc(b.n)}" style="${b.ok ? '' : 'opacity:.45'}">${b.e} ${esc(b.n)}</span>`).join('')}</div>`;
}

route('/collectie/nieuw', async () => {
  view.innerHTML = `<div class="card">
    <p class="muted">Een dier gezien dat niet in de lijst staat? Voeg het toe aan je boek.</p>
    <label class="f">Naam</label><input class="input" id="name" placeholder="Bijv. Kudu-mier, Rotsklipdas…">
    <label class="f">Wetenschappelijke naam (optioneel)</label><input class="input" id="sci">
    <label class="f">Emoji</label><input class="input" id="emoji" value="🐾" maxlength="4" style="width:90px">
    <label class="f">Categorie</label><select class="input" id="cat">${CATEGORIES.map(c => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}<option value="eigen" selected>Eigen soorten</option></select>
    <button class="btn block" id="save" style="margin-top:16px">Toevoegen</button></div>`;
  $('#save').onclick = async () => {
    const name = $('#name').value.trim();
    if (!name) return toast('Vul een naam in.');
    const list = await db.getKV('customAnimals', []);
    const a = { id: 'c_' + uid(), name, sci: $('#sci').value.trim(), emoji: $('#emoji').value.trim() || '🐾', cat: $('#cat').value, rarity: 2, custom: true, where: '', fact: '' };
    list.push(a); await db.setKV('customAnimals', list);
    location.replace('#/collectie/' + a.id + '?spot');
  };
}, { tab: 'collectie', title: 'Eigen soort', parent: '#/collectie' });

route('/collectie/kaart', async () => {
  const all = await db.all('sightings');
  const group = all.some(x => !isMine(x));
  await animalMap({ sightings: all, routeTrip: await currentTrip(),
    title: group ? '👥 Waar we de dieren zagen' : '📖 Waar je dieren zag' });
}, { tab: 'collectie', title: 'Dierenkaart', parent: '#/collectie' });

route('/collectie/:id', async rawId => {
  const [id, query] = rawId.split('?');
  const animals = await allAnimals();
  const idx = animals.findIndex(a => a.id === id);
  const a = animals[idx];
  if (!a) { location.hash = '#/collectie'; return; }
  setTitle(a.name);
  const sightings = (await db.byIndex('sightings', 'animalId', id)).sort((x, y) => (x.date || '').localeCompare(y.date || ''));
  const cover = await coverFor(id, sightings);
  const names = await cloud.profileNames();
  const photos = sightings.flatMap(s => (s.photos || []).map(p => ({ p, s })));

  view.innerHTML = `
    <div class="animal-hero" ${cover ? '' : 'id="ref"'}>${cover ? `<img data-photo="${esc(cover)}" alt="">` : `<span class="emoji">${esc(a.emoji)}</span>`}</div>
    <div class="card">
      <div class="row"><span class="tag">#${String(idx + 1).padStart(3, '0')}</span>${sightings.length ? '<span class="tag gold">✓ Verzameld</span>' : '<span class="tag">Nog niet gespot</span>'}<span class="spacer"></span>
        <span class="small" style="color:var(--gold)" title="${rarityLabel(a.rarity)}">${stars(a.rarity || 1)}</span></div>
      <h1 style="margin:10px 0 2px">${esc(a.emoji)} ${esc(a.name)}</h1>
      ${a.sci ? `<div class="muted" style="font-style:italic">${esc(a.sci)}</div>` : ''}
      ${a.fact ? `<p style="margin-top:12px">${esc(a.fact)}</p>` : ''}
      ${a.where ? `<div class="note">🔎 <b>Waar te zien:</b> ${esc(a.where)}</div>` : ''}
      ${a.custom ? `<div class="row" style="margin-top:10px"><span class="spacer"></span><button class="btn danger sm" id="delCustom">Soort verwijderen</button></div>` : ''}
    </div>
    <button class="btn block" id="spot" style="margin-bottom:14px">📸 ${sightings.length ? 'Nog een waarneming toevoegen' : 'Ik heb dit dier gespot!'}</button>
    ${photos.length ? `<div class="section-title"><h2>Foto's</h2><span class="small muted">${photos.length}</span></div>
      <div class="gallery">${photos.map(({ p }) => `<div class="ph" data-p="${esc(p)}"><img data-photo="${esc(p)}" alt="">${p === cover ? '<span class="tag gold" style="position:absolute;left:4px;bottom:4px">omslag</span>' : ''}</div>`).join('')}</div>` : ''}
    ${sightings.length ? `<div class="section-title"><h2>Waarnemingen</h2></div><div class="list">${sightings.map(s => `
      <div class="list-item" data-s="${esc(s.id)}"><span class="lead">👁️</span><div class="body"><div class="title">${fmtDate(s.date)}${s.place ? ` · ${esc(s.place)}` : ''}</div>
      <div class="sub">${!isMine(s) ? `👤 ${esc(names[s.by] || 'Reisgenoot')} · ` : ''}${esc(s.note || (s.photos?.length ? `${s.photos.length} foto('s)` : 'Zonder foto'))}</div></div><span class="chev">›</span></div>`).join('')}</div>` : ''}
  `;
  $('#spot').onclick = () => sightingForm(a);
  $$('[data-s]').forEach(el => el.onclick = async () => {
    const sg = sightings.find(s => s.id === el.dataset.s);
    const tr = sg.tripId ? await db.get('trips', sg.tripId) : null;
    if (!canEditItem(tr, sg)) return toast(`Waarneming van ${names[sg.by] || 'een reisgenoot'}`);
    sightingForm(a, sg);
  });
  $$('.gallery .ph').forEach(el => el.onclick = () => {
    const pid = el.dataset.p; const img = $('img', el);
    if (!img.src) return;
    lightbox(img.src, `<button class="btn sm" data-cover>⭐ Als omslag</button>`, (lb, close) => {
      $('[data-cover]', lb).onclick = async e => { e.stopPropagation(); await db.setKV('covers', { ...(await db.getKV('covers', {})), [id]: pid }); close(); toast('Omslagfoto ingesteld'); render(); };
    });
  });
  $('#delCustom')?.addEventListener('click', async () => {
    if (!(await confirmSheet(`"${a.name}" en alle waarnemingen verwijderen?`))) return;
    for (const s of sightings.filter(isMine)) { for (const p of s.photos || []) await deletePhoto(p); await db.del('sightings', s.id); await cloud.changed(s.tripId, 'sighting', s.id, s.photos || []); }
    await db.setKV('customAnimals', (await db.getKV('customAnimals', [])).filter(x => x.id !== id));
    location.hash = '#/collectie';
  });
  if (!cover) fillRefImage($('#ref'), a, { hero: true });
  if (query === 'spot') { history.replaceState(null, '', '#/collectie/' + encodeURIComponent(id)); sightingForm(a); }
}, { tab: 'collectie', parent: '#/collectie' });

async function sightingForm(animal, s, opts = {}) {
  const isNew = !s;
  // Nieuwe waarneming: koppel aan een reis waarin je mag toevoegen (zo ziet de hele groep hem bij een gedeelde reis).
  const editable = (await trips()).filter(canEditTrip);
  let trip = opts.trip && canEditTrip(opts.trip) ? opts.trip : null;
  if (!trip) { const cur = await currentTrip(); trip = cur && canEditTrip(cur) ? cur : null; }
  s = s ? { ...s } : { id: uid(), animalId: animal.id, date: todayISO(), place: '', note: '', photos: [], created: Date.now(), tripId: trip?.id };
  const tripLabel = t => `${t.name}${t.cloud && !t.cloud.removed ? ' 👥 (gedeeld)' : ''}`;
  const geo = { lat: s.lat, lng: s.lng };
  const oldPhotos = [...(s.photos || [])];
  const wasFirst = isNew && !(await db.byIndex('sightings', 'animalId', animal.id)).length;
  const sh = openSheet(`
    <h2>${esc(animal.emoji)} ${esc(animal.name)}</h2>
    <label class="f">Foto's van dit dier</label><div class="photo-pick" id="pp"></div>
    <div class="small muted" style="margin-top:4px">Tip: kies je beste foto's uit je galerij of maak er direct een.</div>
    ${isNew && editable.length ? `<label class="f" for="tripSel">Reis</label>
      <select class="input" id="tripSel">${editable.map(t => `<option value="${esc(t.id)}" ${t.id === s.tripId ? 'selected' : ''}>${esc(tripLabel(t))}</option>`).join('')}<option value="" ${!s.tripId ? 'selected' : ''}>Geen reis (alleen in mijn boek)</option></select>
      <div class="small muted" id="tripHint" style="margin-top:4px"></div>` : ''}
    <label class="f">Datum</label><input class="input" type="date" id="date" value="${esc(s.date)}">
    <label class="f">Waar?</label><input class="input" id="place" value="${esc(s.place)}" placeholder="Bijv. Okaukuejo waterpoel" list="placeList2">
    <datalist id="placeList2">${ATTRACTIONS.map(a => `<option value="${esc(a.name)}">`).join('')}</datalist>
    ${geoHtml()}
    <label class="f">Notitie</label><textarea class="input" id="note" style="min-height:70px" placeholder="Bijv. moeder met 2 jongen bij zonsondergang">${esc(s.note)}</textarea>
    <div class="row" style="margin-top:18px">
      ${isNew ? '' : '<button class="btn danger" id="del">Verwijderen</button>'}
      <span class="spacer"></span><button class="btn secondary" data-close>Annuleren</button><button class="btn" id="save">${isNew ? 'Toevoegen aan boek' : 'Opslaan'}</button></div>`,
    { onClose: r => { if (r !== 'ok') pp.cancel(); } });
  const pp = photoPicker($('#pp', sh.root), s.photos || [], { onGps: g => setGeo(g) });
  const setGeo = bindLocationButton(sh.root, geo);
  const sel = $('#tripSel', sh.root);
  const hint = () => { const t = editable.find(x => x.id === sel.value); $('#tripHint', sh.root).textContent = t?.cloud && !t.cloud.removed ? '👥 Iedereen in deze gedeelde reis ziet dit dier en je foto\'s.' : ''; };
  if (sel) { sel.onchange = hint; hint(); }
  $('#save', sh.root).onclick = async () => {
    if (sel) s.tripId = sel.value || undefined;
    Object.assign(s, { date: $('#date', sh.root).value || todayISO(), place: $('#place', sh.root).value.trim(), note: $('#note', sh.root).value.trim(), photos: pp.ids, lat: geo.lat, lng: geo.lng });
    if (!isMine(s)) s.editedBy = ME?.id;
    await pp.commit();
    await db.put('sightings', s);
    await cloud.changed(s.tripId, 'sighting', s.id, [...new Set([...oldPhotos, ...s.photos])]);
    sh.close('ok');
    if (wasFirst) celebrate(animal); else toast('Opgeslagen ✓');
    if (opts.onSaved) opts.onSaved(s); else render();
  };
  $('#del', sh.root)?.addEventListener('click', async () => {
    sh.close('cancel');
    if (!(await confirmSheet('Deze waarneming en foto\'s verwijderen?'))) return;
    for (const p of s.photos || []) await deletePhoto(p);
    await db.del('sightings', s.id);
    await cloud.changed(s.tripId, 'sighting', s.id, oldPhotos);
    if (opts.onSaved) opts.onSaved(null); else render();
  });
}

async function celebrate(animal) {
  const [animals, sMap] = await Promise.all([allAnimals(), sightingsByAnimal()]);
  const got = animals.filter(a => sMap.has(a.id)).length;
  const s = openSheet(`<div class="celebrate"><div class="big">${esc(animal.emoji)}</div>
    <h2>Nieuw in je collectie!</h2><p><b>${esc(animal.name)}</b> is toegevoegd aan je dierenboek.<br>Je hebt nu <b>${got}</b> van ${animals.length} soorten.</p>
    <button class="btn block" data-close>Top! 🎉</button></div>`);
  setTimeout(() => s.close(), 6000);
}

// ============ ONTDEK ============
const ontdekTabs = [['bezienswaardigheden', '📍 Bezienswaardig'], ['activiteiten', '🎯 Activiteiten'], ['overnachten', '🛏️ Overnachten'], ['supermarkten', '🛒 Supermarkten'], ['kaart', '🗺️ Kaart']];
let regionFilter = 'alle';
const tabsHtml = active => `<div class="chips">${ontdekTabs.map(([id, nm]) => `<a class="chip ${active === id ? 'active' : ''}" href="#/ontdek/${id}" style="text-decoration:none">${nm}</a>`).join('')}</div>`;
const regionChips = () => `<div class="chips">${[['alle', 'Heel Namibië'], ...REGIONS.map(r => [r.id, r.name])].map(([id, nm]) => `<button class="chip ${regionFilter === id ? 'active' : ''}" data-r="${id}">${esc(nm)}</button>`).join('')}</div>`;
const bindRegionChips = () => $$('[data-r]', view).forEach(b => b.onclick = () => { regionFilter = b.dataset.r; render(); });

function attractionRow(a, visited = [], wish = []) {
  const v = visited.includes(a.id), w = wish.includes(a.id);
  return `<a class="list-item" href="#/plek/${encodeURIComponent(a.id)}"><span class="lead">${v ? '✅' : typeEmoji(a.type)}</span>
    <div class="body"><div class="title">${esc(a.name)} ${a.must ? '<span class="tag accent">must-see</span>' : ''} ${w ? '♥' : ''}</div>
    <div class="sub">${esc(a.type)} · ${esc(regionName(a.region))}</div></div><span class="chev">›</span></a>`;
}
const typeEmoji = t => ({ Natuur: '🏜️', Wildlife: '🦓', Cultuur: '🏛️', Stad: '🏙️', Dorp: '🏘️', Route: '🛣️', 'Foto-stop': '📷', Bijzonder: '☄️', Ontspanning: '♨️' }[t] || '📍');

route('/ontdek', () => { location.replace('#/ontdek/bezienswaardigheden'); }, { tab: 'ontdek' });

route('/ontdek/bezienswaardigheden', async () => {
  const [visited, wish] = await Promise.all([db.getKV('visited', []), db.getKV('wishlist', [])]);
  const list = ATTRACTIONS.filter(a => regionFilter === 'alle' || a.region === regionFilter);
  view.innerHTML = tabsHtml('bezienswaardigheden') + regionChips() + `
    <input class="search" id="q" placeholder="Zoek een plek…">
    <div class="small muted" style="margin:-4px 2px 10px">${visited.length} van ${ATTRACTIONS.length} plekken bezocht · ${wish.length} op je wensenlijst</div>
    <div class="list" id="res"></div>`;
  const draw = q => {
    const f = q.toLowerCase();
    $('#res').innerHTML = list.filter(a => !f || (a.name + a.desc).toLowerCase().includes(f)).map(a => attractionRow(a, visited, wish)).join('') || '<div class="empty">Geen resultaten</div>';
  };
  $('#q').oninput = e => draw(e.target.value);
  draw(''); bindRegionChips();
}, { tab: 'ontdek', title: 'Ontdek' });

route('/plek/:id', async id => {
  const a = ATTRACTIONS.find(x => x.id === id);
  if (!a) { location.hash = '#/ontdek'; return; }
  setTitle(a.name);
  const [visited, wish] = await Promise.all([db.getKV('visited', []), db.getKV('wishlist', [])]);
  const v = visited.includes(id), w = wish.includes(id);
  const stays = ACCOMMODATIONS.filter(x => x.region === a.region).slice(0, 4);
  const acts = nearbyActivities(a, 40);
  const shops = SUPERMARKETS.filter(x => x.region === a.region);
  view.innerHTML = `
    <div class="card">
      <div class="row wrap" style="gap:6px"><span class="tag">${typeEmoji(a.type)} ${esc(a.type)}</span><span class="tag">${esc(regionName(a.region))}</span>${a.must ? '<span class="tag accent">must-see</span>' : ''}${v ? '<span class="tag green">✓ bezocht</span>' : ''}</div>
      <h1 style="margin:12px 0 8px">${esc(a.name)}</h1>
      <p>${esc(a.desc)}</p>
      ${a.tips ? `<div class="note">💡 <b>Tip:</b> ${esc(a.tips)}</div>` : ''}
      <div class="small muted" style="margin-top:8px">Coördinaten (indicatief): ${a.lat}, ${a.lng}</div>
      <div class="row wrap" style="margin-top:14px">
        <a class="btn" href="${navigator.onLine ? mapsRoute(a.name + ', Namibia') : nativeMap(a.lat, a.lng, a.name)}" target="_blank" rel="noopener">🧭 Route</a>
        <a class="btn secondary" href="${nativeMap(a.lat, a.lng, a.name)}">📍 Kaart-app</a>
        <button class="btn secondary" id="toPlan">➕ Reisplan</button>
        <button class="btn secondary" id="visit">${v ? '✓ Bezocht' : 'Markeer als bezocht'}</button>
        <button class="btn secondary" id="wish" aria-label="Wensenlijst">${w ? '♥' : '♡'}</button>
      </div>
    </div>
    <a class="btn secondary block" href="#/reis/nieuw" id="write" style="margin-bottom:14px">✍️ Schrijf hierover in je dagboek</a>
    ${acts.length ? `<div class="section-title"><h2>Activiteiten hier</h2></div><div class="list">${acts.map(x => `<a class="list-item" href="#/activiteit/${encodeURIComponent(x.id)}"><span class="lead">${actCatOf(x.cat)?.emoji}</span><div class="body"><div class="title">${esc(x.name)}</div><div class="sub">${esc(x.duration)} · ${esc(x.price)}</div></div><span class="chev">›</span></a>`).join('')}</div>` : ''}
    ${stays.length ? `<div class="section-title"><h2>Overnachten in de regio</h2><a class="small" href="#/ontdek/overnachten" id="moreStay">Meer ›</a></div>
      <div class="list">${stays.map(accRow).join('')}</div>` : ''}
    ${shops.length ? `<div class="section-title"><h2>Boodschappen in de regio</h2></div><div class="list">${shops.map(shopRow).join('')}</div>` : ''}
  `;
  const toggle = async (key, list, flag) => { const set = new Set(list); flag ? set.delete(id) : set.add(id); await db.setKV(key, [...set]); render(); };
  $('#visit').onclick = () => { toggle('visited', visited, v); if (!v) toast('Bezocht ✓'); };
  $('#wish').onclick = () => toggle('wishlist', wish, w);
  $('#moreStay').onclick = () => { regionFilter = a.region; };
  $('#write').onclick = () => sessionStorage.setItem('prefillPlace', a.name);
  $('#toPlan').onclick = () => addPlaceToPlan({ ref: 'a:' + a.id, name: a.name, lat: a.lat, lng: a.lng });
}, { tab: 'ontdek', parent: '#/ontdek/bezienswaardigheden' });

const accRow = x => `<div class="list-item" style="cursor:default"><span class="lead">${x.type.includes('Camp') ? '⛺' : x.type === 'Hostel' ? '🎒' : '🏨'}</span>
  <div class="body"><div class="title">${esc(x.name)} <span class="tag">${esc(x.price)}</span></div>
  <div class="sub" style="white-space:normal">${esc(x.type)} · ${esc(x.place)}<br>${esc(x.note)}</div></div>
  <div class="stack" style="flex:none;text-align:right"><a class="btn ghost sm" href="${mapsSearch(x.name + ', ' + x.place + ', Namibia')}" target="_blank" rel="noopener">🗺️</a>
  <a class="btn ghost sm" href="https://www.google.com/search?q=${encodeURIComponent(x.name + ' ' + x.place + ' Namibia')}" target="_blank" rel="noopener">🔎</a></div></div>`;

const shopRow = s => `<a class="list-item" href="${mapsSearch('supermarket ' + s.place + ', Namibia')}" target="_blank" rel="noopener"><span class="lead">🛒</span>
  <div class="body"><div class="title">${esc(s.place)}</div><div class="sub" style="white-space:normal">${esc(s.chains)}${s.where ? ` · ${esc(s.where)}` : ''}${s.tip ? `<br>💡 ${esc(s.tip)}` : ''}</div></div><span class="chev">🗺️</span></a>`;

route('/ontdek/overnachten', async () => {
  const bookings = (await db.getKV('bookings', [])).sort((a, b) => (a.checkin || '').localeCompare(b.checkin || ''));
  const list = ACCOMMODATIONS.filter(a => regionFilter === 'alle' || a.region === regionFilter);
  let html = tabsHtml('overnachten') + `
    <div class="section-title" style="margin-top:4px"><h2>Mijn boekingen</h2><button class="btn ghost sm" id="addB">＋ Toevoegen</button></div>
    ${bookings.length ? `<div class="list">${bookings.map(b => `<div class="list-item" data-b="${esc(b.id)}"><span class="lead">🛏️</span><div class="body">
      <div class="title">${esc(b.name)}</div><div class="sub">${b.checkin ? fmtDate(b.checkin, { day: 'numeric', month: 'short' }) : ''}${b.checkout ? ' → ' + fmtDate(b.checkout, { day: 'numeric', month: 'short' }) : ''}${b.place ? ' · ' + esc(b.place) : ''}${b.ref ? ' · #' + esc(b.ref) : ''}</div></div><span class="chev">›</span></div>`).join('')}</div>`
      : `<div class="card tight small muted">Bewaar hier je geboekte lodges en campings met datum, boekingsnummer en telefoonnummer – ook offline beschikbaar.</div>`}
    <div class="section-title"><h2>Aanraders per regio</h2></div>
    ${regionChips()}
    <p class="small muted">€ = budget/camping · €€ = middenklasse · €€€ = luxe · €€€€ = top-luxe. NWR = staatskampen (Namibia Wildlife Resorts) – in het hoogseizoen ruim vooruit boeken.</p>`;
  for (const r of REGIONS) {
    const items = list.filter(a => a.region === r.id);
    if (items.length) html += `<h3 style="margin:16px 2px 8px">${esc(r.name)}</h3><div class="list">${items.map(accRow).join('')}</div>`;
  }
  view.innerHTML = html;
  bindRegionChips();
  $('#addB').onclick = () => bookingForm();
  $$('[data-b]').forEach(el => el.onclick = () => bookingForm(bookings.find(b => b.id === el.dataset.b)));
}, { tab: 'ontdek', title: 'Overnachten' });

function bookingForm(b) {
  const isNew = !b;
  b = b ? { ...b } : { id: uid(), name: '', place: '', checkin: todayISO(), checkout: '', ref: '', phone: '', note: '' };
  const s = openSheet(`<h2>${isNew ? 'Boeking toevoegen' : 'Boeking'}</h2>
    <label class="f">Accommodatie</label><input class="input" id="name" value="${esc(b.name)}" list="accList" placeholder="Naam lodge / camping">
    <datalist id="accList">${ACCOMMODATIONS.map(a => `<option value="${esc(a.name)}">`).join('')}</datalist>
    <label class="f">Plaats</label><input class="input" id="place" value="${esc(b.place)}">
    <div class="row"><div style="flex:1"><label class="f">Inchecken</label><input class="input" type="date" id="in" value="${esc(b.checkin)}"></div>
    <div style="flex:1"><label class="f">Uitchecken</label><input class="input" type="date" id="out" value="${esc(b.checkout)}"></div></div>
    <label class="f">Boekingsnummer</label><input class="input" id="ref" value="${esc(b.ref)}">
    <label class="f">Telefoon</label><input class="input" type="tel" id="phone" value="${esc(b.phone)}">
    <label class="f">Notities</label><textarea class="input" id="note" style="min-height:70px" placeholder="Bijv. diner inbegrepen, check-in vóór 18:00">${esc(b.note)}</textarea>
    ${!isNew && b.phone ? `<a class="btn secondary block" style="margin-top:12px" href="tel:${esc(b.phone.replace(/\s/g, ''))}">📞 Bellen</a>` : ''}
    ${!isNew ? `<a class="btn secondary block" style="margin-top:8px" href="${mapsRoute(b.name + ', ' + b.place + ', Namibia')}" target="_blank" rel="noopener">🧭 Route</a>` : ''}
    <div class="row" style="margin-top:18px">${isNew ? '' : '<button class="btn danger" id="del">Verwijderen</button>'}<span class="spacer"></span>
    <button class="btn secondary" data-close>Annuleren</button><button class="btn" id="save">Opslaan</button></div>`);
  const nameInput = $('#name', s.root);
  nameInput.addEventListener('change', () => { const m = ACCOMMODATIONS.find(a => a.name === nameInput.value); if (m && !$('#place', s.root).value) $('#place', s.root).value = m.place; });
  $('#save', s.root).onclick = async () => {
    Object.assign(b, { name: nameInput.value.trim() || 'Accommodatie', place: $('#place', s.root).value.trim(), checkin: $('#in', s.root).value, checkout: $('#out', s.root).value, ref: $('#ref', s.root).value.trim(), phone: $('#phone', s.root).value.trim(), note: $('#note', s.root).value });
    const list = (await db.getKV('bookings', [])).filter(x => x.id !== b.id);
    list.push(b); await db.setKV('bookings', list);
    s.close('ok'); render();
  };
  $('#del', s.root)?.addEventListener('click', async () => {
    await db.setKV('bookings', (await db.getKV('bookings', [])).filter(x => x.id !== b.id));
    s.close('ok'); render();
  });
}

route('/ontdek/supermarkten', async () => {
  const list = SUPERMARKETS.filter(s => regionFilter === 'alle' || s.region === regionFilter);
  view.innerHTML = tabsHtml('supermarkten') + `
    <div class="card">
      <h2>🛒 Supermarktketens</h2>
      <dl class="facts">${SUPERMARKET_CHAINS.map(c => `<dt>${esc(c.name)}</dt><dd>${esc(c.note)}</dd>`).join('')}</dl>
      <div class="note" style="margin-top:12px">💡 Winkels sluiten vaak vroeg (doordeweeks ca. 18:00–19:00, zaterdag vaak eerder, zondag beperkt). Alcohol wordt op zondag en 's avonds niet altijd verkocht. Sla grote boodschappen in bij de grotere plaatsen – onderweg is het aanbod beperkt.</div>
    </div>
    ${regionChips()}
    <div class="list">${list.map(shopRow).join('')}</div>
    <p class="small muted">Tik op een plaats om supermarkten in de buurt te openen in Google Maps.</p>`;
  bindRegionChips();
}, { tab: 'ontdek', title: 'Supermarkten' });

// ============ Plekken, afstanden & basiskaart ============
function placeByRef(ref) {
  if (typeof ref !== 'string') return null;
  if (ref.startsWith('a:')) { const a = ATTRACTIONS.find(x => x.id === ref.slice(2)); return a ? { ref, name: a.name, lat: a.lat, lng: a.lng } : null; }
  if (ref.startsWith('t:')) { const t = TOWNS.find(x => x.name === ref.slice(2)); return t ? { ref, name: t.name, lat: t.lat, lng: t.lng } : null; }
  return null;
}
// Hemelsbrede afstand × wegfactor. Geijkt op bekende routes (bijv. Windhoek–Sesriem ca. 310 km).
const ROAD_FACTOR = 1.35, AVG_KMH = 70;
function kmBetween(a, b) {
  const R = 6371, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const roadKm = (a, b) => Math.round(kmBetween(a, b) * ROAD_FACTOR / 5) * 5;
const fmtHours = km => { const h = Math.round(km / AVG_KMH * 2) / 2; return h < 0.5 ? '< ½ u' : `${String(h).replace('.', ',')} u`; };
const addDays = (iso, n) => { const d = parseISO(iso); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const regionOfPoint = p => ATTRACTIONS.reduce((best, a) => (kmBetween(p, a) < kmBetween(p, best) ? a : best), ATTRACTIONS[0]).region;
const activityPlace = act => placeByRef(act.at);
const nearbyActivities = (p, maxKm = 80) => ACTIVITIES.filter(a => { const q = activityPlace(a); return q && kmBetween(p, q) <= maxKm; });

const MAP_TOWNS = { Windhoek: 'right', Swakopmund: 'right', 'Walvis Bay': 'left', 'Lüderitz': 'left', Keetmanshoop: 'right', Mariental: 'right',
  Sesriem: 'left', Otjiwarongo: 'right', Outjo: 'left', Tsumeb: 'right', Opuwo: 'right', Rundu: 'right', 'Katima Mulilo': 'right' };

async function makeBaseMap(el, opts = {}) {
  const L = await loadLeaflet();
  el.innerHTML = '';
  const map = L.map(el, { zoomControl: true, minZoom: 4, maxZoom: 17 }).setView([-22.3, 17.2], 5);
  map.createPane('base'); map.getPane('base').style.zIndex = 150;
  L.geoJSON(BORDERS, {
    pane: 'base', interactive: false,
    style: f => f.properties.home
      ? { color: '#8a3a12', weight: 2, fillColor: '#f1c58f', fillOpacity: 1 }
      : { color: '#b9a690', weight: 1, fillColor: '#e9e1d6', fillOpacity: 1 },
  }).addTo(map);
  for (const t of TOWNS) {
    const dir = MAP_TOWNS[t.name];
    if (!dir) continue;
    L.circleMarker([t.lat, t.lng], { pane: 'base', radius: 3, color: '#2b211a', weight: 1, fillColor: '#2b211a', fillOpacity: 1, interactive: false })
      .bindTooltip(t.name, { permanent: true, direction: dir, className: 'town-label', offset: [dir === 'left' ? -4 : 4, 0] }).addTo(map);
  }
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 18, attribution: '© OpenStreetMap · grenzen: Natural Earth' }).addTo(map);
  if (opts.locate !== false) {
    const locBtn = L.control({ position: 'topright' });
    locBtn.onAdd = () => { const b = L.DomUtil.create('button', 'btn sm'); b.textContent = '📍 Ik'; b.onclick = async e => { L.DomEvent.stopPropagation(e); try { const p = await getLocation(); L.circleMarker([p.lat, p.lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#1a73e8', fillOpacity: 1 }).addTo(map); map.setView([p.lat, p.lng], 10); } catch { toast('Locatie niet gevonden'); } }; return b; };
    locBtn.addTo(map);
  }
  setTimeout(() => map.invalidateSize(), 100);
  if (opts.cleanup !== false) {
    const prev = currentCleanup;
    currentCleanup = () => { prev?.(); try { map.remove(); } catch { /* al weg */ } };
  }
  return { L, map };
}

function drawRoute(L, map, plan, { fit = true, numbered = true } = {}) {
  const pts = plan.filter(s => Number.isFinite(s.lat) && Number.isFinite(s.lng));
  if (!pts.length) return;
  L.polyline(pts.map(s => [s.lat, s.lng]), { color: '#8a3a12', weight: 3, opacity: .85, dashArray: '6 6' }).addTo(map);
  pts.forEach((s, i) => {
    const icon = L.divIcon({ className: 'pin', html: numbered ? String(i + 1) : '', iconSize: [24, 24], iconAnchor: [12, 12] });
    L.marker([s.lat, s.lng], { icon }).addTo(map).bindPopup(`<b>${i + 1}. ${esc(s.name)}</b>${s.nights ? `<br>${s.nights} ${s.nights === 1 ? 'nacht' : 'nachten'}` : ''}`);
  });
  if (fit) map.fitBounds(L.latLngBounds(pts.map(s => [s.lat, s.lng])).pad(0.2), { maxZoom: 9 });
}

// Waar staat een waarneming? Exacte plek (foto/gps/kaart), anders geschat op basis van een bekende plaatsnaam.
function placeFromName(name) {
  const n = String(name || '').trim().toLowerCase();
  if (n.length < 3) return null;
  const all = [...ATTRACTIONS, ...TOWNS];
  return all.find(p => p.name.toLowerCase() === n)
    || all.find(p => n.includes(p.name.toLowerCase()) && p.name.length >= 4)
    || all.find(p => p.name.toLowerCase().includes(n)) || null;
}
function sightingSpot(x) {
  if (Number.isFinite(x.lat) && Number.isFinite(x.lng)) return { lat: x.lat, lng: x.lng, exact: true };
  const p = placeFromName(x.place);
  return p ? { lat: p.lat, lng: p.lng, exact: false } : null;
}

async function drawSightings(L, map, list, { trip = null, small = false, names = null } = {}) {
  const animals = await allAnimals();
  names ||= await cloud.profileNames();
  const pts = [];
  for (const x of list) {
    const spot = sightingSpot(x);
    if (!spot || (small && !spot.exact)) continue;
    const a = animals.find(y => y.id === x.animalId);
    const pid = x.photos?.[0];
    const url = pid ? await photoURL(pid) : '';
    const href = trip ? `#/reis/${encodeURIComponent(trip.id)}/dieren/${encodeURIComponent(x.animalId)}` : `#/collectie/${encodeURIComponent(x.animalId)}`;
    const size = small ? 30 : 46;
    const icon = L.divIcon({
      className: `apin${spot.exact ? '' : ' approx'}${small ? ' sm' : ''}`, iconSize: [size, size], iconAnchor: [size / 2, size / 2],
      html: url ? `<img src="${esc(url)}" alt="">` : `<span>${esc(a?.emoji || '🐾')}</span>`,
    });
    const who = x.by && !isMine(x) ? (names[x.by] || 'Reisgenoot') : (isShared(trip) ? 'Jij' : '');
    L.marker([spot.lat, spot.lng], { icon, riseOnHover: true }).addTo(map).bindPopup(`<div class="apop">
      ${url ? `<img src="${esc(url)}" alt="">` : ''}<b>${esc(a?.emoji || '🐾')} ${esc(a?.name || 'Dier')}</b>
      <div>${esc(fmtDate(x.date))}${x.place ? ` · ${esc(x.place)}` : ''}</div>${who ? `<div>👤 ${esc(who)}</div>` : ''}
      ${spot.exact ? '' : '<div><i>Plek geschat op basis van de plaatsnaam</i></div>'}<a href="${href}">Bekijk ›</a></div>`, { maxWidth: 220 });
    pts.push([spot.lat, spot.lng]);
  }
  return pts;
}

async function animalMap({ sightings, routeTrip = null, linkTrip = null, title }) {
  let showRoute = true;
  try { showRoute = localStorage.getItem('amapRoute') !== 'off'; } catch { /* geen opslag */ }
  const hasRoute = !!routeTrip?.plan?.length;
  const spots = sightings.map(x => [x, sightingSpot(x)]);
  const exact = spots.filter(([, p]) => p?.exact).length, approx = spots.filter(([, p]) => p && !p.exact).length;
  const none = spots.filter(([, p]) => !p).map(([x]) => x);
  const animals = await allAnimals();
  const name = x => animals.find(a => a.id === x.animalId);
  view.innerHTML = `
    <div class="card tight">
      <div class="row"><b style="flex:1">${esc(title)}</b>${hasRoute ? `<label class="small row" style="gap:6px;cursor:pointer"><input type="checkbox" id="showRoute" ${showRoute ? 'checked' : ''}> Reisplan</label>` : ''}</div>
      <div class="small muted">${exact} op de precieze plek${approx ? ` · ${approx} geschat via de plaatsnaam` : ''}${none.length ? ` · ${none.length} zonder plek` : ''}</div>
    </div>
    <div id="amap" class="animalmap"><div class="empty">Kaart laden…</div></div>
    <div class="row wrap small muted" style="margin-top:8px;gap:12px"><span>📸 Foto = precieze plek</span><span>◌ Gestippeld = geschat</span>${hasRoute ? `<span><span style="color:#8a3a12">- -</span> Reisplan ${esc(routeTrip.name)}</span>` : ''}</div>
    ${!sightings.length ? '<div class="empty"><div class="big">🐾</div>Nog geen waarnemingen. Spot een dier en zet je locatie aan, of kies de plek op de kaart.</div>' : ''}
    ${none.length ? `<div class="section-title"><h2>Nog zonder plek</h2><span class="small muted">${none.length}</span></div>
      <p class="small muted" style="margin-top:0">Tik op een waarneming om een plek toe te voegen (huidige locatie of kiezen op de kaart).</p>
      <div class="list">${none.slice(0, 50).map(x => `<div class="list-item" data-s="${esc(x.id)}"><span class="lead">${esc(name(x)?.emoji || '🐾')}</span>
        <div class="body"><div class="title">${esc(name(x)?.name || 'Dier')}</div><div class="sub">${esc(fmtDate(x.date))}${x.place ? ` · ${esc(x.place)}` : ''}</div></div><span class="chev">›</span></div>`).join('')}</div>` : ''}`;
  $('#showRoute')?.addEventListener('change', e => { try { localStorage.setItem('amapRoute', e.target.checked ? 'on' : 'off'); } catch { /* */ } rerender(); });
  $$('[data-s]').forEach(el => el.onclick = async () => {
    const x = sightings.find(y => y.id === el.dataset.s);
    const tr = x.tripId ? await db.get('trips', x.tripId) : null;
    if (!canEditItem(tr, x)) return toast('Je mag deze waarneming niet bewerken.');
    sightingForm(name(x) || { id: x.animalId, name: 'Dier', emoji: '🐾' }, x, { trip: tr, onSaved: () => rerender() });
  });
  let L, map;
  try { ({ L, map } = await makeBaseMap($('#amap'))); } catch {
    $('#amap').innerHTML = '<div class="empty"><div class="big">🗺️</div>De kaart kon niet geladen worden.</div>';
    return;
  }
  const pts = await drawSightings(L, map, sightings, { trip: linkTrip });
  if (hasRoute && showRoute) { drawRoute(L, map, routeTrip.plan, { fit: false }); pts.push(...routeTrip.plan.filter(x => Number.isFinite(x.lat)).map(x => [x.lat, x.lng])); }
  if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.15), { maxZoom: 11 });
}

// Herteken zonder naar boven te springen (prettig bij het aanpassen van het plan).
async function rerender() { const y = window.scrollY; await render(); window.scrollTo(0, y); }

// ============ Kaart ============
route('/ontdek/kaart', async () => {
  view.innerHTML = tabsHtml('kaart') + `<div id="map"><div class="empty">Kaart laden…</div></div>
    <div class="row wrap small muted" style="margin-top:8px;gap:12px">
      <span><span style="color:#c4561f">●</span> Must-see</span><span><span style="color:#d9a520">●</span> Bezienswaardigheid</span>
      <span><span style="color:#5d7a3a">●</span> Bezocht</span><span><span style="color:#2f6f8f">●</span> Mijn verhalen & waarnemingen</span><span><span style="color:#8a3a12">- -</span> Mijn reisplan</span></div>
    <p class="small muted">${navigator.onLine
      ? 'Gebieden die je nu bekijkt worden bewaard en zijn later ook offline zichtbaar.'
      : '📴 Offline: je ziet de basiskaart plus eerder bekeken gebieden.'} Locaties zijn indicatief – gebruik "Route" of je kaart-app om te navigeren.</p>`;
  let L, map;
  try { ({ L, map } = await makeBaseMap($('#map'))); } catch {
    $('#map').innerHTML = '<div class="empty"><div class="big">🗺️</div>De kaart kon niet geladen worden.</div>';
    return;
  }
  const trip = await currentTrip();
  if (trip?.plan?.length) drawRoute(L, map, trip.plan, { fit: false, numbered: true });
  const visited = await db.getKV('visited', []);
  for (const a of ATTRACTIONS) {
    const color = visited.includes(a.id) ? '#5d7a3a' : a.must ? '#c4561f' : '#d9a520';
    L.circleMarker([a.lat, a.lng], { radius: a.must ? 9 : 7, color: '#fff', weight: 2, fillColor: color, fillOpacity: 1 })
      .addTo(map).bindPopup(`<b>${esc(a.name)}</b><br>${esc(a.type)}<br><a href="#/plek/${encodeURIComponent(a.id)}">Meer info ›</a>`);
  }
  const animals = await allAnimals();
  for (const e of await db.all('entries')) if (Number.isFinite(e.lat)) L.circleMarker([e.lat, e.lng], { radius: 6, color: '#fff', weight: 2, fillColor: '#2f6f8f', fillOpacity: 1 }).addTo(map).bindPopup(`✍️ <b>${esc(e.title || 'Verhaal')}</b><br>${fmtDate(e.date)}`);
  for (const s of await db.all('sightings')) if (Number.isFinite(s.lat)) { const an = animals.find(x => x.id === s.animalId); L.circleMarker([s.lat, s.lng], { radius: 6, color: '#fff', weight: 2, fillColor: '#2f6f8f', fillOpacity: 1 }).addTo(map).bindPopup(`${esc(an?.emoji || '🐾')} <b>${esc(an?.name || '')}</b><br>${fmtDate(s.date)}`); }
}, { tab: 'ontdek', title: 'Kaart' });

// ============ Reisplanner ============
const tripTabs = (trip, active) => {
  const base = '#/reis/' + encodeURIComponent(trip.id);
  const tab = (id, href, icon, label) => `<a href="${href}" class="${active === id ? 'active' : ''}"${active === id ? ' aria-current="page"' : ''}><span class="i" aria-hidden="true">${icon}</span>${label}</a>`;
  return `<nav class="seg trip" aria-label="Onderdelen van deze reis">
    ${tab('plan', base + '/plan', '🗺️', 'Reisplan')}
    ${tab('dagboek', base, '📔', 'Dagboek')}
    ${tab('dieren', base + '/dieren', '🦁', 'Dieren')}
    ${tab('samen', base + '/samen', '👥', 'Samen' + (trip.cloud && !trip.cloud.removed ? ' ✓' : ''))}</nav>`;
};

function planSchedule(trip, plan) {
  let night = 0;
  return plan.map((s, i) => {
    const arrive = addDays(trip.start, night);
    night += Math.max(0, s.nights || 0);
    const leave = addDays(trip.start, night);
    const next = plan[i + 1];
    const km = next ? roadKm(s, next) : 0;
    return { ...s, arrive, leave, km };
  });
}

function stopOnDate(trip, iso) {
  if (!trip?.plan?.length) return null;
  const sched = planSchedule(trip, trip.plan);
  const i = sched.findIndex(s => s.arrive <= iso && (iso < s.leave || (s.nights === 0 && s.arrive === iso)));
  return i < 0 ? null : { stop: sched[i], next: sched[i + 1], index: i };
}

route('/reis/:id/plan', async id => {
  const trip = await db.get('trips', id);
  if (!trip) { location.hash = '#/reis'; return; }
  setTitle(trip.name);
  $('#topActions').innerHTML = `<button class="icon-btn" id="editTrip" aria-label="Reis bewerken">✏️</button>`;
  $('#editTrip').onclick = () => tripForm(trip);
  const plan = Array.isArray(trip.plan) ? trip.plan : [];
  const save = async () => { trip.plan = plan; await db.put('trips', trip); await cloud.changed(trip.id, 'plan', 'plan'); await rerender(); };
  if (!canEditTrip(trip)) view.className = 'readonly';
  const sched = planSchedule(trip, plan);
  const tripNights = daysBetween(trip.start, trip.end);
  let showMap = true;
  try { showMap = localStorage.getItem('planMap') !== 'hidden'; } catch { /* geen opslag */ }
  const planNights = plan.reduce((n, s) => n + (s.nights || 0), 0);
  const totalKm = sched.reduce((n, s) => n + s.km, 0);
  const longest = sched.reduce((m, s) => Math.max(m, s.km), 0);

  const templatesHtml = `<div class="section-title"><h2>Voorbeeldroutes</h2></div>
    <p class="small muted">Begin met een bewezen route en pas hem daarna aan.</p>
    ${TEMPLATES.map(t => `<div class="card tight"><div class="row"><div style="flex:1"><b>${esc(t.name)}</b> <span class="tag">${t.nights} nachten</span>
      <div class="small muted">${esc(t.desc)}</div><div class="small" style="margin-top:4px">${t.stops.map(s => esc(placeByRef(s[0])?.name || '')).join(' → ')}</div></div></div>
      <button class="btn secondary sm" data-tpl="${esc(t.id)}" style="margin-top:8px">Gebruik deze route</button></div>`).join('')}`;

  if (!plan.length) {
    view.innerHTML = tripTabs(trip, 'plan') + `
      <div class="empty" style="padding-bottom:10px"><div class="big">🗺️</div><h2>Stippel je route uit</h2>
        <p>Voeg de plekken toe waar je heen wilt, in de volgorde waarin je reist. De app rekent de data, afstanden en rijtijden voor je uit.</p>
        <button class="btn" id="addStop">＋ Eerste stop toevoegen</button></div>` + templatesHtml;
  } else {
    view.innerHTML = tripTabs(trip, 'plan') + `
      <div class="card">
        <div class="stats" style="margin:0">
          <div class="stat"><b>${plan.length}</b><span>Stops</span></div>
          <div class="stat"><b>${planNights}<small style="font-size:.8rem;color:var(--muted)">/${tripNights}</small></b><span>Nachten</span></div>
          <div class="stat"><b>~${totalKm.toLocaleString('nl-NL')}</b><span>Km (schatting)</span></div>
        </div>
        ${planNights !== tripNights ? `<div class="note" style="margin-top:10px">ℹ️ Je plan telt ${planNights} nachten, je reis ${tripNights} nachten (${fmtDate(trip.start, { day: 'numeric', month: 'short' })} – ${fmtDate(trip.end, { day: 'numeric', month: 'short' })}). Pas het aantal nachten aan.</div>` : ''}
        ${longest > 450 ? `<div class="note" style="margin-top:10px">⚠️ Je langste rijdag is ca. ${longest} km. Plan bij voorkeur niet meer dan ca. 400–450 km per dag en rijd niet in het donker.</div>` : ''}
      </div>
      <div class="card tight mapcard">
        <div class="row"><b>🗺️ Routekaart</b><span class="spacer"></span><button class="btn ghost sm" id="toggleMap" aria-expanded="${showMap}">${showMap ? 'Verbergen' : 'Tonen'}</button></div>
        <div id="planMap" class="planmap" ${showMap ? '' : 'hidden'}></div>
        <div class="row wrap small muted" style="margin-top:6px;gap:10px"><span><span style="color:#8a3a12">- -</span> Route</span><span>🐾 Dieren uit jullie dierenboek</span><a href="#/reis/${encodeURIComponent(trip.id)}/dieren/kaart">Dierenkaart ›</a><a href="#/weer">🌤️ Weer onderweg ›</a></div>
      </div>
      <p class="small muted" style="margin:0 2px 12px">Afstanden en rijtijden zijn schattingen (hemelsbreed × ${String(ROAD_FACTOR).replace('.', ',')}, gemiddeld ${AVG_KMH} km/u).</p>
      <div class="timeline">${sched.map((s, i) => {
        const acts = nearbyActivities(s, 60);
        return `<div class="card tight entry stop" data-i="${i}">
          <div class="row" style="align-items:flex-start">
            <span class="num-badge">${i + 1}</span>
            <div style="flex:1;min-width:0"><b>${esc(s.name)}</b>
              <div class="small muted">${s.nights ? `${fmtDate(s.arrive, { weekday: 'short', day: 'numeric', month: 'short' })} – ${fmtDate(s.leave, { weekday: 'short', day: 'numeric', month: 'short' })}` : `${fmtDate(s.arrive, { weekday: 'short', day: 'numeric', month: 'short' })} · doorreis`}</div></div>
            <div class="nights"><button class="icon-btn" data-n="-1" aria-label="Nacht minder">−</button><span>${s.nights}<small> ${s.nights === 1 ? 'nacht' : 'nachten'}</small></span><button class="icon-btn" data-n="1" aria-label="Nacht meer">＋</button></div>
          </div>
          ${s.stay ? `<div class="small" style="margin-top:6px">🛏️ ${esc(s.stay)}</div>` : ''}
          ${s.note ? `<div class="small muted" style="margin-top:4px;white-space:pre-wrap">${esc(s.note)}</div>` : ''}
          ${acts.length ? `<div class="small" style="margin-top:6px">🎯 In de buurt: ${acts.slice(0, 3).map(a => `<a href="#/activiteit/${encodeURIComponent(a.id)}">${esc(a.name)}</a>`).join(', ')}${acts.length > 3 ? ` <span class="muted">+${acts.length - 3}</span>` : ''}</div>` : ''}
          <div class="row" style="margin-top:6px;gap:2px">
            <button class="btn ghost sm" data-mv="-1" ${i === 0 ? 'disabled' : ''} aria-label="Omhoog">↑</button>
            <button class="btn ghost sm" data-mv="1" ${i === plan.length - 1 ? 'disabled' : ''} aria-label="Omlaag">↓</button>
            <span class="spacer"></span>
            <button class="btn ghost sm" data-add-after="${i}">＋ Stop erna</button>
            <button class="btn ghost sm" data-edit-stop>Bewerken</button>
          </div>
        </div>
        ${s.km ? `<div class="leg">🚙 ca. ${s.km.toLocaleString('nl-NL')} km · ${fmtHours(s.km)} rijden ${s.km > 450 ? '<span class="tag accent">⚠️ lange rijdag</span>' : ''}</div>` : ''}`;
      }).join('')}</div>
      <button class="btn block" id="addStop">＋ Stop toevoegen</button>
      <div class="row wrap" style="margin-top:10px">
        ${plan.length >= 2 ? `<a class="btn secondary sm" target="_blank" rel="noopener" href="${esc(googleRouteUrl(plan))}">🧭 Open route in Google Maps</a>` : ''}
        <button class="btn ghost sm" id="clearPlan">Plan leegmaken</button>
      </div>
      ${plan.length > 10 ? '<p class="small muted">Google Maps toont maximaal 10 stops; de rest van je route zie je hier in de app.</p>' : ''}
      <details style="margin-top:14px"><summary class="small" style="cursor:pointer">Voorbeeldroute laden (vervangt je huidige plan)</summary>${templatesHtml}</details>`;
  }

  // --- interactie ---
  const stopIndex = el => Number(el.closest('[data-i]')?.dataset.i);
  view.onclick = async ev => {
    const t = ev.target.closest('button, a');
    if (!t) return;
    if (t.dataset.n) { const i = stopIndex(t); plan[i].nights = Math.min(60, Math.max(0, (plan[i].nights || 0) + Number(t.dataset.n))); return save(); }
    if (t.dataset.mv) { const i = stopIndex(t), j = i + Number(t.dataset.mv); if (j < 0 || j >= plan.length) return; [plan[i], plan[j]] = [plan[j], plan[i]]; return save(); }
    if ('editStop' in t.dataset) return stopForm(plan, stopIndex(t), save);
    if (t.dataset.addAfter !== undefined) return addStopSheet(plan, Number(t.dataset.addAfter) + 1, save, mapRef);
    if (t.id === 'addStop') return addStopSheet(plan, plan.length, save, mapRef);
    if (t.id === 'toggleMap') {
      showMap = !showMap;
      try { localStorage.setItem('planMap', showMap ? 'shown' : 'hidden'); } catch { /* geen opslag */ }
      $('#planMap').hidden = !showMap; t.textContent = showMap ? 'Verbergen' : 'Tonen'; t.setAttribute('aria-expanded', showMap);
      if (showMap) await mapRef.ensure();
      return;
    }
    if (t.id === 'clearPlan') { if (await confirmSheet('Alle stops uit je reisplan verwijderen?', 'Leegmaken')) { plan.length = 0; return save(); } return; }
    if (t.dataset.tpl) {
      const tpl = TEMPLATES.find(x => x.id === t.dataset.tpl);
      if (plan.length && !(await confirmSheet('Je huidige plan vervangen door deze voorbeeldroute?', 'Vervangen'))) return;
      plan.length = 0;
      for (const [ref, nights] of tpl.stops) { const p = placeByRef(ref); if (p) plan.push({ id: uid(), ref, name: p.name, lat: p.lat, lng: p.lng, nights, stay: '', note: '' }); }
      if (tpl.nights !== tripNights) toast(`Let op: deze route telt ${tpl.nights} nachten, je reis ${tripNights}. Pas het aan waar nodig.`, 4000);
      return save();
    }
  };

  // --- kaart (alleen opgebouwd als hij zichtbaar is) ---
  const mapRef = {};
  mapRef.ensure = async () => {
    const el = $('#planMap');
    if (!el) return null;
    if (el.hidden) { showMap = true; el.hidden = false; const b = $('#toggleMap'); if (b) { b.textContent = 'Verbergen'; b.setAttribute('aria-expanded', true); } }
    if (mapRef.map) { mapRef.map.invalidateSize(); return mapRef.map; }
    try {
      const { L, map } = await makeBaseMap(el); Object.assign(mapRef, { L, map }); drawRoute(L, map, plan);
      await drawSightings(L, map, await tripSightings(trip), { trip, small: true });
      return map;
    }
    catch { el.innerHTML = '<div class="empty">De kaart kon niet geladen worden.</div>'; return null; }
  };
  if (plan.length && showMap) await mapRef.ensure();
}, { tab: 'reis', parent: '#/reis' });

function googleRouteUrl(plan) {
  const pts = plan.slice(0, 10).map(s => `${Number(s.lat).toFixed(4)},${Number(s.lng).toFixed(4)}`);
  const origin = pts[0], destination = pts[pts.length - 1], waypoints = pts.slice(1, -1).join('|');
  return `https://www.google.com/maps/dir/?api=1&travelmode=driving&origin=${encodeURIComponent(origin)}&destination=${encodeURIComponent(destination)}${waypoints ? `&waypoints=${encodeURIComponent(waypoints)}` : ''}`;
}

function addStopSheet(plan, index, save, mapRef = {}) {
  const places = [
    ...ATTRACTIONS.map(a => ({ ref: 'a:' + a.id, name: a.name, sub: `${a.type} · ${regionName(a.region)}`, lat: a.lat, lng: a.lng })),
    ...TOWNS.map(t => ({ ref: 't:' + t.name, name: t.name, sub: 'Plaats', lat: t.lat, lng: t.lng })),
  ];
  const sh = openSheet(`<h2>Stop toevoegen</h2>
    <input class="search" id="q" placeholder="Zoek een plek of plaats… (bijv. Etosha)" autocomplete="off">
    <div class="list" id="res" style="max-height:42vh;overflow-y:auto"></div>
    <div class="row wrap">
      <button class="btn secondary sm" id="here">📍 Huidige locatie</button>
      ${mapRef.ensure && $('#planMap') ? '<button class="btn secondary sm" id="pick">🗺️ Kies op de kaart</button>' : ''}
      <span class="spacer"></span><button class="btn ghost sm" data-close>Sluiten</button>
    </div>`);
  const r = sh.root;
  const prev = plan[index - 1];
  const draw = q => {
    const f = q.trim().toLowerCase();
    let list = places.filter(p => !f || p.name.toLowerCase().includes(f) || p.sub.toLowerCase().includes(f));
    if (!f && prev) list = list.map(p => ({ ...p, d: kmBetween(prev, p) })).sort((a, b) => a.d - b.d);
    $('#res', r).innerHTML = list.slice(0, 40).map(p => `<div class="list-item" data-ref="${esc(p.ref)}"><span class="lead">${p.ref.startsWith('t:') ? '🏘️' : '📍'}</span>
      <div class="body"><div class="title">${esc(p.name)}</div><div class="sub">${esc(p.sub)}${prev ? ` · ca. ${roadKm(prev, p)} km vanaf ${esc(prev.name)}` : ''}</div></div><span class="chev">＋</span></div>`).join('')
      || '<div class="empty">Niets gevonden. Gebruik "Huidige locatie" of kies op de kaart.</div>';
  };
  const add = async stop => { plan.splice(index, 0, { id: uid(), nights: 1, stay: '', note: '', ...stop }); sh.close('ok'); toast(`${stop.name} toegevoegd`); await save(); };
  $('#q', r).oninput = e => draw(e.target.value);
  $('#res', r).onclick = e => { const it = e.target.closest('[data-ref]'); if (!it) return; const p = places.find(x => x.ref === it.dataset.ref); add({ ref: p.ref, name: p.name, lat: p.lat, lng: p.lng }); };
  $('#here', r).onclick = async () => {
    try { const g = await getLocation(); const name = await askName('Mijn locatie'); if (name !== null) add({ ref: '', name, lat: g.lat, lng: g.lng }); }
    catch { toast('Locatie niet gevonden.'); }
  };
  $('#pick', r)?.addEventListener('click', async () => {
    sh.close('cancel');
    const map = await mapRef.ensure();
    if (!map) return toast('De kaart is niet beschikbaar.');
    $('#planMap').scrollIntoView({ behavior: 'smooth', block: 'center' });
    toast('Tik op de kaart waar je de stop wilt plaatsen', 4000);
    map.getContainer().style.cursor = 'crosshair';
    map.once('click', async e => {
      map.getContainer().style.cursor = '';
      const name = await askName('Eigen stop');
      if (name !== null) { plan.splice(index, 0, { id: uid(), ref: '', name, lat: +e.latlng.lat.toFixed(5), lng: +e.latlng.lng.toFixed(5), nights: 1, stay: '', note: '' }); await save(); }
    });
  });
  draw('');
  setTimeout(() => $('#q', r).focus(), 50);
}

function askName(def) {
  return new Promise(resolve => {
    let v = null;
    const sh = openSheet(`<h2>Naam van de stop</h2><input class="input" id="nm" value="${esc(def)}" maxlength="80">
      <div class="row" style="margin-top:14px"><span class="spacer"></span><button class="btn secondary" data-close>Annuleren</button><button class="btn" id="ok">Toevoegen</button></div>`,
      { onClose: () => resolve(v) });
    const inp = $('#nm', sh.root); inp.select();
    $('#ok', sh.root).onclick = () => { v = inp.value.trim() || def; sh.close('ok'); };
  });
}

function stopForm(plan, i, save) {
  const s = { ...plan[i] };
  const sh = openSheet(`<h2>${esc(s.name)}</h2>
    <label class="f">Naam</label><input class="input" id="nm" value="${esc(s.name)}" maxlength="80">
    <label class="f">Aantal nachten</label><input class="input" id="nights" type="number" inputmode="numeric" min="0" max="60" value="${esc(s.nights)}" style="width:110px">
    <label class="f">Overnachting</label><input class="input" id="stay" value="${esc(s.stay || '')}" list="accList2" placeholder="Lodge / camping">
    <datalist id="accList2">${ACCOMMODATIONS.map(a => `<option value="${esc(a.name)}">`).join('')}</datalist>
    <label class="f">Notities</label><textarea class="input" id="note" style="min-height:80px" placeholder="Bijv. vroeg opstaan voor de zonsopkomst, tanken in Solitaire">${esc(s.note || '')}</textarea>
    <div class="row wrap" style="margin-top:10px">
      ${s.ref?.startsWith('a:') ? `<a class="btn secondary sm" href="#/plek/${encodeURIComponent(s.ref.slice(2))}">ℹ️ Over deze plek</a>` : ''}
      <a class="btn secondary sm" href="${esc(nativeMap(s.lat, s.lng, s.name))}">📍 Kaart-app</a>
    </div>
    <div class="row" style="margin-top:18px"><button class="btn danger" id="del">Verwijderen</button><span class="spacer"></span>
      <button class="btn secondary" data-close>Annuleren</button><button class="btn" id="save">Opslaan</button></div>`);
  const r = sh.root;
  $('#save', r).onclick = async () => {
    Object.assign(plan[i], { name: $('#nm', r).value.trim() || s.name, nights: Math.min(60, Math.max(0, parseInt($('#nights', r).value, 10) || 0)), stay: $('#stay', r).value.trim(), note: $('#note', r).value });
    sh.close('ok'); await save();
  };
  $('#del', r).onclick = async () => { plan.splice(i, 1); sh.close('ok'); await save(); };
}

async function addPlaceToPlan(place, note = '') {
  const trip = await currentTrip();
  if (!trip) { toast('Maak eerst een reis aan onder Gedeelde reizen.'); location.hash = '#/reis'; return; }
  trip.plan = Array.isArray(trip.plan) ? trip.plan : [];
  const near = trip.plan.find(s => kmBetween(s, place) <= 60);
  if (near && note) {
    near.note = (near.note ? near.note + '\n' : '') + note;
    toast(`Toegevoegd aan stop "${near.name}" in je reisplan`);
  } else if (near && !note) {
    toast(`${near.name} staat al in je reisplan`);
    return;
  } else {
    trip.plan.push({ id: uid(), ref: place.ref || '', name: place.name, lat: place.lat, lng: place.lng, nights: 1, stay: '', note });
    toast(`${place.name} toegevoegd aan je reisplan`);
  }
  await db.put('trips', trip);
  await cloud.changed(trip.id, 'plan', 'plan');
}

// ============ Activiteiten ============
let actCat = 'alle';
const actCatOf = id => ACT_CATS.find(c => c.id === id);

route('/ontdek/activiteiten', async () => {
  const [wish, done] = await Promise.all([db.getKV('actWish', []), db.getKV('actDone', [])]);
  const list = ACTIVITIES.filter(a => (actCat === 'alle' || (actCat === 'wish' ? wish.includes(a.id) : a.cat === actCat))
    && (regionFilter === 'alle' || regionOfPoint(activityPlace(a)) === regionFilter));
  view.innerHTML = tabsHtml('activiteiten') + `
    <div class="chips">${[['alle', 'Alles'], ['wish', `♥ Wil ik doen (${wish.length})`], ...ACT_CATS.map(c => [c.id, `${c.emoji} ${c.name}`])].map(([id, nm]) =>
      `<button class="chip ${actCat === id ? 'active' : ''}" data-ac="${esc(id)}">${esc(nm)}</button>`).join('')}</div>
    ${regionChips()}
    <input class="search" id="q" placeholder="Zoek een activiteit… (bijv. ballon, kajak)">
    <div class="small muted" style="margin:-4px 2px 10px">${done.length} van ${ACTIVITIES.length} activiteiten gedaan</div>
    <div class="list" id="res"></div>
    <p class="small muted">Prijs per persoon: € &lt; €50 · €€ €50–150 · €€€ €150–400 · €€€€ &gt; €400. Indicatief – boek bij voorkeur via je accommodatie of een erkende lokale operator.</p>`;
  const draw = q => {
    const f = q.trim().toLowerCase();
    $('#res').innerHTML = list.filter(a => !f || (a.name + a.desc).toLowerCase().includes(f)).map(a => {
      const p = activityPlace(a);
      return `<a class="list-item" href="#/activiteit/${encodeURIComponent(a.id)}"><span class="lead">${done.includes(a.id) ? '✅' : actCatOf(a.cat)?.emoji || '🎯'}</span>
        <div class="body"><div class="title">${esc(a.name)} ${wish.includes(a.id) ? '♥' : ''}</div>
        <div class="sub">${esc(p?.name || '')} · ${esc(a.duration)} · ${esc(a.price)}</div></div><span class="chev">›</span></a>`;
    }).join('') || '<div class="empty">Geen activiteiten gevonden</div>';
  };
  $('#q').oninput = e => draw(e.target.value);
  $$('[data-ac]').forEach(b => b.onclick = () => { actCat = b.dataset.ac; render(); });
  bindRegionChips();
  draw('');
}, { tab: 'ontdek', title: 'Activiteiten' });

route('/activiteit/:id', async id => {
  const a = ACTIVITIES.find(x => x.id === id);
  if (!a) { location.hash = '#/ontdek/activiteiten'; return; }
  setTitle(a.name);
  const [wish, done] = await Promise.all([db.getKV('actWish', []), db.getKV('actDone', [])]);
  const w = wish.includes(id), d = done.includes(id);
  const p = activityPlace(a);
  const cat = actCatOf(a.cat);
  const others = nearbyActivities(p, 60).filter(x => x.id !== id).slice(0, 5);
  view.innerHTML = `
    <div class="card">
      <div class="row wrap" style="gap:6px"><span class="tag">${cat?.emoji} ${esc(cat?.name)}</span><span class="tag">${esc(regionName(regionOfPoint(p)))}</span>${d ? '<span class="tag green">✓ gedaan</span>' : ''}</div>
      <h1 style="margin:12px 0 8px">${esc(a.name)}</h1>
      <p>${esc(a.desc)}</p>
      <dl class="facts" style="margin:12px 0">
        <dt>Waar</dt><dd>${a.at.startsWith('a:') ? `<a href="#/plek/${encodeURIComponent(a.at.slice(2))}">${esc(p.name)}</a>` : esc(p.name)}</dd>
        <dt>Duur</dt><dd>${esc(a.duration)}</dd>
        <dt>Prijs</dt><dd>${esc(a.price)} <span class="muted small">(indicatie p.p.)</span></dd>
        <dt>Wanneer</dt><dd>${esc(a.season)}</dd>
      </dl>
      ${a.tips ? `<div class="note">💡 <b>Tip:</b> ${esc(a.tips)}</div>` : ''}
      <div class="row wrap" style="margin-top:14px">
        <button class="btn" id="toPlan">➕ Aan mijn reisplan</button>
        <button class="btn secondary" id="wish">${w ? '♥ Op mijn lijst' : '♡ Wil ik doen'}</button>
        <button class="btn secondary" id="done">${d ? '✓ Gedaan' : 'Markeer als gedaan'}</button>
      </div>
      <div class="row wrap" style="margin-top:8px">
        <a class="btn ghost sm" href="${esc(nativeMap(p.lat, p.lng, p.name))}">📍 Kaart-app</a>
        <a class="btn ghost sm" target="_blank" rel="noopener" href="https://www.google.com/search?q=${encodeURIComponent(a.name + ' ' + p.name + ' Namibia')}">🔎 Zoek aanbieders</a>
      </div>
    </div>
    ${others.length ? `<div class="section-title"><h2>Ook in de buurt</h2></div><div class="list">${others.map(o => `<a class="list-item" href="#/activiteit/${encodeURIComponent(o.id)}"><span class="lead">${actCatOf(o.cat)?.emoji}</span><div class="body"><div class="title">${esc(o.name)}</div><div class="sub">${esc(o.duration)} · ${esc(o.price)}</div></div><span class="chev">›</span></a>`).join('')}</div>` : ''}`;
  const toggle = async (key, list, flag) => { const set = new Set(list); flag ? set.delete(id) : set.add(id); await db.setKV(key, [...set]); await rerender(); };
  $('#wish').onclick = () => toggle('actWish', wish, w);
  $('#done').onclick = () => { toggle('actDone', done, d); if (!d) toast('Gedaan ✓'); };
  $('#toPlan').onclick = () => addPlaceToPlan(p, `🎯 ${a.name}`);
}, { tab: 'ontdek', parent: '#/ontdek/activiteiten' });

// Leaflet staat lokaal in /vendor, zodat de kaart ook offline werkt.
let leafletPromise;
function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  leafletPromise ||= new Promise((resolve, reject) => {
    const css = document.createElement('link');
    css.rel = 'stylesheet'; css.href = 'vendor/leaflet/leaflet.css';
    document.head.append(css);
    const s = document.createElement('script');
    s.src = 'vendor/leaflet/leaflet.js';
    s.onload = () => resolve(window.L);
    s.onerror = () => { leafletPromise = null; s.remove(); reject(new Error('leaflet')); };
    document.head.append(s);
  });
  return leafletPromise;
}

// ============ Samen reizen (gedeelde reizen) ============
let ME = null;
async function refreshMe() { ME = await cloud.currentUser(); return ME; }
const isMine = x => !x?.by || x.by === ME?.id;
const canEditTrip = trip => !trip?.cloud || trip.cloud.removed || trip.cloud.role !== 'viewer';
// Iedereen met bewerkrechten in een gedeelde reis mag elk verhaal, elke waarneming en elke foto bewerken.
const canEditItem = (trip, x) => canEditTrip(trip);
const roleLabel = r => ({ owner: 'Eigenaar', editor: 'Mag bewerken', viewer: 'Mag alleen bekijken' }[r] || r);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;

function fmtAgo(ts) {
  if (!ts) return 'nog nooit';
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'zojuist';
  if (m < 60) return `${m} min geleden`;
  const h = Math.round(m / 60);
  return h < 24 ? `${h} uur geleden` : fmtDate(new Date(ts).toISOString().slice(0, 10));
}

async function syncNow(showToast = true) {
  if (!navigator.onLine) { if (showToast) toast('Geen internet – je wijzigingen worden later verstuurd.'); return; }
  try {
    const r = await cloud.syncAll();
    if (showToast) toast(r?.skipped ? 'Niet gesynchroniseerd (niet ingelogd?)' : 'Gesynchroniseerd ✓');
  } catch (e) { if (showToast) toast('Synchroniseren mislukt: ' + e.message, 4000); }
}

route('/account', async () => {
  if (!cloud.configured()) {
    view.innerHTML = `<div class="card"><h2>👥 Samen reizen</h2><p>Samen reizen is voor deze app nog niet geactiveerd.</p>
      <p class="small muted">Voor de beheerder van de app: maak een Supabase-project aan en vul de gegevens in <code>js/config.js</code> in (zie de README).</p></div>`;
    return;
  }
  const me = await refreshMe();
  if (!me) {
    view.innerHTML = `<div class="card"><h2>👥 Samen reizen</h2>
      <p>Log in om reizen te delen met je reisgenoten: samen het reisplan maken en verhalen, foto's en waarnemingen delen.</p>
      <p class="small muted">Je krijgt een inlogcode per e-mail – je hebt geen wachtwoord nodig.</p>
      <form id="emailForm" novalidate>
        <label class="f" for="email">E-mailadres</label>
        <input class="input" id="email" type="email" autocomplete="email" inputmode="email" autocapitalize="off" spellcheck="false" maxlength="254">
        <button class="btn block" style="margin-top:10px" type="submit" id="send">Stuur inlogcode</button>
      </form>
      <form id="codeForm" novalidate hidden style="margin-top:14px">
        <label class="f" for="code">Code uit de e-mail</label>
        <input class="input" id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="10" style="font-size:1.4rem;letter-spacing:.2em;text-align:center">
        <button class="btn block" style="margin-top:10px" type="submit" id="verify">Inloggen</button>
        <button class="btn ghost sm" type="button" id="again">Andere e-mail / opnieuw sturen</button>
      </form>
    </div>
    <div class="card small"><b>🔐 Privacy</b><ul style="margin:6px 0 0">
      <li>Je e-mailadres wordt alleen gebruikt om in te loggen.</li>
      <li>De inhoud van gedeelde reizen is <b>end-to-end versleuteld</b>: alleen jij en je reisgenoten kunnen hem lezen, de server niet.</li>
      <li>Reizen die je niet deelt, blijven alleen op dit toestel.</li></ul></div>`;
    let email = '';
    $('#emailForm').onsubmit = async e => {
      e.preventDefault();
      email = $('#email').value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return toast('Vul een geldig e-mailadres in.');
      $('#send').disabled = true;
      try { await cloud.sendCode(email); $('#codeForm').hidden = false; $('#emailForm').hidden = true; $('#code').focus(); toast('Code verstuurd – kijk in je e-mail (ook bij spam).', 4000); }
      catch (err) { toast(err.message || 'Versturen mislukt', 4000); }
      $('#send').disabled = false;
    };
    $('#again').onclick = () => { $('#codeForm').hidden = true; $('#emailForm').hidden = false; };
    $('#codeForm').onsubmit = async e => {
      e.preventDefault();
      const code = $('#code').value.replace(/\s/g, '');
      if (!/^\d{6,10}$/.test(code)) return toast('Vul de code uit de e-mail in.');
      $('#verify').disabled = true;
      try { await cloud.verifyCode(email, code); await refreshMe(); toast('Ingelogd ✓'); await afterLogin(); }
      catch (err) { toast(err.message || 'Code onjuist of verlopen', 4000); $('#verify').disabled = false; }
    };
    return;
  }
  const name = await cloud.myDisplayName();
  const shared = (await db.all('trips')).filter(t => t.cloud);
  const sharedIds = new Set(shared.filter(t => !t.cloud.removed).map(t => t.id));
  const [allEntries, allSightings, pending, lockOn] = await Promise.all([db.all('entries'), db.all('sightings'), cloud.pendingCount(), lock.isEnabled()]);
  const mineIn = list => list.filter(x => sharedIds.has(x.tripId) && isMine(x));
  const myEntries = mineIn(allEntries).length, mySightings = mineIn(allSightings);
  const myPhotos = mySightings.reduce((n, x) => n + (x.photos?.length || 0), 0) + mineIn(allEntries).reduce((n, x) => n + (x.photos?.length || 0), 0);
  view.innerHTML = `<div class="card"><div class="row"><span class="avatar">${initial(name, me.email)}</span><div style="flex:1;min-width:0"><h2 style="margin:0">${esc(name || 'Mijn account')}</h2>
        <div class="small muted" style="overflow:hidden;text-overflow:ellipsis">${esc(me.email || '')}</div></div></div>
      <dl class="facts" style="margin-top:12px"><dt>E-mail</dt><dd>${esc(me.email || '')}</dd>
        ${me.created ? `<dt>Lid sinds</dt><dd>${esc(fmtDate(String(me.created).slice(0, 10)))}</dd>` : ''}
        <dt>Laatst gesynchroniseerd</dt><dd>${esc(fmtAgo(await db.getKV('lastSync', 0)))}</dd>
        <dt>Nog te versturen</dt><dd>${pending ? `${pending} ${pending === 1 ? 'wijziging' : 'wijzigingen'}` : 'Niets – alles is bijgewerkt'}</dd></dl>
      <form id="nameForm" novalidate style="margin-top:12px">
        <label class="f" for="dn">Mijn naam (zichtbaar voor reisgenoten)</label>
        <div class="row"><input class="input" id="dn" maxlength="40" value="${esc(name)}" placeholder="Bijv. Dirk"><button class="btn" type="submit">Opslaan</button></div>
      </form>
      ${!name ? '<div class="note" style="margin-top:10px">👋 Kies eerst een naam, zodat je reisgenoten zien wie wat heeft toegevoegd.</div>' : ''}
    </div>
    <div class="section-title"><h2>Gedeelde reizen</h2></div>
    ${shared.length ? `<div class="list">${shared.map(t => `<a class="list-item" href="#/reis/${encodeURIComponent(t.id)}/samen"><span class="lead">👥</span><div class="body">
      <div class="title">${esc(t.name)}</div><div class="sub">${esc(roleLabel(t.cloud.role))}${t.cloud.removed ? ' · niet meer gedeeld' : ''}</div></div><span class="chev">›</span></a>`).join('')}</div>`
      : '<div class="card tight small muted">Nog geen gedeelde reizen. Open een reis en kies het tabblad "👥 Samen", of open een uitnodiging die je hebt gekregen.</div>'}
    <div class="section-title"><h2>Meldingen</h2><a class="small" href="#/meldingen">Bekijk alle ›</a></div>
    <div class="card tight" id="pushCard">${pushCardHtml(await cloud.pushState())}</div>
    <div class="section-title"><h2>Mijn bijdragen</h2></div>
    <div class="stats" style="margin-top:0">
      <div class="stat"><b>${myEntries}</b><span>Verhalen gedeeld</span></div>
      <div class="stat"><b>${mySightings.length}</b><span>Dieren gedeeld</span></div>
      <div class="stat"><b>${myPhotos}</b><span>Foto's gedeeld</span></div>
    </div>
    <div class="section-title"><h2>Privacy en beveiliging</h2></div>
    <div class="card tight small">
      <div>🔐 Gedeelde reizen zijn <b>end-to-end versleuteld</b>: alleen jij en je reisgenoten kunnen ze lezen.</div>
      <div style="margin-top:6px">📧 Je e-mailadres is voor niemand anders zichtbaar; reisgenoten zien alleen je naam.</div>
      <div style="margin-top:6px">${lockOn ? '🔒 App-vergrendeling staat <b>aan</b>.' : '🔓 App-vergrendeling staat uit.'} <a href="#/instellingen">Instellingen ›</a></div>
    </div>
    <div class="row wrap" style="margin-top:10px"><button class="btn secondary" id="syncBtn">🔄 Nu synchroniseren</button><button class="btn ghost" id="logout">Uitloggen</button></div>`;
  $('#nameForm').onsubmit = async e => {
    e.preventDefault();
    try { await cloud.setDisplayName($('#dn').value); toast('Naam opgeslagen ✓'); await afterLogin(); }
    catch (err) { toast(err.message || 'Opslaan mislukt', 4000); }
  };
  bindPushCard();
  $('#syncBtn').onclick = async () => { await syncNow(); await rerender(); };
  $('#logout').onclick = async () => {
    if (!(await confirmSheet('Uitloggen? Gedeelde reizen blijven op dit toestel, maar worden niet meer bijgewerkt tot je weer inlogt.', 'Uitloggen'))) return;
    await cloud.signOut(); ME = null; toast('Uitgelogd'); render();
  };
}, { tab: 'home', title: 'Mijn account', parent: '#/' });

async function afterLogin() {
  if (!(await cloud.myDisplayName())) { await rerender(); return; }
  const pending = sessionStorage.getItem('pendingJoin');
  if (pending) { sessionStorage.removeItem('pendingJoin'); await handleJoin(pending); return; }
  const back = sessionStorage.getItem('afterLogin');
  if (back) { sessionStorage.removeItem('afterLogin'); location.hash = back; return; }
  syncNow(false);
  await rerender();
}

route('/join/:code', async code => {
  // Haal de uitnodiging (met sleutel) direct uit de adresbalk en de browsergeschiedenis.
  history.replaceState(null, '', '#/reis');
  if (!isStandalone()) {
    view.innerHTML = `<div class="card"><h2>🤝 Uitnodiging voor een reis</h2>
      <p>Heb je de Namibië-app al op je beginscherm gezet? Open dan de <b>app</b> en plak daar de uitnodiging: <b>Gedeelde reizen → 🔗 Uitnodiging openen</b>. De app en de browser bewaren hun gegevens namelijk apart.</p>
      <button class="btn block" id="copyInv">📋 Uitnodiging kopiëren</button>
      <button class="btn secondary block" id="here" style="margin-top:8px">Hier in de browser doorgaan</button></div>`;
    $('#copyInv').onclick = async () => { try { await navigator.clipboard.writeText(cloud.inviteLink(code)); toast('Gekopieerd – plak hem in de app'); } catch { toast('Kopiëren lukt niet; open de link in de app.'); } };
    $('#here').onclick = () => handleJoin(code);
    return;
  }
  await handleJoin(code);
}, { tab: 'reis', title: 'Uitnodiging' });

async function handleJoin(code) {
  if (!cloud.parseInvite(code)) { toast('Dit is geen geldige uitnodiging.', 4000); location.hash = '#/reis'; return; }
  if (!cloud.configured()) { toast('Samen reizen is niet geactiveerd in deze app.'); return; }
  if (!navigator.onLine) { toast('Je hebt internet nodig om mee te doen met een reis.', 4000); return; }
  if (!(await refreshMe()) || !(await cloud.myDisplayName())) {
    sessionStorage.setItem('pendingJoin', code);
    toast(ME ? 'Kies eerst je naam' : 'Log eerst in om mee te doen met de reis', 4000);
    if (location.hash === '#/account') render(); else location.hash = '#/account';
    return;
  }
  view.innerHTML = '<div class="empty"><div class="big">🤝</div>Je wordt toegevoegd aan de reis…</div>';
  try {
    const id = await cloud.joinTrip(code);
    toast('Welkom bij de reis! 🎉');
    location.hash = '#/reis/' + encodeURIComponent(id) + '/plan';
  } catch (e) { toast(e.message || 'Meedoen mislukt', 5000); location.hash = '#/reis'; }
}

function openInviteSheet() {
  const sh = openSheet(`<h2>🔗 Uitnodiging openen</h2>
    <p class="small">Plak hier de uitnodigingslink die je van je reisgenoot hebt gekregen.</p>
    <textarea class="input" id="inv" style="min-height:90px" autocapitalize="off" spellcheck="false" placeholder="https://…/#/join/…"></textarea>
    <div class="row" style="margin-top:12px"><span class="spacer"></span><button class="btn secondary" data-close>Annuleren</button><button class="btn" id="go">Meedoen</button></div>`);
  $('#go', sh.root).onclick = () => {
    const v = $('#inv', sh.root).value;
    if (!cloud.parseInvite(v)) return toast('Dit is geen geldige uitnodiging.');
    sh.close('ok'); handleJoin(v.trim().replace(/^.*#\/join\//, ''));
  };
}

route('/reis/:id/samen', async id => {
  const trip = await db.get('trips', id);
  if (!trip) { location.hash = '#/reis'; return; }
  setTitle(trip.name);
  $('#topActions').innerHTML = `<button class="icon-btn" id="editTrip" aria-label="Reis bewerken">✏️</button>`;
  $('#editTrip').onclick = () => tripForm(trip);
  let html = tripTabs(trip, 'samen');
  if (!cloud.configured()) {
    view.innerHTML = html + `<div class="card"><h2>👥 Samen reizen</h2><p>Samen reizen is voor deze app nog niet geactiveerd.</p></div>`;
    return;
  }
  await refreshMe();
  if (!ME) {
    view.innerHTML = html + `<div class="card"><h2>👥 Samen reizen</h2>
      <p>Deel deze reis met je reisgenoten: samen het reisplan maken en verhalen, foto's en waarnemingen delen – end-to-end versleuteld.</p>
      <button class="btn block" id="login">Inloggen om te delen</button></div>`;
    $('#login').onclick = () => { sessionStorage.setItem('afterLogin', location.hash); location.hash = '#/account'; };
    return;
  }
  if (!trip.cloud) {
    view.innerHTML = html + `<div class="card"><h2>👥 Deel deze reis</h2>
      <p>Nodig je reisgenoten uit. Daarna zien jullie allemaal:</p>
      <ul><li>het <b>reisplan</b> (iedereen met bewerkrechten kan het aanpassen)</li>
      <li>alle <b>verhalen en foto's</b> van deze reis</li>
      <li>de <b>dierwaarnemingen</b> tijdens deze reis, in een gezamenlijk groepsboek</li></ul>
      <div class="note">🔐 Alles wordt in de app versleuteld met een sleutel die alleen jullie hebben. De server kan de inhoud niet lezen. Je persoonlijke dierenboek, paklijst en contacten worden niet gedeeld.</div>
      <button class="btn block" id="share" style="margin-top:12px">👥 Deel deze reis</button></div>`;
    $('#share').onclick = async () => {
      if (!(await cloud.myDisplayName())) { toast('Kies eerst je naam in je account.'); sessionStorage.setItem('afterLogin', location.hash); location.hash = '#/account'; return; }
      if (!navigator.onLine) return toast('Je hebt internet nodig om een reis te delen.');
      $('#share').disabled = true; toast('Reis wordt gedeeld en versleuteld geüpload…', 6000);
      try { await cloud.shareTrip(trip); toast('Je reis is gedeeld ✓ Nodig nu je reisgenoten uit.'); }
      catch (e) { toast('Delen mislukt: ' + e.message, 5000); }
      await rerender();
    };
    return;
  }
  const c = trip.cloud;
  const owner = c.role === 'owner';
  const pending = await cloud.pendingCount(trip.id);
  html += `
    ${c.removed ? `<div class="card" style="border-color:var(--danger)"><b>Je bent geen lid meer van deze gedeelde reis</b><p class="small">De eigenaar heeft het delen gestopt of je verwijderd. Je lokale kopie blijft bewaard.</p><button class="btn secondary" id="detach">Bewaar als eigen reis</button></div>` : ''}
    ${c.keyError ? `<div class="card" style="border-color:var(--danger)"><b>⚠️ De sleutel van deze reis klopt niet</b><p class="small">De gegevens kunnen niet worden gelezen. Vraag de eigenaar om een nieuwe uitnodiging.</p></div>` : ''}
    <div class="card">
      <div class="row"><span style="font-size:1.6rem">👥</span><div style="flex:1"><b>Gedeelde reis</b><div class="small muted">Jouw rol: ${esc(roleLabel(c.role))}</div></div></div>
      <dl class="facts" style="margin-top:10px"><dt>Laatst bijgewerkt</dt><dd>${esc(fmtAgo(await db.getKV('lastSync', 0)))}</dd>
        <dt>Nog te versturen</dt><dd>${pending ? `${pending} wijziging(en)` : 'niets'}${!navigator.onLine ? ' · 📴 offline' : ''}</dd></dl>
      <button class="btn secondary sm" id="syncBtn" style="margin-top:10px">🔄 Nu synchroniseren</button>
    </div>
    <div class="section-title"><h2>Reisgenoten</h2>${owner && !c.removed ? '<button class="btn ghost sm" id="invite">＋ Uitnodigen</button>' : ''}</div>
    <div class="list" id="members"><div class="list-item"><div class="body muted">Laden…</div></div></div>
    ${owner && !c.removed ? '<div id="invites"></div>' : ''}
    <div class="card small" style="margin-top:14px"><b>🔐 Zo is het beveiligd</b><ul style="margin:6px 0 0">
      <li>Inhoud en foto's worden in de app versleuteld (AES-256) met de sleutel van deze reis; de server ziet alleen onleesbare gegevens.</li>
      <li>Alleen leden van de reis krijgen toegang; kijkers kunnen niets wijzigen en niemand kan andermans verhalen of foto's aanpassen.</li>
      <li>Uitnodigingen zijn eenmalig en 7 dagen geldig.</li>
      <li>Let op: wat een reisgenoot al heeft gezien of gedownload, staat op zijn of haar toestel.</li></ul></div>
    <div class="row wrap" style="margin-top:12px">${c.removed ? '' : owner
      ? '<button class="btn danger" id="stop">Delen stoppen</button>'
      : '<button class="btn danger" id="leave">Reis verlaten</button>'}</div>`;
  view.innerHTML = html;

  $('#syncBtn').onclick = async () => { await syncNow(); await rerender(); };
  $('#detach')?.addEventListener('click', async () => { await cloud.leaveTrip(trip); toast('Opgeslagen als eigen reis'); render(); });
  $('#leave')?.addEventListener('click', async () => {
    if (!(await confirmSheet('Deze reis verlaten? Je lokale kopie blijft bewaard, maar je ontvangt geen updates meer.', 'Verlaten'))) return;
    try { await cloud.leaveTrip(trip); toast('Je hebt de reis verlaten'); } catch (e) { toast(e.message, 4000); }
    render();
  });
  $('#stop')?.addEventListener('click', async () => {
    if (!(await confirmSheet('Delen stoppen? De gedeelde reis en alle versleutelde foto\'s worden van de server verwijderd. Reisgenoten houden alleen wat al op hun toestel staat.', 'Delen stoppen'))) return;
    try { await cloud.stopSharing(trip); toast('Delen gestopt'); } catch (e) { toast('Mislukt: ' + e.message, 4000); }
    render();
  });
  $('#invite')?.addEventListener('click', () => inviteFlow(trip));

  // Leden en open uitnodigingen (online)
  try {
    const list = await cloud.members(trip);
    list.sort((a, b) => (a.role === 'owner' ? -1 : b.role === 'owner' ? 1 : a.name.localeCompare(b.name)));
    $('#members').innerHTML = list.map(m => `<div class="list-item" data-u="${esc(m.user_id)}"><span class="lead">${m.role === 'owner' ? '👑' : m.role === 'editor' ? '✏️' : '👀'}</span>
      <div class="body"><div class="title">${esc(m.name)}${m.user_id === ME.id ? ' <span class="tag">jij</span>' : ''}</div><div class="sub">${esc(roleLabel(m.role))}</div></div>
      ${owner && m.role !== 'owner' ? `<select class="input" data-role style="width:auto;padding:6px"><option value="editor" ${m.role === 'editor' ? 'selected' : ''}>Bewerken</option><option value="viewer" ${m.role === 'viewer' ? 'selected' : ''}>Bekijken</option></select>
        <button class="btn ghost sm" data-rm aria-label="Verwijderen">✕</button>` : ''}</div>`).join('');
    $$('[data-role]').forEach(sel => sel.onchange = async () => {
      try { await cloud.setRole(trip, sel.closest('[data-u]').dataset.u, sel.value); toast('Rol aangepast'); } catch (e) { toast(e.message, 4000); }
    });
    $$('[data-rm]').forEach(b => b.onclick = async () => {
      const u = b.closest('[data-u]').dataset.u, nm = list.find(x => x.user_id === u)?.name;
      if (!(await confirmSheet(`${nm} uit de reis verwijderen? Wat al op zijn of haar toestel staat, blijft daar.`, 'Verwijderen'))) return;
      try { await cloud.removeMember(trip, u); toast('Verwijderd'); } catch (e) { toast(e.message, 4000); }
      rerender();
    });
    if (owner && !c.removed) {
      const inv = (await cloud.invites(trip)).filter(i => i.uses < i.max_uses && new Date(i.expires_at) > new Date());
      if (inv.length) $('#invites').innerHTML = `<div class="small muted" style="margin:4px 2px 6px">Openstaande uitnodigingen</div><div class="list">${inv.map(i => `<div class="list-item" data-inv="${esc(i.id)}"><span class="lead">✉️</span>
        <div class="body"><div class="title">${esc(roleLabel(i.role))}</div><div class="sub">Geldig tot ${esc(fmtDate(String(i.expires_at).slice(0, 10)))}</div></div>
        <button class="btn ghost sm" data-delinv aria-label="Intrekken">Intrekken</button></div>`).join('')}</div>`;
      $$('[data-delinv]').forEach(b => b.onclick = async () => { try { await cloud.deleteInvite(b.closest('[data-inv]').dataset.inv); toast('Uitnodiging ingetrokken'); } catch (e) { toast(e.message); } rerender(); });
    }
  } catch {
    $('#members').innerHTML = `<div class="list-item"><div class="body muted">${navigator.onLine ? 'Reisgenoten konden niet worden geladen.' : '📴 Reisgenoten laden lukt alleen met internet.'}</div></div>`;
  }
}, { tab: 'reis', parent: '#/reis' });

async function inviteFlow(trip) {
  if (!navigator.onLine) return toast('Je hebt internet nodig om iemand uit te nodigen.');
  const role = await new Promise(resolve => {
    let v = null;
    const sh = openSheet(`<h2>Reisgenoot uitnodigen</h2><p class="small">Wat mag deze reisgenoot?</p>
      <div class="list"><label class="check"><input type="radio" name="r" value="editor" checked><span><b>Meedoen en bewerken</b><br><span class="small muted">Reisplan aanpassen, eigen verhalen, foto's en waarnemingen toevoegen</span></span></label>
      <label class="check"><input type="radio" name="r" value="viewer"><span><b>Alleen bekijken</b><br><span class="small muted">Bijv. familie thuis die mee wil kijken</span></span></label></div>
      <div class="row" style="margin-top:14px"><span class="spacer"></span><button class="btn secondary" data-close>Annuleren</button><button class="btn" id="mk">Uitnodiging maken</button></div>`,
      { onClose: () => resolve(v) });
    $('#mk', sh.root).onclick = () => { v = $('input[name=r]:checked', sh.root).value; sh.close('ok'); };
  });
  if (!role) return;
  let link;
  try { link = cloud.inviteLink(await cloud.createInvite(trip, role)); } catch (e) { return toast('Uitnodigen mislukt: ' + e.message, 4000); }
  const sh = openSheet(`<h2>✉️ Uitnodiging klaar</h2>
    <p>Stuur deze link naar je reisgenoot. Hij werkt <b>één keer</b> en is <b>7 dagen geldig</b>.</p>
    <textarea class="input" id="lnk" readonly style="min-height:90px;font-size:.85rem">${esc(link)}</textarea>
    <div class="row wrap" style="margin-top:10px">${navigator.share ? '<button class="btn" id="shareL">📤 Delen</button>' : ''}<button class="btn secondary" id="copyL">📋 Kopiëren</button></div>
    <div class="note" style="margin-top:12px">🔐 De link bevat de geheime sleutel van jullie reis. Stuur hem alleen <b>rechtstreeks</b> naar je reisgenoot (bijv. in een privéchat), niet in een groep of op social media.</div>
    <p class="small muted" style="margin-top:10px">💡 Laat je reisgenoot eerst de app op het beginscherm zetten. Opent de link in de browser in plaats van de app? Kies dan in de app <b>Gedeelde reizen → 🔗 Uitnodiging openen</b> en plak de link.</p>
    <div class="row" style="margin-top:10px"><span class="spacer"></span><button class="btn secondary" data-close>Klaar</button></div>`, { onClose: () => rerender() });
  $('#shareL', sh.root)?.addEventListener('click', async () => { try { await navigator.share({ title: 'Uitnodiging Namibië-reis', text: `Doe mee met onze reis "${trip.name}" in de Namibië-app:`, url: link }); } catch { /* geannuleerd */ } });
  $('#copyL', sh.root).onclick = async () => { try { await navigator.clipboard.writeText(link); toast('Link gekopieerd ✓'); } catch { $('#lnk', sh.root).select(); toast('Selecteer en kopieer de link'); } };
}

function startCloud() {
  if (!cloud.configured()) return;
  const kick = () => { if (document.visibilityState === 'visible' && navigator.onLine) cloud.syncAll().catch(() => {}); };
  window.addEventListener('online', kick);
  document.addEventListener('visibilitychange', kick);
  setInterval(kick, 90000);
  cloud.events.addEventListener('changed', () => {
    if ($('.sheet-backdrop') || document.body.classList.contains('locked')) return;
    if (document.activeElement?.matches?.('#view input, #view textarea, #view select')) return; // niet storen tijdens typen
    rerender();
  });
  cloud.events.addEventListener('feed', e => localNotify(e.detail));
  // Bericht van de service worker: er kwam een pushmelding binnen of erop is getikt.
  navigator.serviceWorker?.addEventListener('message', e => {
    if (e.data?.type === 'push') cloud.scheduleSync(300);
    if (e.data?.type === 'open' && /^#\/[A-Za-z0-9/_-]*$/.test(e.data.url || '')) location.hash = e.data.url;
  });
  refreshMe().then(kick);
}

// ============ Weer ============
const wxT = v => (v === null || v === undefined ? '–' : `${Math.round(v)}°`);
function wxHomeHtml(cache, trip, todayStop) {
  const at = todayStop?.stop ? `stop:${todayStop.stop.id}` : 'windhoek';
  const w = cache?.data?.[at] || cache?.data?.windhoek;
  const where = cache?.data?.[at] && todayStop?.stop ? todayStop.stop.name : 'Windhoek';
  if (!w?.current || w.current.temp === null) return `<span style="font-size:1.6rem">🌤️</span><div style="flex:1"><b>Weer in Namibië</b><div class="small muted">Bekijk het actuele weer en de verwachting</div></div><span class="chev">›</span>`;
  const [ico, txt] = wxDescribe(w.current.code);
  const d = w.daily?.[0];
  return `<span style="font-size:1.9rem">${ico}</span><div style="flex:1;min-width:0"><div class="small muted">Weer nu in ${esc(where)}</div>
    <b>${wxT(w.current.temp)} · ${esc(txt)}</b>${d ? `<div class="small muted">Vandaag ${wxT(d.min)} – ${wxT(d.max)}${d.rain ? ` · 💧 ${d.rain}%` : ''} · bijgewerkt ${esc(fmtAgo(cache.at))}</div>` : ''}</div><span class="chev">›</span>`;
}
async function weatherPoints() {
  const pts = WEATHER_PLACES.map(p => ({ key: p.id, lat: p.lat, lng: p.lng }));
  const trip = await currentTrip();
  const stops = [];
  if (trip?.plan?.length) {
    const t = todayISO(), until = addDays(t, 13);
    for (const st of planSchedule(trip, trip.plan)) {
      if (st.leave < t || st.arrive > until || !Number.isFinite(st.lat)) continue;
      stops.push(st);
      pts.push({ key: `stop:${st.id}`, lat: st.lat, lng: st.lng });
    }
  }
  return { pts: pts.slice(0, 25), stops, trip };
}
async function refreshHomeWeather() {
  try {
    const { pts, trip } = await weatherPoints();
    const w = await fetchWeather(pts);
    const el = $('#wxHome');
    const t = todayISO();
    if (el && w) el.innerHTML = wxHomeHtml(w, trip, trip && t >= trip.start && t <= trip.end ? stopOnDate(trip, t) : null);
  } catch { /* geen weer: kaart blijft staan */ }
}
const wxDay = d => { const [ico, txt] = wxDescribe(d.code); return `<div class="wxday" title="${esc(txt)}"><div class="small muted">${esc(fmtDate(d.date, { weekday: 'short', day: 'numeric' }))}</div><div style="font-size:1.4rem">${ico}</div><b>${wxT(d.max)}</b><div class="small muted">${wxT(d.min)}</div>${d.rain ? `<div class="small" style="color:var(--sky)">💧${d.rain}%</div>` : ''}</div>`; };

route('/weer', async () => {
  const { pts, stops, trip } = await weatherPoints();
  let w = await db.getKV('weather', null), err = '';
  view.innerHTML = '<div class="empty"><div class="big">🌤️</div>Weer ophalen…</div>';
  try { w = await fetchWeather(pts, { force: sessionStorage.getItem('wxForce') === '1' }); } catch (e) { err = e.message; }
  sessionStorage.removeItem('wxForce');
  if (!w) {
    view.innerHTML = `<div class="empty"><div class="big">🌥️</div>${navigator.onLine ? 'Het weer kon niet worden opgehaald. Probeer het later opnieuw.' : '📴 Je bent offline en er is nog geen weer bewaard. Open dit scherm een keer met internet.'}<br><button class="btn secondary" id="wxRetry" style="margin-top:12px">Opnieuw proberen</button></div>`;
    $('#wxRetry').onclick = () => { sessionStorage.setItem('wxForce', '1'); render(); };
    return;
  }
  const t = todayISO();
  const stopHtml = stops.map(st => {
    const days = (w.data[`stop:${st.id}`]?.daily || []).filter(d => d.date >= st.arrive && d.date <= (st.nights ? addDays(st.leave, -1) : st.arrive) && d.date >= t).slice(0, 4);
    if (!days.length) return '';
    return `<div class="card tight"><div class="row"><b style="flex:1">📍 ${esc(st.name)}</b><span class="small muted">${esc(fmtDate(st.arrive, { day: 'numeric', month: 'short' }))}${st.nights > 1 ? ` – ${esc(fmtDate(addDays(st.leave, -1), { day: 'numeric', month: 'short' }))}` : ''}</span></div>
      <div class="wxrow">${days.map(wxDay).join('')}</div></div>`;
  }).join('');
  const placeHtml = WEATHER_PLACES.map(pl => {
    const x = w.data[pl.id];
    if (!x?.current) return '';
    const [ico, txt] = wxDescribe(x.current.code);
    const d0 = x.daily?.[0];
    return `<details class="card tight wxplace"><summary class="row" style="cursor:pointer;list-style:none">
        <span style="font-size:1.7rem;width:36px;text-align:center">${ico}</span>
        <div style="flex:1;min-width:0"><b>${esc(pl.name)}</b><div class="small muted">${esc(txt)}${d0 ? ` · ${wxT(d0.min)} – ${wxT(d0.max)}` : ''}</div></div>
        <b style="font-size:1.3rem">${wxT(x.current.temp)}</b></summary>
      <div class="small muted" style="margin-top:8px">Gevoel ${wxT(x.current.feels)} · 💨 ${x.current.wind === null ? '–' : Math.round(x.current.wind)} km/u · 💧 luchtvochtigheid ${x.current.hum ?? '–'}%${d0?.uv !== null && d0?.uv !== undefined ? ` · ☀️ UV ${Math.round(d0.uv)}` : ''}</div>
      <div class="wxrow">${(x.daily || []).slice(0, 7).map(wxDay).join('')}</div></details>`;
  }).join('');
  view.innerHTML = `
    <div class="card tight"><div class="row"><div style="flex:1"><b>🌤️ Actueel weer in Namibië</b>
      <div class="small muted">Bijgewerkt ${esc(fmtAgo(w.at))}${w.offline ? ' · 📴 bewaarde gegevens' : ''}</div></div>
      <button class="btn secondary sm" id="wxRefresh" ${navigator.onLine ? '' : 'disabled'}>🔄 Vernieuwen</button></div>
      ${err && w.offline ? `<div class="small muted" style="margin-top:6px">Nieuw weer ophalen lukte niet; je ziet de laatst bewaarde gegevens.</div>` : ''}</div>
    ${stopHtml ? `<div class="section-title"><h2>Onderweg volgens je reisplan</h2>${trip ? `<a class="small" href="#/reis/${encodeURIComponent(trip.id)}/plan">Reisplan ›</a>` : ''}</div>${stopHtml}` : ''}
    <div class="section-title"><h2>Nu in Namibië</h2><span class="small muted">Tik voor 7 dagen</span></div>
    ${placeHtml}
    <div class="card tight small" style="margin-top:12px"><b>💡 Goed om te weten</b><ul style="margin:6px 0 0;padding-left:18px">
      <li>In de woestijn kan het overdag heet zijn en 's nachts flink afkoelen – neem een warme laag mee.</li>
      <li>Aan de kust (Swakopmund, Lüderitz) is het vaak koel en mistig door de koude Benguelastroom.</li>
      <li>Regen valt vooral van november tot april, meestal als korte, hevige onweersbuien in het noorden en oosten.</li></ul></div>
    <p class="small muted" style="text-align:center;margin-top:12px">Weergegevens: <a href="https://open-meteo.com/" target="_blank" rel="noopener">Open-Meteo.com</a> (CC BY 4.0). Alleen vaste plaatsen en de stops uit je reisplan worden opgevraagd – nooit je eigen locatie.</p>`;
  $('#wxRefresh').onclick = () => { sessionStorage.setItem('wxForce', '1'); render(); };
}, { tab: 'info', title: 'Weer', parent: '#/info' });

// ============ Meldingen ============
const bellHtml = n => `<a class="icon-btn bell" href="#/meldingen" aria-label="Meldingen${n ? ` (${n} nieuw)` : ''}">🔔${n ? `<span class="badge">${n > 9 ? '9+' : n}</span>` : ''}</a>`;

function feedText(ev, animals) {
  const q = v => `“${v}”`;
  if (ev.kind === 'plan') {
    const names = (ev.names || []).map(q).join(', ');
    return ev.action === 'add' ? `voegde ${names} toe aan het reisplan` : ev.action === 'remove' ? `haalde ${names} uit het reisplan` : 'paste het reisplan aan';
  }
  if (ev.kind === 'entry') return ev.action === 'add' ? `schreef een nieuw verhaal${ev.title ? `: ${q(ev.title)}` : ''}` : `bewerkte het verhaal${ev.title ? ` ${q(ev.title)}` : ''}`;
  if (ev.kind === 'sighting') {
    const a = animals.find(x => x.id === ev.animalId);
    const nm = a ? `${a.emoji} ${a.name}` : 'een dier';
    return ev.action === 'add' ? `spotte ${nm}${ev.photos ? ` (${ev.photos} ${ev.photos === 1 ? 'foto' : "foto's"})` : ''}` : `bewerkte de waarneming van ${nm}`;
  }
  if (ev.kind === 'comment') return `reageerde op ${ev.title ? q(ev.title) : 'een verhaal'}${ev.text ? `: ${q(ev.text)}` : ''}`;
  if (ev.kind === 'like') return `vindt ${ev.title ? q(ev.title) : 'een verhaal'} mooi 🐾`;
  return 'werkte de reis bij';
}
function feedHref(ev) {
  const base = `#/reis/${encodeURIComponent(ev.tripId)}`;
  return ev.kind === 'plan' ? `${base}/plan` : ev.kind === 'sighting' && ev.animalId ? `${base}/dieren/${encodeURIComponent(ev.animalId)}` : base;
}

function pushCardHtml(state) {
  const txt = {
    on: ['🔔 Meldingen staan <b>aan</b> op dit toestel.', 'Je krijgt een melding als een reisgenoot iets toevoegt aan het reisplan, het dagboek of het dierenboek – alleen van reizen waar je zelf aan meedoet.', '<button class="btn secondary sm" id="pushOff">Uitzetten</button>'],
    off: ['🔕 Meldingen staan uit op dit toestel.', 'Zet ze aan om een seintje te krijgen als een reisgenoot iets toevoegt – ook als de app dicht is. Alleen van reizen waar je zelf aan meedoet.', '<button class="btn sm" id="pushOn">🔔 Meldingen aanzetten</button>'],
    denied: ['🔕 Meldingen zijn geblokkeerd.', 'Sta meldingen voor deze app toe in de instellingen van je toestel en kom daarna hier terug.', ''],
    'ios-install': ['📲 Eerst op je beginscherm zetten', 'Op iPhone werken meldingen alleen in de app op je beginscherm: tik in Safari op Deel → "Zet op beginscherm", open de app daar en zet meldingen aan. (iOS 16.4 of nieuwer)', ''],
    unsupported: ['🔕 Pushmeldingen worden in deze browser niet ondersteund.', 'Nieuwe dingen van je reisgenoten zie je wel in de app onder 🔔.', ''],
  }[state] || ['', '', ''];
  return `<div>${txt[0]}</div><div class="small muted" style="margin-top:4px">${txt[1]}</div>${txt[2] ? `<div style="margin-top:8px">${txt[2]}</div>` : ''}`;
}
function bindPushCard() {
  const card = $('#pushCard');
  if (!card) return;
  const refresh = async () => { card.innerHTML = pushCardHtml(await cloud.pushState()); bindPushCard(); };
  $('#pushOn', card)?.addEventListener('click', async e => {
    e.target.disabled = true; e.target.textContent = 'Bezig…';
    try { await cloud.enablePush(); toast('Meldingen staan aan ✓'); } catch (err) { toast(err.message || 'Aanzetten mislukt', 5000); }
    refresh();
  });
  $('#pushOff', card)?.addEventListener('click', async e => {
    e.target.disabled = true;
    try { await cloud.disablePush(); toast('Meldingen staan uit'); } catch { toast('Uitgezet op dit toestel'); }
    refresh();
  });
}

// Melding van het toestel zelf als de app op de achtergrond openstaat en pushmeldingen uit staan.
async function localNotify(items) {
  try {
    if (!items?.length || !document.hidden || !('Notification' in window) || Notification.permission !== 'granted') return;
    if ((await cloud.pushState()) === 'on') return; // de server stuurt al een melding
    const [names, animals] = await Promise.all([cloud.profileNames(), allAnimals()]);
    const ev = items[0];
    const reg = await navigator.serviceWorker?.getRegistration();
    const body = `${names[ev.who] || 'Een reisgenoot'} ${feedText(ev, animals)}${items.length > 1 ? ` (+${items.length - 1})` : ''}`;
    reg?.showNotification('Gedeelde reis bijgewerkt', { body, tag: 'feed', icon: 'icons/icon-192.png', data: { url: '#/meldingen' } });
  } catch { /* niet belangrijk */ }
}

route('/meldingen', async () => {
  if (!cloud.configured() || !(await refreshMe())) {
    view.innerHTML = `<div class="empty"><div class="big">🔔</div>Meldingen gaan over gedeelde reizen. <a href="#/account">Log in</a> om samen te reizen.</div>`;
    return;
  }
  const [items, read, names, animals, allTrips, state] = await Promise.all([cloud.feed(), db.getKV('feedRead', 0), cloud.profileNames(), allAnimals(), db.all('trips'), cloud.pushState()]);
  const tripsById = new Map(allTrips.filter(x => x.cloud && !x.cloud.removed).map(x => [x.id, x]));
  const list = items.filter(x => tripsById.has(x.tripId));
  await cloud.markFeedRead();
  const day = ts => new Date(ts).toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long' });
  let last = '';
  view.innerHTML = `
    <div class="card tight" id="pushCard">${pushCardHtml(state)}</div>
    ${list.length ? list.map(ev => {
      const d = day(ev.at), head = d !== last ? `<div class="section-title"><h3 style="margin:0">${esc(d)}</h3></div>` : '';
      last = d;
      const tr = tripsById.get(ev.tripId);
      return `${head}<a class="list-item${ev.at > read ? ' unread' : ''}" href="${feedHref(ev)}"><span class="avatar sm">${initial(names[ev.who] || '?')}</span>
        <div class="body"><div class="title" style="white-space:normal"><b>${esc(names[ev.who] || 'Een reisgenoot')}</b> ${esc(feedText(ev, animals))}</div>
        <div class="sub">${esc(tr.name)} · ${esc(new Date(ev.at).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' }))}</div></div><span class="chev">›</span></a>`;
    }).join('') : `<div class="empty"><div class="big">🔔</div>Nog geen meldingen. Hier zie je wat je reisgenoten toevoegen aan jullie gedeelde reizen.</div>`}`;
  bindPushCard();
}, { tab: 'home', title: 'Meldingen', parent: '#/' });

// ============ INFO ============
route('/info', async () => {
  const rate = await db.getKV('rate', 20);
  view.innerHTML = `
    <div class="card"><h2>🇳🇦 Namibië in het kort</h2><dl class="facts">${FACTS.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>
    ${converterHtml(rate)}
    <div class="list">
      <a class="list-item" href="#/weer"><span class="lead">🌤️</span><div class="body"><div class="title">Weer in Namibië</div><div class="sub">Actueel weer en verwachting, ook voor je reisplan</div></div><span class="chev">›</span></a>
      <a class="list-item" href="#/paklijst"><span class="lead">🎒</span><div class="body"><div class="title">Paklijst</div><div class="sub">Afvinken wat je hebt ingepakt</div></div><span class="chev">›</span></a>
      <a class="list-item" href="#/account"><span class="lead">👥</span><div class="body"><div class="title">Samen reizen</div><div class="sub">Account en reizen delen met je reisgenoten</div></div><span class="chev">›</span></a>
      <a class="list-item" href="#/nood"><span class="lead">🆘</span><div class="body"><div class="title">Noodnummers & contacten</div><div class="sub">Politie, ambassade, je eigen contacten</div></div><span class="chev">›</span></a>
      <a class="list-item" href="#/taal"><span class="lead">💬</span><div class="body"><div class="title">Handige zinnetjes</div><div class="sub">Afrikaans, Oshiwambo, Otjiherero</div></div><span class="chev">›</span></a>
    </div>
    <div class="section-title"><h2>Praktische informatie</h2></div>
    <div class="list">${SECTIONS.map(s => `<a class="list-item" href="#/info/${s.id}"><span class="lead">${s.icon}</span><div class="body"><div class="title">${esc(s.title)}</div></div><span class="chev">›</span></a>`).join('')}</div>
    <div class="list"><a class="list-item" href="#/instellingen"><span class="lead">⚙️</span><div class="body"><div class="title">Instellingen & back-up</div><div class="sub">Exporteer je dagboek en collectie</div></div><span class="chev">›</span></a></div>
    <p class="small muted">Informatie kan veranderen. Controleer reisadvies en inreisregels vlak voor vertrek op nederlandwereldwijd.nl.</p>`;
  bindConverter();
}, { tab: 'info', title: 'Reisinformatie' });

const converterHtml = rate => `<div class="card"><h2>💱 Valuta-omrekenen</h2>
  <div class="converter"><div><label class="f">Euro (€)</label><input class="input" id="eur" type="number" inputmode="decimal" value="10"></div>
  <div class="swap">⇄</div><div><label class="f">N$ / Rand</label><input class="input" id="nad" type="number" inputmode="decimal"></div></div>
  <div class="row small muted" style="margin-top:8px">Koers: €1 = N$ <input id="rate" type="number" step="0.01" inputmode="decimal" value="${esc(rate)}" class="input" style="width:90px;padding:5px 8px;margin-left:4px"><span class="spacer"></span></div>
  <div class="small muted">Pas de koers aan naar de actuele wisselkoers (zie je bank-app). N$ en rand zijn 1:1.</div></div>`;
function bindConverter() {
  const eur = $('#eur'), nad = $('#nad'), rate = $('#rate');
  const r = () => parseFloat(rate.value) || 20;
  const fromEur = () => { nad.value = eur.value === '' ? '' : (parseFloat(eur.value) * r()).toFixed(2); };
  eur.oninput = fromEur;
  nad.oninput = () => { eur.value = nad.value === '' ? '' : (parseFloat(nad.value) / r()).toFixed(2); };
  rate.oninput = () => { fromEur(); db.setKV('rate', r()); };
  fromEur();
}

route('/info/:id', async id => {
  const s = SECTIONS.find(x => x.id === id);
  if (!s) { location.hash = '#/info'; return; }
  setTitle(s.title);
  view.innerHTML = `<div class="card prose"><h1>${s.icon} ${esc(s.title)}</h1>${s.body}</div>`;
  if (id === 'geld') { view.insertAdjacentHTML('afterbegin', converterHtml(await db.getKV('rate', 20))); bindConverter(); }
}, { tab: 'info', parent: '#/info' });

route('/paklijst', async () => {
  const done = await db.getKV('packing', {});
  const custom = await db.getKV('packingCustom', []);
  const groups = [...PACKING, ...(custom.length ? [{ group: 'Eigen items', items: custom, custom: true }] : [])];
  const total = groups.reduce((n, g) => n + g.items.length, 0);
  view.innerHTML = `
    <div class="card"><div class="row"><b style="flex:1" id="pkCount"></b><span style="color:var(--accent);font-weight:800" id="pkPct"></span></div>
      <div class="progress" style="margin-top:8px"><div id="pkBar"></div></div></div>
    ${groups.map(g => `<h3 style="margin:16px 2px 8px">${esc(g.group)}</h3><div class="list">${g.items.map(i => `
      <label class="check ${done[i] ? 'done' : ''}"><input type="checkbox" data-i="${esc(i)}" ${done[i] ? 'checked' : ''}><span style="flex:1">${esc(i)}</span>
      ${g.custom ? `<button class="btn ghost sm" data-rmc="${esc(i)}">✕</button>` : ''}</label>`).join('')}</div>`).join('')}
    <div class="row" style="margin-top:12px"><input class="input" id="newItem" placeholder="Eigen item toevoegen…"><button class="btn" id="add">＋</button></div>
    <button class="btn ghost block" id="reset" style="margin-top:10px">Alles uitvinken</button>`;
  const upd = () => {
    const n = groups.reduce((c, g) => c + g.items.filter(i => done[i]).length, 0);
    $('#pkCount').textContent = `${n} van ${total} ingepakt`;
    $('#pkPct').textContent = Math.round(n / total * 100) + '%';
    $('#pkBar').style.width = (n / total * 100) + '%';
  };
  upd();
  $$('[data-i]').forEach(cb => cb.onchange = async () => { done[cb.dataset.i] = cb.checked; cb.closest('.check').classList.toggle('done', cb.checked); upd(); await db.setKV('packing', done); });
  $$('[data-rmc]').forEach(b => b.onclick = async e => { e.preventDefault(); await db.setKV('packingCustom', custom.filter(x => x !== b.dataset.rmc)); render(); });
  const add = async () => { const v = $('#newItem').value.trim(); if (!v) return; custom.push(v); await db.setKV('packingCustom', custom); render(); };
  $('#add').onclick = add; $('#newItem').onkeydown = e => { if (e.key === 'Enter') add(); };
  $('#reset').onclick = async () => { if (await confirmSheet('Alle vinkjes weghalen?', 'Uitvinken')) { await db.setKV('packing', {}); render(); } };
}, { tab: 'info', title: 'Paklijst', parent: '#/info' });

route('/nood', async () => {
  const contacts = await db.getKV('contacts', []);
  view.innerHTML = `
    <div class="list">${EMERGENCY.map(e => `<a class="list-item" href="tel:${e.number}"><span class="lead">📞</span><div class="body"><div class="title">${esc(e.label)}</div><div class="sub">${esc(e.note)}</div></div><b style="color:var(--danger)">${esc(e.display || e.number)}</b></a>`).join('')}</div>
    <p class="note">${esc(EMERGENCY_NOTE)}</p>
    <div class="section-title"><h2>Mijn contacten</h2><button class="btn ghost sm" id="add">＋ Toevoegen</button></div>
    ${contacts.length ? `<div class="list">${contacts.map((c, i) => `<div class="list-item"><span class="lead">👤</span><div class="body"><div class="title">${esc(c.label)}</div><div class="sub">${esc(c.number)}</div></div>
      <a class="btn sm" href="tel:${esc(c.number.replace(/\s/g, ''))}">Bel</a><button class="btn ghost sm" data-rm="${i}">✕</button></div>`).join('')}</div>`
      : `<div class="card tight small muted">Voeg bijvoorbeeld toe: autoverhuurder (pech/24u), reisverzekering (alarmcentrale), medische hulpdienst, reisorganisatie, familie thuis.</div>`}`;
  $('#add').onclick = () => {
    const s = openSheet(`<h2>Contact toevoegen</h2><label class="f">Naam / omschrijving</label><input class="input" id="l" placeholder="Bijv. Autoverhuur pechhulp">
      <label class="f">Telefoonnummer</label><input class="input" id="n" type="tel" placeholder="+264 …">
      <div class="row" style="margin-top:16px"><span class="spacer"></span><button class="btn secondary" data-close>Annuleren</button><button class="btn" id="save">Opslaan</button></div>`);
    $('#save', s.root).onclick = async () => {
      const label = $('#l', s.root).value.trim(), number = $('#n', s.root).value.trim();
      if (!number) return toast('Vul een nummer in.');
      contacts.push({ label: label || number, number }); await db.setKV('contacts', contacts); s.close('ok'); render();
    };
  };
  $$('[data-rm]').forEach(b => b.onclick = async () => { contacts.splice(+b.dataset.rm, 1); await db.setKV('contacts', contacts); render(); });
}, { tab: 'info', title: 'Noodnummers', parent: '#/info' });

route('/taal', () => {
  view.innerHTML = PHRASES.map(p => `<div class="card"><h2>${esc(p.lang)}</h2><table class="tbl">${p.items.map(([nl, x]) => `<tr><td class="muted">${esc(nl)}</td><td><b>${esc(x)}</b></td></tr>`).join('')}</table></div>`).join('')
    + '<p class="small muted">Engels wordt vrijwel overal gesproken. Een paar woorden in de lokale taal wordt enorm gewaardeerd!</p>';
}, { tab: 'info', title: 'Handige zinnetjes', parent: '#/info' });

route('/instellingen', async () => {
  let usage = '';
  try { const e = await navigator.storage?.estimate(); if (e) usage = `${(e.usage / 1048576).toFixed(1)} MB gebruikt`; } catch { /* */ }
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  const locked = await lock.isEnabled();
  const { autoLockMin } = await lock.settings();
  const opts = [[0, 'Direct bij verlaten van de app'], [1, 'Na 1 minuut'], [5, 'Na 5 minuten'], [15, 'Na 15 minuten'], [60, 'Na 1 uur']];
  view.innerHTML = `
    <div class="card"><h2>🔒 Beveiliging</h2>
      ${locked ? `
        <p>✅ <b>App-vergrendeling staat aan.</b> Al je gegevens en foto's zijn versleuteld opgeslagen (AES-256). Zonder je wachtwoord zijn ze onleesbaar.</p>
        <label class="f">Automatisch vergrendelen</label>
        <select class="input" id="autoLock">${opts.map(([v, l]) => `<option value="${v}" ${v === autoLockMin ? 'selected' : ''}>${l}</option>`).join('')}</select>
        <p class="small muted">Ook bij langer dan ${Math.max(autoLockMin, 2)} minuten niets doen in de app.</p>
        <div class="stack" style="margin-top:12px">
          <button class="btn block" id="lockNow">🔒 Nu vergrendelen</button>
          <button class="btn secondary block" id="changePw">Wachtwoord wijzigen</button>
          <button class="btn danger block" id="disableLock">Vergrendeling uitschakelen</button>
        </div>`
      : `
        <p>Bescherm je dagboek, foto's, boekingen en contacten met een wachtwoord. Alles wordt dan <b>versleuteld</b> opgeslagen: wie je tablet of de opslag in handen krijgt, kan niets lezen.</p>
        <div class="note">⚠️ Vergeet je het wachtwoord, dan zijn je gegevens <b>niet meer terug te halen</b> – ook niet door ons. Maak daarom ook een (versleutelde) back-up.</div>
        <button class="btn block" id="enableLock" style="margin-top:12px">🔒 Vergrendeling instellen</button>`}
    </div>
    <div class="card"><h2>💾 Back-up</h2>
      <p>Je gegevens staan <b>alleen op dit toestel</b>. Maak regelmatig een back-up – zeker vóór je naar huis vliegt of je browser wist.</p>
      <p class="small muted">${usage}${persisted ? ' · opslag is beschermd tegen automatisch wissen ✓' : ''}</p>
      <button class="btn block" id="exp">⬇️ Back-up exporteren</button>
      <label class="btn secondary block" style="margin-top:8px">⬆️ Back-up herstellen<input type="file" id="imp" accept="application/json,.json" hidden></label>
    </div>
    <div class="card"><h2>🕵️ Privacy</h2>
      <ul class="small">
        <li>Geen tracking of advertenties. Je gegevens blijven op dit toestel, behalve een back-up die jij zelf deelt en reizen die je bewust deelt met reisgenoten.</li>
        <li>Gedeelde reizen worden <b>end-to-end versleuteld</b> opgeslagen bij Supabase (EU): de server kan inhoud en foto's niet lezen; alleen je e-mailadres, naam en wie lid is van welke reis zijn er bekend.</li>
        <li>Bij het opslaan van foto's worden verborgen gegevens (EXIF) zoals GPS-locatie en toestelinformatie verwijderd. Bij een waarneming of verhaal wordt alleen de plek uit de foto overgenomen, zodat je hem op de kaart ziet – die kun je altijd wissen.</li>
        <li>Voorbeeldfoto's van dieren komen van Wikipedia; daarbij wordt alleen de naam van de diersoort opgevraagd.</li>
        <li>Het weer wordt opgehaald bij Open-Meteo voor vaste plaatsen en de stops uit je reisplan; je eigen locatie wordt nooit verstuurd.</li>
        <li>Meldingen krijg je alleen van reizen waar je zelf lid van bent. Ze bevatten alleen de naam van je reisgenoot en het soort wijziging, nooit de inhoud.</li>
        <li>Je locatie wordt alleen opgevraagd als je zelf op "📍 Huidige locatie" tikt.</li>
        <li>Alleen bij gebruik van de online kaart, "Route" of 🔎 maakt je toestel verbinding met OpenStreetMap, Google of Apple. Die zien dan welk gebied of welke plek je bekijkt.</li>
      </ul>
      <button class="btn secondary sm" id="clearTiles">Opgeslagen kaartgebieden wissen</button>
    </div>
    <div class="card"><h2>📴 Offline gebruik</h2>
      <p id="offlineStatus" class="small">Controleren…</p>
      <ul class="small">
        <li>Alles werkt zonder internet: dagboek, collectie, foto's, reisinfo, boekingen, paklijst en de basiskaart.</li>
        <li>Kaarttegels die je online hebt bekeken blijven bewaard (<span id="tileCount">…</span>). Bekijk vóór vertrek de gebieden waar je heen gaat, ingezoomd.</li>
        <li>Navigeren zonder bereik: download vooraf offline kaarten van Namibië in Google Maps, Apple Kaarten, Maps.me of Tracks4Africa. De knop "📍 Kaart-app" opent die app op de juiste plek.</li>
        <li>Alleen "Route" (Google Maps), de 🔎-zoekknoppen en het bellen vereisen een verbinding.</li>
      </ul>
      <button class="btn secondary sm" id="recheck">Offline-bestanden opnieuw downloaden</button>
      <button class="btn secondary sm" id="refDl" style="margin-top:6px">🐾 Voorbeeldfoto's van dieren downloaden</button>
    </div>
    <div class="card"><h2>📲 Installeren als app</h2>
      <p class="small"><b>iPhone / iPad (Safari):</b> tik op Deel → "Zet op beginscherm".<br><b>Android (Chrome):</b> menu ⋮ → "App installeren" / "Toevoegen aan startscherm".</p></div>
    <div class="card"><h2>⚠️ Alles wissen</h2><p class="small muted">Verwijdert alle reizen, verhalen, waarnemingen, foto's, de vergrendeling en opgeslagen kaartgebieden van dit toestel.</p>
      <button class="btn danger" id="wipe">Alle gegevens wissen</button></div>`;
  showOfflineStatus();

  // --- vergrendeling ---
  $('#enableLock')?.addEventListener('click', async () => {
    const pw = await passwordSheet({ title: 'Wachtwoord instellen', confirm: true, strength: true, ok: 'Vergrendeling aanzetten',
      text: 'Kies een sterk wachtwoord van minimaal 10 tekens. Tip: een zin van 4 of meer woorden werkt het best, bijv. <i>olifanten drinken bij zonsondergang</i>.' });
    if (!pw) return;
    toast('Gegevens versleutelen…', 6000);
    await lock.enable(pw);
    await refreshLockSettings();
    toast('🔒 Vergrendeling staat aan – je gegevens zijn versleuteld');
    render();
  });
  $('#autoLock')?.addEventListener('change', async e => { await lock.setAutoLock(Number(e.target.value)); await refreshLockSettings(); render(); });
  $('#lockNow')?.addEventListener('click', () => doLock());
  $('#changePw')?.addEventListener('click', async () => {
    const r = await passwordSheet({ title: 'Wachtwoord wijzigen', current: true, confirm: true, strength: true, ok: 'Wijzigen' });
    if (!r) return;
    toast((await lock.change(r.old, r.pw)) ? 'Wachtwoord gewijzigd ✓' : 'Huidig wachtwoord is onjuist');
  });
  $('#disableLock')?.addEventListener('click', async () => {
    const pw = await passwordSheet({ title: 'Vergrendeling uitschakelen', ok: 'Uitschakelen',
      text: 'Je gegevens worden dan weer <b>onversleuteld</b> opgeslagen. Voer je wachtwoord in om te bevestigen.' });
    if (!pw) return;
    toast('Ontsleutelen…', 6000);
    if (await lock.disable(pw)) { await refreshLockSettings(); toast('Vergrendeling uitgeschakeld'); render(); } else toast('Onjuist wachtwoord');
  });

  // --- back-up ---
  $('#exp').onclick = async () => {
    const choice = await new Promise(resolve => {
      const sh = openSheet(`<h2>Back-up exporteren</h2>
        <p class="small">Een back-up bevat al je verhalen, foto's, boekingen en contacten. Deel of bewaar het bestand dus zorgvuldig.</p>
        <label class="row" style="margin:10px 0"><input type="checkbox" id="encB" checked style="width:22px;height:22px;accent-color:var(--accent)"><span><b>Versleutelen met een wachtwoord</b> (sterk aanbevolen)</span></label>
        <div class="row" style="margin-top:14px"><span class="spacer"></span><button class="btn secondary" data-close>Annuleren</button><button class="btn" id="go">Verder</button></div>`,
        { onClose: r => resolve(r === 'ok' ? sh.root.dataset.enc : null) });
      $('#go', sh.root).onclick = () => { sh.root.dataset.enc = $('#encB', sh.root).checked ? 'yes' : 'no'; sh.close('ok'); };
    });
    if (!choice) return;
    let pw = '';
    if (choice === 'yes') {
      pw = await passwordSheet({ title: 'Wachtwoord voor de back-up', confirm: true, strength: true, ok: 'Exporteren',
        text: 'Bewaar dit wachtwoord goed (bijv. in je wachtwoordmanager). Zonder dit wachtwoord kan de back-up niet worden teruggezet.' });
      if (!pw) return;
    } else if (!(await confirmSheet('Onversleutelde back-up maken? Iedereen die het bestand in handen krijgt, kan je gegevens en foto\'s bekijken.', 'Toch exporteren'))) return;
    toast('Back-up maken…', 6000);
    const blob = await exportBackup(pw || undefined);
    const name = `namibie-backup-${todayISO()}${pw ? '-versleuteld' : ''}.json`;
    const file = new File([blob], name, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) { try { await navigator.share({ files: [file], title: 'Namibië back-up' }); return; } catch { /* fall back */ } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  $('#imp').onchange = async e => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try {
      const data = await readBackup(f);
      let pw;
      if (backupIsEncrypted(data)) {
        pw = await passwordSheet({ title: 'Versleutelde back-up', ok: 'Herstellen', text: 'Voer het wachtwoord van deze back-up in.' });
        if (!pw) return;
      }
      toast('Herstellen…', 6000);
      const r = await importBackup(data, pw);
      toast(`Hersteld ✓ ${r.entries} verhalen, ${r.sightings} waarnemingen, ${r.photos} foto's`);
      location.hash = '#/';
    } catch (err) { toast(err.message || 'Herstellen mislukt'); }
  };

  $('#clearTiles').onclick = async () => { await caches?.delete('tiles'); toast('Opgeslagen kaartgebieden gewist'); showOfflineStatus(); };
  $('#recheck').onclick = async () => {
    const reg = await navigator.serviceWorker?.getRegistration();
    if (!reg) return toast('Offline-modus is niet beschikbaar in deze browser.');
    if (!navigator.onLine) return toast('Maak eerst verbinding met internet.');
    $('#offlineStatus').textContent = 'Downloaden…';
    const r = await swMessage({ type: 'precache' });
    toast(r?.ok ? 'Alle bestanden zijn offline opgeslagen ✓' : 'Downloaden mislukt, probeer het later opnieuw.');
    showOfflineStatus();
  };
  $('#refDl').onclick = async e => {
    if (!navigator.onLine) return toast('Maak eerst verbinding met internet.');
    const b = e.target; b.disabled = true;
    const r = await downloadRefImages(await allAnimals(), (n, t) => { b.textContent = `Downloaden… ${n}/${t}`; });
    b.disabled = false; b.textContent = "🐾 Voorbeeldfoto's van dieren downloaden";
    toast(`${r.ok} van ${r.total} voorbeeldfoto's offline opgeslagen ✓`);
  };
  $('#wipe').onclick = async () => {
    if (!(await confirmSheet('Weet je het zeker? Alles wordt definitief verwijderd. Dit kan niet ongedaan worden gemaakt.', 'Alles wissen'))) return;
    await wipeAll();
  };
}, { tab: 'info', title: 'Instellingen', parent: '#/info' });

async function wipeAll() {
  await lock.wipeEverything();
  try { await caches.delete('tiles'); } catch { /* */ }
  try { sessionStorage.clear(); } catch { /* */ }
  location.hash = '#/';
  location.reload();
}

// ============ Wachtwoord-dialoog ============
const COMMON = ['12345678', '123456789', '1234567890', 'password', 'wachtwoord', 'qwertyui', 'qwerty123', 'namibie', 'namibia', 'iloveyou', '11111111', 'abcdefgh', 'welkom01', 'welkom123'];
function pwScore(p) {
  if (p.length < 10 || COMMON.some(c => p.toLowerCase().includes(c))) return 0;
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(r => r.test(p)).length;
  return Math.min(4, 1 + (p.length >= 14) + (p.length >= 20) + (classes >= 3));
}
function passwordSheet({ title, text = '', confirm = false, strength = false, current = false, ok = 'OK' }) {
  return new Promise(resolve => {
    let result = null;
    const sh = openSheet(`<form id="pwf" novalidate>
      <h2>${esc(title)}</h2>${text ? `<p class="small">${text}</p>` : ''}
      ${current ? `<label class="f" for="pwOld">Huidig wachtwoord</label><input class="input" type="password" id="pwOld" autocomplete="current-password" autocapitalize="off" spellcheck="false">` : ''}
      <label class="f" for="pw1">${current ? 'Nieuw wachtwoord' : 'Wachtwoord'}</label>
      <input class="input" type="password" id="pw1" autocomplete="${confirm ? 'new-password' : 'current-password'}" autocapitalize="off" spellcheck="false">
      ${strength ? `<div class="progress" style="margin-top:8px;height:6px"><div id="pwBar" style="width:0"></div></div><div class="small muted" id="pwHint">Minimaal 10 tekens.</div>` : ''}
      ${confirm ? `<label class="f" for="pw2">Herhaal wachtwoord</label><input class="input" type="password" id="pw2" autocomplete="new-password" autocapitalize="off" spellcheck="false">` : ''}
      <label class="row small" style="margin-top:10px"><input type="checkbox" id="pwShow"> Wachtwoord tonen</label>
      <p class="small" id="pwErr" role="alert" style="color:var(--danger);min-height:1.2em;margin:6px 0"></p>
      <div class="row"><span class="spacer"></span><button type="button" class="btn secondary" data-close>Annuleren</button><button class="btn" type="submit">${esc(ok)}</button></div>
    </form>`, { onClose: () => resolve(result) });
    const r = sh.root, pw1 = $('#pw1', r), err = $('#pwErr', r);
    (current ? $('#pwOld', r) : pw1).focus();
    $('#pwShow', r).onchange = e => $$('input[type=password], input[data-pw]', r).forEach(i => { i.dataset.pw = 1; i.type = e.target.checked ? 'text' : 'password'; });
    if (strength) pw1.oninput = () => {
      const sc = pwScore(pw1.value);
      $('#pwBar', r).style.width = (pw1.value ? Math.max(8, sc * 25) : 0) + '%';
      $('#pwHint', r).textContent = !pw1.value ? 'Minimaal 10 tekens.' : ['Te zwak of te voorspelbaar', 'Redelijk', 'Goed', 'Sterk', 'Zeer sterk'][sc];
    };
    $('#pwf', r).onsubmit = e => {
      e.preventDefault();
      const p = pw1.value;
      if (!p) { err.textContent = 'Vul een wachtwoord in.'; return; }
      if (strength && pwScore(p) === 0) { err.textContent = 'Kies een sterker wachtwoord: minimaal 10 tekens en niet te voorspelbaar.'; return; }
      if (confirm && p !== $('#pw2', r).value) { err.textContent = 'De wachtwoorden komen niet overeen.'; return; }
      if (current && !$('#pwOld', r).value) { err.textContent = 'Vul je huidige wachtwoord in.'; return; }
      result = current ? { old: $('#pwOld', r).value, pw: p } : p;
      sh.close('ok');
    };
  });
}

// ============ Vergrendelscherm & automatisch vergrendelen ============
let lockSettings = { enabled: false, autoLockMin: 5 };
async function refreshLockSettings() {
  lockSettings = { enabled: await lock.isEnabled(), ...(await lock.settings()) };
  resetIdle();
}

function doLock() {
  lock.lockNow();
  cloud.clearKeys();
  showLockScreen();
}

function showLockScreen() {
  // Verwijder alle ontsleutelde inhoud uit de pagina.
  view.innerHTML = '';
  view.onclick = null;
  currentCleanup?.(); currentCleanup = null;
  for (const e of [...openSheets]) e.close('lock');
  $$('.sheet-backdrop, .lightbox, .fab').forEach(e => e.remove());
  document.body.style.overflow = '';
  document.body.classList.add('locked');
  setTitle('Namibië'); // geen reis- of diernaam zichtbaar in de app-wisselaar of tabbladen
  if ($('#lockscreen')) return;
  const el = document.createElement('div');
  el.id = 'lockscreen'; el.className = 'lockscreen';
  el.innerHTML = `<form id="lockForm" novalidate>
      <div style="font-size:3rem">🔒</div>
      <h1>Namibië</h1>
      <p class="muted">Voer je wachtwoord in om je dagboek en collectie te openen.</p>
      <input class="input" type="password" id="lockPw" autocomplete="current-password" autocapitalize="off" spellcheck="false" placeholder="Wachtwoord" aria-label="Wachtwoord">
      <button class="btn block" type="submit" id="lockBtn" style="margin-top:10px">Ontgrendelen</button>
      <p class="small" id="lockMsg" role="alert" style="min-height:1.3em;color:var(--danger)"></p>
      <button type="button" class="btn ghost sm" id="lockForgot">Wachtwoord vergeten?</button>
    </form>`;
  document.body.append(el);
  const pw = $('#lockPw', el), msg = $('#lockMsg', el), btn = $('#lockBtn', el);
  const showWait = async () => {
    const w = await lock.waitSeconds();
    if (w > 0) { msg.textContent = `Te veel onjuiste pogingen. Probeer het over ${w} seconden opnieuw.`; btn.disabled = true; setTimeout(showWait, 1000); }
    else { if (btn.disabled) msg.textContent = ''; btn.disabled = false; }
  };
  showWait();
  setTimeout(() => pw.focus(), 50);
  $('#lockForm', el).onsubmit = async e => {
    e.preventDefault();
    if (!pw.value || btn.disabled) return;
    btn.disabled = true; msg.style.color = 'var(--muted)'; msg.textContent = 'Controleren…';
    const ok = await lock.unlock(pw.value);
    pw.value = '';
    msg.style.color = 'var(--danger)';
    if (ok) {
      el.remove(); document.body.classList.remove('locked');
      await refreshLockSettings();
      refreshMe().then(() => cloud.syncAll().catch(() => {}));
      render();
    } else {
      msg.textContent = 'Onjuist wachtwoord.';
      btn.disabled = false;
      showWait();
      pw.focus();
    }
  };
  $('#lockForgot', el).onclick = () => {
    const sh = openSheet(`<h2>Wachtwoord vergeten?</h2>
      <p>Je gegevens zijn versleuteld met je wachtwoord. Zonder het wachtwoord kan <b>niemand</b> ze openen – ook wij niet. Dat is precies wat ze beschermt.</p>
      <p>Je kunt de app wel volledig leegmaken en opnieuw beginnen. Daarna kun je een eerder gemaakte back-up terugzetten.</p>
      <label class="f" for="wipeConfirm">Typ <b>WISSEN</b> om alle gegevens definitief te verwijderen</label>
      <input class="input" id="wipeConfirm" autocomplete="off" autocapitalize="characters">
      <div class="row" style="margin-top:16px"><span class="spacer"></span><button class="btn secondary" data-close>Annuleren</button><button class="btn" style="background:var(--danger)" id="wipeGo">Alles wissen</button></div>`);
    $('#wipeGo', sh.root).onclick = async () => {
      if ($('#wipeConfirm', sh.root).value.trim().toUpperCase() !== 'WISSEN') return toast('Typ WISSEN om te bevestigen');
      await wipeAll();
    };
  };
}

let hiddenAt = 0, idleTimer = null;
function resetIdle() {
  clearTimeout(idleTimer);
  if (!lockSettings.enabled || !lock.isUnlocked()) return;
  idleTimer = setTimeout(() => { if (lock.isUnlocked()) doLock(); }, Math.max(lockSettings.autoLockMin, 2) * 60000);
}
['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(ev => window.addEventListener(ev, resetIdle, { passive: true }));
document.addEventListener('visibilitychange', () => {
  if (!lockSettings.enabled || !lock.isUnlocked()) return;
  if (document.hidden) {
    hiddenAt = Date.now();
    if (lockSettings.autoLockMin === 0) doLock();
  } else if (Date.now() - hiddenAt >= lockSettings.autoLockMin * 60000) {
    doLock();
  }
});

// ============ Start ============
// ============ Offline ============
function swMessage(msg) {
  return new Promise(resolve => {
    const ctrl = navigator.serviceWorker?.controller;
    if (!ctrl) return resolve(null);
    const ch = new MessageChannel();
    ch.port1.onmessage = e => resolve(e.data);
    ctrl.postMessage(msg, [ch.port2]);
    setTimeout(() => resolve(null), 30000);
  });
}

async function showOfflineStatus() {
  const el = $('#offlineStatus');
  if (!el) return;
  if (!('serviceWorker' in navigator)) { el.innerHTML = '⚠️ Deze browser ondersteunt geen offline-modus. Gebruik Safari (iPhone) of Chrome (Android).'; return; }
  const st = await swMessage({ type: 'status' });
  if (!st) { el.innerHTML = '⏳ Offline-modus wordt nog ingesteld. Herlaad de app één keer met internet.'; return; }
  el.innerHTML = st.missing === 0
    ? `✅ <b>De app is volledig offline beschikbaar</b> (versie ${esc(st.version)}).`
    : `⚠️ ${st.missing} van ${st.total} bestanden ontbreken nog. Tik hieronder op downloaden terwijl je internet hebt.`;
  const tc = $('#tileCount');
  if (tc) tc.textContent = `${st.tiles} kaarttegels opgeslagen`;
}

function updateOnlineBadge() {
  let b = $('#offlineBadge');
  if (navigator.onLine) { b?.remove(); return; }
  if (!b) {
    b = document.createElement('span');
    b.id = 'offlineBadge'; b.className = 'tag'; b.textContent = '📴 Offline';
    b.title = 'Geen internet – de app werkt gewoon door';
    $('.topbar').insertBefore(b, $('#topActions'));
  }
}
window.addEventListener('online', () => { updateOnlineBadge(); toast('Weer online'); });
window.addEventListener('offline', () => { updateOnlineBadge(); toast('Offline – de app werkt gewoon door 👍'); });
updateOnlineBadge();

navigator.storage?.persist?.().catch(() => {});
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  const hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').catch(() => {});
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hadController) toast('App bijgewerkt – herstart de app voor de nieuwste versie', 4000);
    else toast('✓ De app is nu ook offline beschikbaar', 3500);
    showOfflineStatus();
  });
}
refreshLockSettings().finally(async () => { await refreshMe().catch(() => {}); render(); startCloud(); });
