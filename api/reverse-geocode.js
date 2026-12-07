module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const lat = Number(req.query.lat);
  const lon = Number(req.query.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) {
    return res.status(400).json({ error: 'Valid lat and lon are required.' });
  }

  try {
    const url = new URL('https://opengeocoder.net/api/v1/reverse');
    url.searchParams.set('lat', lat.toFixed(2));
    url.searchParams.set('lon', lon.toFixed(2));
    url.searchParams.set('zoom', '10');
    url.searchParams.set('lang', 'fa');
    const upstream = await fetch(url, {
      headers: { Accept: 'application/json', 'User-Agent': 'WeatherOnEarth/1.0' },
      signal: AbortSignal.timeout(8000),
    });
    if (!upstream.ok) throw new Error(`OpenGeocoder returned ${upstream.status}`);

    const data = await upstream.json();
    const result = data.result || {};
    const address = result.address || {};
    const name = address.city || address.town || address.municipality || address.village
      || address.hamlet || address.county || address.state || result.name
      || (result.display_name || '').split(',')[0] || null;

    res.setHeader('Cache-Control', 'public, s-maxage=3600, stale-while-revalidate=86400');
    return res.status(200).json({ name });
  } catch (error) {
    console.error('Reverse geocoding failed:', error);
    return res.status(502).json({ error: 'Place name service is temporarily unavailable.' });
  }
}
