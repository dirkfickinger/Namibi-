// Edge Function "notify": stuurt een pushmelding naar de ANDERE leden van een gedeelde reis
// wanneer iemand iets heeft toegevoegd of gewijzigd.
//
// Privacy & beveiliging
// - De afzender moet ingelogd zijn (JWT wordt hier gecontroleerd) en lid van de reis zijn. Bewerkers/eigenaar melden
//   wijzigingen aan plan, verhalen en dieren; een kijker alleen een eigen reactie.
// - Wie een melding krijgt, bepaalt de database (public.push_prepare): uitsluitend toestellen van leden van
//   DEZE reis. Wie geen lid is, krijgt nooit een melding.
// - De server kan de reisinhoud niet lezen (end-to-end versleuteld); de melding bevat daarom alleen de naam
//   van de afzender en wat voor soort wijziging het is. De melding zelf is versleuteld voor het ontvangende toestel.
// - Misbruikrem: per reis en afzender hoogstens één melding per 20 seconden, en alleen als er echt iets gewijzigd is.
import { createClient } from 'npm:@supabase/supabase-js@2';
import { generateVapidKeys, sendPush } from './webpush.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL')!;
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}').default;
const SUBJECT = 'https://dirkfickinger.github.io/Namibi-/';
const ORIGINS = ['https://dirkfickinger.github.io', 'http://localhost:8765', 'http://localhost:8766'];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

function headers(req: Request) {
  const origin = req.headers.get('origin') ?? '';
  return {
    'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
    'Content-Type': 'application/json',
  };
}

async function vapid() {
  let { data } = await admin.from('push_config').select('public_key, private_jwk').eq('id', 1).maybeSingle();
  if (!data) {
    const k = await generateVapidKeys();
    await admin.from('push_config').upsert({ id: 1, public_key: k.publicKey, private_jwk: k.privateJwk }, { onConflict: 'id', ignoreDuplicates: true });
    ({ data } = await admin.from('push_config').select('public_key, private_jwk').eq('id', 1).single());
  }
  return { publicKey: data!.public_key as string, privateJwk: data!.private_jwk as JsonWebKey, subject: SUBJECT };
}

function message(name: string, kinds: Record<string, number>) {
  const parts: string[] = [];
  if (kinds.plan) parts.push('het reisplan bijgewerkt');
  if (kinds.entry) parts.push(kinds.entry === 1 ? 'een verhaal geplaatst' : `${kinds.entry} verhalen geplaatst of bewerkt`);
  if (kinds.sighting) parts.push(kinds.sighting === 1 ? 'een dier gespot' : `${kinds.sighting} dieren gespot of bewerkt`);
  if (kinds.comment) parts.push(kinds.comment === 1 ? 'een reactie geplaatst' : `${kinds.comment} reacties geplaatst`);
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} en ${parts.at(-1)}` : parts[0];
  return `${name} heeft ${list}.`;
}

Deno.serve(async req => {
  const h = headers(req);
  if (req.method === 'OPTIONS') return new Response('ok', { headers: h });
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: h });
  if (req.method !== 'POST') return reply(405, { error: 'method' });
  try {
    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
    const { data: auth, error: authErr } = await admin.auth.getUser(token);
    if (authErr || !auth?.user) return reply(401, { error: 'Niet ingelogd' });
    const body = await req.json().catch(() => ({}));

    if (body.action === 'key') return reply(200, { key: (await vapid()).publicKey });

    if (body.action === 'notify') {
      if (typeof body.trip !== 'string' || !UUID.test(body.trip)) return reply(400, { error: 'Ongeldige reis' });
      const { data: prep, error } = await admin.rpc('push_prepare', { p_trip: body.trip, p_caller: auth.user.id });
      if (error) throw error;
      if (prep?.error) return reply(403, { error: 'Geen toegang' });
      if (prep?.retry) return reply(200, { retry: prep.retry });
      const subs = (prep?.subs ?? []) as { id: string; endpoint: string; p256dh: string; auth: string }[];
      if (!subs.length || !Object.keys(prep.kinds ?? {}).length) return reply(200, { sent: 0 });
      const keys = await vapid();
      const payload = JSON.stringify({ title: 'Gedeelde reis bijgewerkt', body: message(String(prep.name).slice(0, 40), prep.kinds), tag: `trip-${body.trip}`, url: '#/meldingen' });
      let sent = 0;
      const gone: string[] = [];
      await Promise.all(subs.map(async s => {
        try {
          const status = await sendPush(s, payload, keys);
          if (status === 404 || status === 410) gone.push(s.id); else if (status < 300) sent++;
        } catch { /* één toestel onbereikbaar: de rest gaat door */ }
      }));
      if (gone.length) await admin.from('push_subscriptions').delete().in('id', gone);
      return reply(200, { sent });
    }
    return reply(400, { error: 'Onbekende actie' });
  } catch (e) {
    console.error(e);
    return reply(500, { error: 'Serverfout' });
  }
});
