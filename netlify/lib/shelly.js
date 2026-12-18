// Felles kode for å hente kjellerklima (nå og historikk) fra Shelly H&T (Gen3) via Shelly Cloud.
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

// ---------------------------------------------------------------------------
// Historikk
// Shelly Cloud har ikke et dokumentert historikk-API. Dette bruker endepunktet
// Shelly-appen selv bruker til grafene sine (/statistics/sensor/values). Det er
// udokumentert og kan endres av Shelly uten varsel.
// Tider kommer i kontoens tidssone (oppgitt i svaret, f.eks. Europe/Paris).
// ---------------------------------------------------------------------------

export const HISTORY_RANGES = ['day', 'week', 'month', 'year'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_CUSTOM_DAYS = 366;

const round1 = (n) => (n == null ? null : Math.round(n * 10) / 10);

export async function getClimateHistory({ range, from, to } = {}) {
  const config = getConfig();
  if (!config) {
    throw new ShellyError(
      'Kjellersensor er ikke konfigurert (mangler SHELLY_HOST, SHELLY_AUTH_KEY eller SHELLY_DEVICE_ID).',
      503,
      { configured: false }
    );
  }

  const params = new URLSearchParams({ id: config.deviceId, channel: '0', auth_key: config.authKey });
  let label;

  if (from || to) {
    if (!DATE_RE.test(from || '') || !DATE_RE.test(to || '')) {
      throw new ShellyError('from og to må begge oppgis som datoer på formen ÅÅÅÅ-MM-DD.', 400);
    }
    const days = (Date.parse(to) - Date.parse(from)) / 86400000;
    if (isNaN(days) || days < 0) throw new ShellyError('to må være samme dag som eller etter from.', 400);
    if (days > MAX_CUSTOM_DAYS) throw new ShellyError(`Perioden kan være maks ${MAX_CUSTOM_DAYS} dager.`, 400);
    params.set('date_range', 'custom');
    params.set('date_from', `${from} 00:00:00`);
    params.set('date_to', `${to} 23:59:59`);
    label = `${from} til ${to}`;
  } else {
    const r = HISTORY_RANGES.includes(range) ? range : 'day';
    params.set('date_range', r);
    label = { day: 'siste døgn', week: 'siste 7 dager', month: 'siste 30 dager', year: 'siste 12 måneder' }[r];
  }

  const response = await fetch(`https://${config.host}/statistics/sensor/values?${params}`);
  const body = await response.json().catch(() => null);
  if (!response.ok || !body?.isok) {
    console.error('Shelly history error', response.status, JSON.stringify(body?.errors || body?.data || null));
    throw new ShellyError(`Shelly Cloud ga ingen historikk (status ${response.status}).`, 502);
  }

  const history = Array.isArray(body.data?.history) ? body.data.history : [];
  const points = history
    .filter((p) => p.available)
    .map((p) => ({
      time: p.datetime,
      temp_min_c: round1(p.min_temperature),
      temp_max_c: round1(p.max_temperature),
      humidity_percent: round1(p.humidity),
    }));

  const temps = points.flatMap((p) => [p.temp_min_c, p.temp_max_c]).filter((v) => v != null);
  const hums = points.map((p) => p.humidity_percent).filter((v) => v != null);
  const outsideIdeal = points.filter(
    (p) => (p.temp_max_c != null && p.temp_max_c > IDEAL.tempMax) || (p.temp_min_c != null && p.temp_min_c < IDEAL.tempMin)
  ).length;

  return {
    period: label,
    timezone: body.data?.timezone || null,
    interval: body.data?.history_interval || null,
    points_total: history.length,
    points_with_data: points.length,
    summary: {
      temperature_c: temps.length ? { min: Math.min(...temps), max: Math.max(...temps) } : null,
      humidity_percent: hums.length
        ? {
            min: Math.min(...hums),
            max: Math.max(...hums),
            avg: round1(hums.reduce((a, b) => a + b, 0) / hums.length),
          }
        : null,
      points_with_temperature_outside_ideal: outsideIdeal,
    },
    points,
  };
}
