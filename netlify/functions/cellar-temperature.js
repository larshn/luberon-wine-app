// Henter siste temperatur/fuktighet fra Shelly H&T (Gen3) i kjelleren via Shelly Cloud API v2.
// Krever miljøvariablene SHELLY_HOST, SHELLY_AUTH_KEY og SHELLY_DEVICE_ID i Netlify.
// Nøkkelen sendes aldri til nettleseren.

// Shelly Cloud tillater maks 1 forespørsel/sekund. H&T rapporterer uansett sjelden
// (batteridrevet), så vi cacher svaret en stund for å skåne API-et.
const CACHE_MS = 60 * 1000;
let cache = { at: 0, body: null };

const json = (statusCode, body, extraHeaders = {}) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', ...extraHeaders },
  body: JSON.stringify(body),
});

exports.handler = async (event) => {
  if (event.httpMethod !== 'GET') {
    return json(405, { error: 'Method not allowed' });
  }

  const host = (process.env.SHELLY_HOST || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const authKey = process.env.SHELLY_AUTH_KEY;
  const deviceId = process.env.SHELLY_DEVICE_ID;

  if (!host || !authKey || !deviceId) {
    return json(503, {
      error: 'Kjellersensor er ikke konfigurert (mangler SHELLY_HOST, SHELLY_AUTH_KEY eller SHELLY_DEVICE_ID).',
      configured: false,
    });
  }

  if (cache.body && Date.now() - cache.at < CACHE_MS) {
    return json(200, { ...cache.body, cached: true }, { 'Cache-Control': 'public, max-age=60' });
  }

  try {
    const url = `https://${host}/v2/devices/api/get?auth_key=${encodeURIComponent(authKey)}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ids: [deviceId],
        select: ['status'],
        pick: { status: ['temperature:0', 'humidity:0', 'devicepower:0', 'sys', '_updated'] },
      }),
    });

    if (!response.ok) {
      const text = await response.text();
      console.error('Shelly Cloud error', response.status, text);
      return json(502, { error: `Shelly Cloud svarte med ${response.status}` });
    }

    const devices = await response.json();
    const device = Array.isArray(devices) ? devices.find((d) => d.id === deviceId) || devices[0] : null;

    if (!device) {
      return json(404, { error: 'Fant ikke sensoren i Shelly Cloud. Sjekk SHELLY_DEVICE_ID.' });
    }

    const status = device.status || {};
    const temperature = status['temperature:0']?.tC ?? null;
    const humidity = status['humidity:0']?.rh ?? null;
    const battery = status['devicepower:0']?.battery?.percent ?? null;

    // Tidspunkt for siste måling: sys.unixtime fra enheten, ellers _updated fra skyen.
    let measuredAt = null;
    if (typeof status.sys?.unixtime === 'number') {
      measuredAt = new Date(status.sys.unixtime * 1000).toISOString();
    } else if (status._updated) {
      const parsed = new Date(status._updated.replace(' ', 'T') + 'Z');
      if (!isNaN(parsed.getTime())) measuredAt = parsed.toISOString();
    }

    const body = {
      configured: true,
      // H&T sover mellom målinger, så "online: 0" er normalt. Verdiene er siste kjente måling.
      online: device.online === 1,
      temperature,
      humidity,
      battery,
      measuredAt,
      fetchedAt: new Date().toISOString(),
    };

    cache = { at: Date.now(), body };
    return json(200, body, { 'Cache-Control': 'public, max-age=60' });
  } catch (error) {
    console.error('cellar-temperature failed', error);
    return json(500, { error: 'Kunne ikke hente data fra kjellersensoren.' });
  }
};
