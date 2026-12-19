// api/places.js
// Proxy for Google Places API (New). Keeps GOOGLE_PLACES_KEY on the server.
//
//   GET /api/places?action=autocomplete&q=pizz&lat=52.07&lng=4.30
//   GET /api/places?action=search&q=Pizzeria%20X%20Den%20Haag
//   GET /api/places?action=details&id=ChIJ...&lang=it
//   GET /api/places?debug=1   → { hasKey: true }
//
// Google's terms only allow storing the place ID. Everything else is fetched
// fresh when needed, so responses are marked no-store.

const API      = 'https://places.googleapis.com/v1';
const ID_RE    = /^[A-Za-z0-9_-]{10,300}$/;
const LANG_RE  = /^[a-z]{2}(-[A-Z]{2})?$/;

const DETAILS_FIELDS = [
  'id', 'displayName', 'formattedAddress', 'nationalPhoneNumber', 'internationalPhoneNumber',
  'websiteUri', 'googleMapsUri', 'rating', 'userRatingCount', 'businessStatus',
  'currentOpeningHours', 'regularOpeningHours', 'reviews',
].join(',');

function key() { return process.env.GOOGLE_PLACES_KEY || ''; }

function headers(fieldMask) {
  return {
    'Content-Type':     'application/json',
    'X-Goog-Api-Key':   key(),
    'X-Goog-FieldMask': fieldMask,
  };
}

function bias(lat, lng) {
  const la = parseFloat(lat), ln = parseFloat(lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return undefined;
  return { circle: { center: { latitude: la, longitude: ln }, radius: 50000 } };
}

async function google(url, init) {
  const res  = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || `Google returned ${res.status}`;
    console.error('[places]', res.status, msg);
    const err = new Error(msg); err.status = res.status; throw err;
  }
  return data;
}

async function autocomplete({ q, lat, lng, lang }) {
  const body = { input: q, languageCode: lang };
  const lb   = bias(lat, lng);
  if (lb) body.locationBias = lb;
  const data = await google(`${API}/places:autocomplete`, {
    method: 'POST', headers: headers('suggestions.placePrediction.placeId,suggestions.placePrediction.structuredFormat'),
    body: JSON.stringify(body),
  });
  return (data.suggestions || [])
    .map(s => s.placePrediction)
    .filter(Boolean)
    .slice(0, 5)
    .map(p => ({
      placeId: p.placeId,
      name:    p.structuredFormat?.mainText?.text || '',
      address: p.structuredFormat?.secondaryText?.text || '',
    }));
}

async function search({ q, lat, lng, lang }) {
  const body = { textQuery: q, pageSize: 5, languageCode: lang };
  const lb   = bias(lat, lng);
  if (lb) body.locationBias = lb;
  const data = await google(`${API}/places:searchText`, {
    method: 'POST', headers: headers('places.id,places.displayName,places.formattedAddress'),
    body: JSON.stringify(body),
  });
  return (data.places || []).map(p => ({
    placeId: p.id,
    name:    p.displayName?.text || '',
    address: p.formattedAddress || '',
  }));
}

async function details({ id, lang }) {
  const p = await google(`${API}/places/${encodeURIComponent(id)}?languageCode=${lang}`, {
    headers: headers(DETAILS_FIELDS),
  });
  const hours = p.currentOpeningHours || p.regularOpeningHours || null;
  return {
    placeId:        p.id,
    name:           p.displayName?.text || '',
    address:        p.formattedAddress || '',
    phone:          p.nationalPhoneNumber || '',
    phoneIntl:      p.internationalPhoneNumber || '',
    website:        p.websiteUri || '',
    mapsUrl:        p.googleMapsUri || '',
    rating:         p.rating ?? null,
    ratingCount:    p.userRatingCount ?? 0,
    businessStatus: p.businessStatus || '',
    openNow:        typeof p.currentOpeningHours?.openNow === 'boolean' ? p.currentOpeningHours.openNow : null,
    weekdayHours:   hours?.weekdayDescriptions || [],
    reviews: (p.reviews || []).slice(0, 5).map(r => ({
      rating:     r.rating ?? null,
      text:       r.text?.text || r.originalText?.text || '',
      when:       r.relativePublishTimeDescription || '',
      authorName: r.authorAttribution?.displayName || 'Google user',
      authorUrl:  r.authorAttribution?.uri || '',
      authorPhoto:r.authorAttribution?.photoUri || '',
    })),
  };
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  if (req.query.debug) return res.status(200).json({ hasKey: !!key() });
  if (!key()) return res.status(503).json({ error: 'GOOGLE_PLACES_KEY not configured' });

  const { action, q = '', id = '', lat, lng } = req.query;
  const lang = LANG_RE.test(req.query.lang || '') ? req.query.lang : 'en';

  try {
    if (action === 'autocomplete' || action === 'search') {
      const query = String(q).trim().slice(0, 120);
      if (query.length < 2) return res.status(200).json({ results: [] });
      const fn = action === 'autocomplete' ? autocomplete : search;
      return res.status(200).json({ results: await fn({ q: query, lat, lng, lang }) });
    }
    if (action === 'details') {
      if (!ID_RE.test(id)) return res.status(400).json({ error: 'Invalid place ID' });
      return res.status(200).json({ place: await details({ id, lang }) });
    }
    return res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    const status = err.status === 429 ? 429 : err.status === 404 ? 404 : 502;
    return res.status(status).json({ error: err.message });
  }
}
