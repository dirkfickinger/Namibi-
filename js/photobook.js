// Fotoboek van een reis: een afdrukbare weergave (A4) met omslag, route, verhalen per dag, foto's en het dierenboek.
// Afdrukken of opslaan als PDF gaat via het afdrukmenu van het toestel. Er gaat niets naar een server.

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const parseISO = s => { const [y, m, d] = String(s).split('-').map(Number); return new Date(y, (m || 1) - 1, d || 1); };
const fmt = (iso, o) => iso ? parseISO(iso).toLocaleDateString('nl-NL', o) : '';
const fmtLong = iso => fmt(iso, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
const fmtDay = iso => { const t = fmt(iso, { weekday: 'long', day: 'numeric', month: 'long' }); return t.charAt(0).toUpperCase() + t.slice(1); };
const fmtShort = iso => fmt(iso, { day: 'numeric', month: 'short' });
const daysBetween = (a, b) => Math.round((parseISO(b) - parseISO(a)) / 864e5);
const img = (p, cls = '') => `<img data-photo="${esc(p)}" class="${cls}" alt="">`;

export const BOOK_CSS = `
.pbook { --ink:#2b211a; --sand:#c4561f; --sand-2:#8a3a12; --soft:#f6ede2; --mute:#7a6a5c; color:var(--ink); font-family: Georgia, 'Iowan Old Style', 'Times New Roman', serif; }
.pbook .pg { background:#fffdf9; border-radius:6px; box-shadow:0 2px 14px rgba(60,40,20,.14); padding:28px 26px; margin:0 auto 18px; max-width:760px; position:relative; overflow:hidden; }
.pbook h1, .pbook h2, .pbook h3 { font-family: inherit; color:var(--ink); }
.pbook .kick { font: 800 .72rem/1.2 system-ui, sans-serif; letter-spacing:.18em; text-transform:uppercase; color:var(--sand); }
.pbook .cover { padding:0; min-height:min(1000px, 140vw); display:flex; flex-direction:column; background:#2b211a; color:#fff; }
.pbook .cover .ci { flex:1; min-height:320px; background:linear-gradient(160deg,#e8894a,#8a3a12); position:relative; }
.pbook .cover .ci img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; }
.pbook .cover .ct { padding:28px 30px 34px; background:#fffdf9; color:var(--ink); }
.pbook .cover h1 { font-size:2.5rem; line-height:1.05; margin:8px 0 6px; }
.pbook .cover .sub { font-size:1.05rem; color:var(--mute); }
.pbook .day-h { display:flex; align-items:baseline; gap:12px; border-bottom:2px solid var(--sand); padding-bottom:6px; margin-bottom:14px; }
.pbook .day-h .n { font: 800 2.2rem/1 system-ui, sans-serif; color:var(--sand); }
.pbook .day-h h2 { margin:0; font-size:1.35rem; }
.pbook .day-h .stop { margin-left:auto; font: 600 .8rem system-ui, sans-serif; color:var(--mute); text-align:right; }
.pbook .story { break-inside:avoid-page; margin:0 0 18px; }
.pbook .story h3 { font-size:1.2rem; margin:0 0 2px; }
.pbook .meta { font: 600 .78rem system-ui, sans-serif; color:var(--mute); margin-bottom:8px; }
.pbook .story p { white-space:pre-wrap; line-height:1.55; margin:0 0 10px; font-size:1rem; }
.pbook .ph { display:grid; gap:6px; grid-template-columns:repeat(2,1fr); margin:8px 0 4px; }
.pbook .ph img { width:100%; aspect-ratio:4/3; object-fit:cover; border-radius:3px; display:block; break-inside:avoid; background:var(--soft); }
.pbook .ph.one { grid-template-columns:1fr; }
.pbook .ph.one img { aspect-ratio:3/2; }
.pbook .ph.three img:first-child { grid-column:1 / -1; aspect-ratio:16/9; }
.pbook .quote { break-inside:avoid; border-left:3px solid var(--sand); background:var(--soft); padding:8px 12px; margin:6px 0; font-size:.9rem; }
.pbook .quote b { font-family: system-ui, sans-serif; font-size:.78rem; }
.pbook .likes { font: 600 .78rem system-ui, sans-serif; color:var(--sand-2); margin:4px 0 8px; }
.pbook .spot { break-inside:avoid; display:grid; grid-template-columns:repeat(4,1fr); gap:8px; margin-top:10px; }
.pbook .spot .a { text-align:center; font: 600 .72rem/1.25 system-ui, sans-serif; }
.pbook .spot .a img, .pbook .spot .a .e { width:100%; aspect-ratio:1; object-fit:cover; border-radius:50%; border:3px solid #d9a520; display:grid; place-items:center; font-size:2rem; background:var(--soft); margin-bottom:4px; }
.pbook .route { columns:2; column-gap:26px; font: .88rem/1.4 system-ui, sans-serif; }
.pbook .route .s { break-inside:avoid; padding:6px 0 8px; border-bottom:1px dashed #e6dacb; }
.pbook .route .s b { display:block; }
.pbook .route .s span { color:var(--mute); font-size:.78rem; }
.pbook .zoo { display:grid; grid-template-columns:repeat(4,1fr); gap:10px; }
.pbook .zoo .a { break-inside:avoid; text-align:center; font: 600 .72rem/1.25 system-ui, sans-serif; }
.pbook .zoo .a img, .pbook .zoo .a .e { width:100%; aspect-ratio:1; object-fit:cover; border-radius:8px; border:2px solid #d9a520; display:grid; place-items:center; font-size:2.2rem; background:var(--soft); margin-bottom:3px; }
.pbook .zoo .a small { display:block; color:var(--mute); font-weight:500; }
.pbook .stats { display:grid; grid-template-columns:repeat(4,1fr); gap:10px; text-align:center; margin:16px 0; font-family: system-ui, sans-serif; }
.pbook .stats b { display:block; font-size:1.8rem; color:var(--sand); }
.pbook .stats span { font-size:.72rem; color:var(--mute); font-weight:700; text-transform:uppercase; letter-spacing:.06em; }
.pbook .end { text-align:center; padding:60px 26px; }
.pbook .foot { text-align:center; font: .7rem system-ui, sans-serif; color:var(--mute); margin-top:14px; }
@media (max-width: 520px) {
  .pbook .pg { padding:20px 16px; }
  .pbook .cover h1 { font-size:1.9rem; }
  .pbook .route { columns:1; }
  .pbook .zoo, .pbook .spot { grid-template-columns:repeat(3,1fr); }
  .pbook .stats { grid-template-columns:repeat(2,1fr); }
}
@page { size: A4; margin: 12mm; }
@media print {
  html, body { background:#fff !important; padding:0 !important; margin:0 !important; }
  .pbook .pg { box-shadow:none; border-radius:0; margin:0; max-width:none; padding:0; background:#fff; break-after:page; }
  .pbook .pg.flow { break-after:auto; }
  .pbook .pg.newpage { break-before:page; }
  .pbook .cover { height:268mm; min-height:0; break-inside:avoid; }
  .pbook .cover .ci { min-height:0; }
  .pbook .cover .ct { flex:0 0 auto; padding:8mm 4mm 0; }
  .pbook .zoo, .pbook .spot { grid-template-columns:repeat(5,1fr); }
  .pbook .route { columns:2; }
  .pbook .stats { grid-template-columns:repeat(4,1fr); }
  .pbook img { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
}`;

// Bouwt de HTML van het fotoboek. Foto's staan als <img data-photo>, die de app (of de download) invult.
export function buildBook({ trip, entries, sightings, animals, names, reactions, plan, meId, opts }) {
  const who = id => !id || id === meId ? (names[meId] || 'Ik') : (names[id] || 'Reisgenoot');
  const total = daysBetween(trip.start, trip.end) + 1;
  const animalOf = id => animals.find(a => a.id === id);
  const allPhotos = [...entries.flatMap(e => e.photos || []), ...sightings.flatMap(s => s.photos || [])];
  const cover = opts.cover && allPhotos.includes(opts.cover) ? opts.cover : (entries.find(e => e.photos?.length)?.photos[0] || allPhotos[0]);
  const people = [...new Set([...entries.map(e => e.by), ...sightings.map(s => s.by)].filter(Boolean))].map(who);
  const travellers = trip.who || (people.length > 1 ? people.join(', ') : '');
  const km = entries.reduce((n, e) => n + (Number(e.km) || 0), 0);
  const species = new Set(sightings.map(s => s.animalId));

  // Dagen met verhalen of waarnemingen, in volgorde.
  const days = [...new Set([...entries.map(e => e.date), ...sightings.map(s => s.date)].filter(Boolean))].sort();
  const stopOn = iso => plan.find(s => s.arrive <= iso && (iso < s.leave || (s.nights === 0 && s.arrive === iso)));

  const photoGrid = ps => {
    if (!ps.length) return '';
    const cls = ps.length === 1 ? 'one' : ps.length === 3 ? 'three' : '';
    return `<div class="ph ${cls}">${ps.map(p => img(p)).join('')}</div>`;
  };
  const reactHtml = e => {
    if (!opts.comments) return '';
    const rs = reactions.filter(r => r.target === e.id);
    const likes = rs.filter(r => r.kind === 'like');
    const cmts = rs.filter(r => r.kind === 'comment');
    return `${likes.length ? `<div class="likes">🐾 ${esc([...new Set(likes.map(l => who(l.by)))].join(', '))} ${likes.length === 1 ? 'vindt' : 'vinden'} dit mooi</div>` : ''}
      ${cmts.map(c => `<div class="quote"><b>${esc(who(c.by))}</b> ${esc(c.text)}</div>`).join('')}`;
  };

  let html = `<div class="pbook">
    <section class="pg cover">
      <div class="ci">${cover ? img(cover) : ''}</div>
      <div class="ct">
        <div class="kick">Namibië</div>
        <h1>${esc(trip.name)}</h1>
        <div class="sub">${esc(fmtLong(trip.start))} – ${esc(fmtLong(trip.end))}</div>
        ${travellers ? `<div class="sub" style="margin-top:6px">Met ${esc(travellers)}</div>` : ''}
      </div>
    </section>`;

  if (opts.route && plan.length) {
    html += `<section class="pg newpage">
      <div class="kick">De route</div><h2 style="margin:4px 0 14px">${plan.length} stops · ${total} dagen</h2>
      <div class="route">${plan.map((s, i) => `<div class="s"><b>${i + 1}. ${esc(s.name)}</b>
        <span>${s.nights ? `${esc(fmtShort(s.arrive))} – ${esc(fmtShort(s.leave))} · ${s.nights} ${s.nights === 1 ? 'nacht' : 'nachten'}` : `${esc(fmtShort(s.arrive))} · doorreis`}${s.stay ? ` · ${esc(s.stay)}` : ''}</span></div>`).join('')}</div>
    </section>`;
  }

  days.forEach((d, i) => {
    const n = daysBetween(trip.start, d) + 1;
    const es = entries.filter(e => e.date === d);
    const ss = sightings.filter(s => s.date === d);
    const st = stopOn(d);
    html += `<section class="pg ${opts.newPage || i === 0 ? 'newpage' : ''} flow">
      <div class="day-h">${n >= 1 && n <= total ? `<span class="n">${n}</span>` : ''}<h2>${esc(fmtDay(d))}</h2>${st ? `<span class="stop">📍 ${esc(st.name)}${st.stay ? `<br>🛏️ ${esc(st.stay)}` : ''}</span>` : ''}</div>
      ${es.map(e => `<article class="story">
        <h3>${esc(e.title || 'Zonder titel')}</h3>
        <div class="meta">${[e.place && `📍 ${e.place}`, people.length > 1 && `✍️ ${who(e.by)}`, Number(e.km) > 0 && `🚙 ${Number(e.km)} km`].filter(Boolean).map(esc).join(' · ')}</div>
        ${e.text ? `<p>${esc(e.text)}</p>` : ''}
        ${photoGrid(e.photos || [])}
        ${reactHtml(e)}
      </article>`).join('')}
      ${opts.animals && ss.length ? `<div class="kick" style="margin-top:6px">Gespot</div><div class="spot">${ss.map(s => {
        const a = animalOf(s.animalId);
        return `<div class="a">${s.photos?.[0] ? img(s.photos[0]) : `<div class="e">${esc(a?.emoji || '🐾')}</div>`}${esc(a?.name || 'Dier')}${people.length > 1 ? `<br><span style="color:#7a6a5c;font-weight:500">${esc(who(s.by))}</span>` : ''}</div>`;
      }).join('')}</div>
      ${opts.animalPhotos ? photoGrid(ss.flatMap(s => (s.photos || []).slice(1))) : ''}` : ''}
    </section>`;
  });

  if (opts.animals && species.size) {
    const first = new Map();
    for (const s of [...sightings].sort((a, b) => (a.date || '').localeCompare(b.date || ''))) if (!first.has(s.animalId)) first.set(s.animalId, s);
    const withPhoto = id => sightings.find(s => s.animalId === id && s.photos?.length)?.photos[0];
    html += `<section class="pg newpage">
      <div class="kick">Ons dierenboek</div><h2 style="margin:4px 0 14px">${species.size} ${species.size === 1 ? 'soort' : 'soorten'} gespot</h2>
      <div class="zoo">${[...first.values()].map(s => {
        const a = animalOf(s.animalId); const p = withPhoto(s.animalId);
        return `<div class="a">${p ? img(p) : `<div class="e">${esc(a?.emoji || '🐾')}</div>`}${esc(a?.name || 'Dier')}<small>${esc(fmtShort(s.date))}${people.length > 1 ? ` · ${esc(who(s.by))}` : ''}</small></div>`;
      }).join('')}</div>
    </section>`;
  }

  html += `<section class="pg newpage end">
      <div class="kick">Tot de volgende keer</div>
      <h2 style="font-size:1.8rem;margin:8px 0 4px">${esc(trip.name)}</h2>
      <div class="stats"><div><b>${total}</b><span>Dagen</span></div><div><b>${entries.length}</b><span>Verhalen</span></div>
        <div><b>${allPhotos.length}</b><span>Foto's</span></div><div><b>${species.size || km.toLocaleString('nl-NL')}</b><span>${species.size ? 'Diersoorten' : 'Km'}</span></div></div>
      <div class="foot">Gemaakt met de Namibië-reisapp</div>
    </section>
  </div>`;
  return { html, photoCount: allPhotos.length, days: days.length };
}

// Zelfstandig HTML-bestand met alle foto's erin, om op een computer te openen en af te drukken of als PDF op te slaan.
export async function standaloneHtml(root, title, photoBlob) {
  const clone = root.cloneNode(true);
  const cache = new Map();
  for (const el of clone.querySelectorAll('img[data-photo]')) {
    const id = el.dataset.photo;
    if (!cache.has(id)) {
      const blob = await photoBlob(id);
      cache.set(id, blob ? await new Promise(res => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => res(''); r.readAsDataURL(blob); }) : '');
    }
    const url = cache.get(id);
    if (/^data:image\/(jpeg|png|webp);base64,/.test(url)) el.setAttribute('src', url); else el.remove();
    el.removeAttribute('data-photo');
  }
  return `<!doctype html><html lang="nl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${esc(title)} – fotoboek</title><style>body{margin:0;padding:16px;background:#efe6da}${BOOK_CSS}</style></head>
<body>${clone.outerHTML}</body></html>`;
}
