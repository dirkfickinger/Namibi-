// Leest alleen de GPS-positie uit een JPEG-foto (EXIF), zodat een waarneming automatisch op de kaart komt.
// De foto zelf wordt daarna zonder EXIF opgeslagen (zie db.savePhoto); alleen de positie wordt bewaard
// als jij de waarneming opslaat, en je kunt die altijd wissen.
export async function readGps(file) {
  try {
    if (!file || !/jpe?g/i.test(file.type || file.name || '')) return null;
    const buf = await file.slice(0, 256 * 1024).arrayBuffer();
    const v = new DataView(buf);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xFFD8) return null;
    let o = 2;
    while (o + 4 < v.byteLength) {
      const marker = v.getUint16(o), len = v.getUint16(o + 2);
      if ((marker & 0xFF00) !== 0xFF00) return null;
      if (marker === 0xFFE1 && v.getUint32(o + 4) === 0x45786966) return parseTiff(v, o + 10, Math.min(v.byteLength, o + 2 + len));
      o += 2 + len;
    }
  } catch { /* geen of beschadigde EXIF */ }
  return null;
}

function parseTiff(v, start, end) {
  const le = v.getUint16(start) === 0x4949;
  const u16 = p => v.getUint16(p, le), u32 = p => v.getUint32(p, le);
  const ok = p => p >= start && p <= end;
  const ifd = off => {
    const p = start + off, tags = new Map();
    if (!ok(p + 2)) return tags;
    const n = u16(p);
    for (let i = 0; i < n && i < 200; i++) {
      const e = p + 2 + i * 12;
      if (!ok(e + 12)) break;
      tags.set(u16(e), { type: u16(e + 2), count: u32(e + 4), at: e + 8 });
    }
    return tags;
  };
  const ifd0 = ifd(u32(start + 4));
  const gpsPtr = ifd0.get(0x8825);
  if (!gpsPtr) return null;
  const gps = ifd(u32(gpsPtr.at));
  const rationals = t => {
    if (!t || t.type !== 5 || t.count < 3) return null;
    const p = start + u32(t.at);
    if (!ok(p + 24)) return null;
    const r = i => { const d = u32(p + i * 8 + 4); return d ? u32(p + i * 8) / d : NaN; };
    return r(0) + r(1) / 60 + r(2) / 3600;
  };
  const ref = t => (t ? String.fromCharCode(v.getUint8(t.at)) : '');
  let lat = rationals(gps.get(2)), lng = rationals(gps.get(4));
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || (lat === 0 && lng === 0)) return null;
  if (ref(gps.get(1)) === 'S') lat = -lat;
  if (ref(gps.get(3)) === 'W') lng = -lng;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat: +lat.toFixed(5), lng: +lng.toFixed(5) };
}
