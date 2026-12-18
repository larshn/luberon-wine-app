// Felles kode for å hente kjellerklima fra Shelly H&T (Gen3) via Shelly Cloud API v2.
// Brukes av både cellar-temperature (appen) og cellar-mcp (Claude-koblingen).
// Krever SHELLY_HOST, SHELLY_AUTH_KEY og SHELLY_DEVICE_ID som miljøvariabler i Netlify.

// Gode lagringsforhold for vin
export const IDEAL = { tempMin: 10, tempMax: 15, humidityMin: 50, humidityMax: 80 };

// Shelly Cloud tillater maks 1 forespørsel/sekund, og H&T rapporterer sjelden.
const CACHE_MS = 60 * 1000;
let cache = { at: 0, data: null };

export class ShellyError extends Error {
  constructor(message, statusCode, extra = {}) {
    super(message);
    this.statusCode = statusCode;
    Object.assign(this, extra);
  }
}

function getConfig() {
  const host = (process.env.SHELLY_HOST || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');
  const authKey = process.env.SHELLY_AUTH_KEY;
  const deviceId = process.env.SHELLY_DEVICE_ID;
  if (!host || !authKey || !deviceId) return null;
  return { host, authKey, deviceId };
}

export async function getCellarClimate() {
  const config = getConfig();
  if (!config) {
    throw new ShellyError(
      'Kjellersensor er ikke konfigurert (mangler SHELLY_HOST, SHELLY_AUTH_KEY eller SHELLY_DEVICE_ID).',
      503,
      { configured: false }
    );
  }

  if (cache.data && Date.now() - cache.at < CACHE_MS) {
    return { ...cache.data, cached: true };
  }

  const url = `https://${config.host}/v2/devices/api/get?auth_key=${encodeURIComponent(config.authKey)}`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ids: [config.deviceId],
      select: ['status'],
      pick: { status: ['temperature:0', 'humidity:0', 'devicepower:0', 'sys', '_updated'] },
    }),
  });

  if (!response.ok) {
    const text = await response.text();
    console.error('Shelly Cloud error', response.status, text);
    throw new ShellyError(`Shelly Cloud svarte med ${response.status}`, 502);
  }

  const devices = await response.json();
  const device = Array.isArray(devices)
    ? devices.find((d) => d.id === config.deviceId) || devices[0]
    : null;
  if (!device) {
    throw new ShellyError('Fant ikke sensoren i Shelly Cloud. Sjekk SHELLY_DEVICE_ID.', 404);
  }

  const status = device.status || {};

  // Tidspunkt for siste måling: sys.unixtime fra enheten, ellers _updated fra skyen.
  let measuredAt = null;
  if (typeof status.sys?.unixtime === 'number') {
    measuredAt = new Date(status.sys.unixtime * 1000).toISOString();
  } else if (status._updated) {
    const parsed = new Date(status._updated.replace(' ', 'T') + 'Z');
    if (!isNaN(parsed.getTime())) measuredAt = parsed.toISOString();
  }

  const data = {
    configured: true,
    // H&T sover mellom målinger, så "online: false" er normalt. Verdiene er siste kjente måling.
    online: device.online === 1,
    temperature: status['temperature:0']?.tC ?? null,
    humidity: status['humidity:0']?.rh ?? null,
    battery: status['devicepower:0']?.battery?.percent ?? null,
    measuredAt,
    fetchedAt: new Date().toISOString(),
  };

  cache = { at: Date.now(), data };
  return data;
}
