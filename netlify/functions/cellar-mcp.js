// MCP-server (Streamable HTTP, uten sesjoner) som lar Claude lese kjellerklimaet.
// Legges til i Claude som egendefinert kobling med adressen
//   https://<din-side>.netlify.app/mcp/<MCP_SECRET>
// Den hemmelige koden i adressen beskytter mot at andre bruker koblingen.
// Kun lesing: Claude kan ikke styre noe.
import crypto from 'node:crypto';
import { getCellarClimate, getClimateHistory, ShellyError, IDEAL } from '../lib/shelly.js';

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const SERVER_INFO = { name: 'luberon-kjeller', title: 'Kjellerklima (Luberon)', version: '1.1.0' };

const TOOLS = [
  {
    name: 'get_cellar_climate',
    title: 'Kjellerklima nå',
    description:
      'Henter siste måling fra temperatursensoren (Shelly H&T) i vinkjelleren: temperatur (°C), ' +
      'luftfuktighet (%), batteri (%) og når målingen ble gjort, pluss en vurdering mot ideelle ' +
      'lagringsforhold for vin. Sensoren går på batteri og rapporterer sjelden, så en måling som er ' +
      'opptil et par timer gammel er normalt. Bruk når brukeren spør om temperatur, fuktighet eller ' +
      'forholdene i kjelleren/vinkjelleren.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  },
  {
    name: 'get_cellar_climate_history',
    title: 'Kjellerklima – historikk',
    description:
      'Henter historikk for temperatur og luftfuktighet i vinkjelleren fra Shelly-skyen. Hvert punkt har ' +
      'min- og maks-temperatur (°C) og fuktighet (%) for et tidsintervall; tider er i kontoens tidssone ' +
      '(feltet timezone). Oppløsning: range=day gir ett punkt per 2. time, week og month ett per dag, ' +
      'year ett per måned. Alternativt from/to (ÅÅÅÅ-MM-DD, maks 366 dager) for en egen periode, med ' +
      'ett punkt per dag. Svaret har også en oppsummering med min/maks og antall punkter der temperaturen ' +
      `var utenfor idealet (${IDEAL.tempMin}–${IDEAL.tempMax} °C). Bruk når brukeren spør om utvikling over tid, ` +
      'stabilitet, eller hvordan forholdene har vært en bestemt periode.',
    inputSchema: {
      type: 'object',
      properties: {
        range: {
          type: 'string',
          enum: ['day', 'week', 'month', 'year'],
          description: 'Ferdig periode bakover fra nå. Standard: day. Ignoreres hvis from/to er satt.',
        },
        from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Startdato, ÅÅÅÅ-MM-DD (krever to).' },
        to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'Sluttdato, ÅÅÅÅ-MM-DD, inklusiv (krever from).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false, idempotentHint: true },
  },
];

const INSTRUCTIONS =
  'Denne koblingen gir lesetilgang til temperatur- og fuktighetssensoren i brukerens vinkjeller. ' +
  'Bruk get_cellar_climate for forholdene akkurat nå, og get_cellar_climate_history for utvikling ' +
  'over tid (siste døgn, uke, måned, år eller egne datoer).';

function assess(data) {
  const notes = [];
  const t = data.temperature;
  const h = data.humidity;
  if (t != null) {
    if (t < IDEAL.tempMin) notes.push(`Temperaturen er under idealet (${IDEAL.tempMin}–${IDEAL.tempMax} °C).`);
    else if (t > IDEAL.tempMax) notes.push(`Temperaturen er over idealet (${IDEAL.tempMin}–${IDEAL.tempMax} °C).`);
    else notes.push('Temperaturen er innenfor idealet for vinlagring.');
  }
  if (h != null) {
    if (h < IDEAL.humidityMin) notes.push(`Luftfuktigheten er lav (ideelt ${IDEAL.humidityMin}–${IDEAL.humidityMax} %); korker kan tørke ut.`);
    else if (h > IDEAL.humidityMax) notes.push(`Luftfuktigheten er høy (ideelt ${IDEAL.humidityMin}–${IDEAL.humidityMax} %); fare for mugg på etiketter.`);
    else notes.push('Luftfuktigheten er innenfor idealet.');
  }
  if (data.battery != null && data.battery < 20) notes.push(`Lavt batteri på sensoren (${data.battery} %).`);
  return notes;
}

const toolResult = (result) => ({
  content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
  structuredContent: result,
});

const toolError = (error) => {
  const message = error instanceof ShellyError ? error.message : 'Kunne ikke hente data fra kjellersensoren.';
  if (!(error instanceof ShellyError)) console.error('cellar-mcp tool failed', error);
  return { isError: true, content: [{ type: 'text', text: message }] };
};

async function callTool(name, args = {}) {
  if (name === 'get_cellar_climate_history') {
    try {
      const history = await getClimateHistory({ range: args.range, from: args.from, to: args.to });
      return toolResult({
        ...history,
        ideal: {
          temperature_c: [IDEAL.tempMin, IDEAL.tempMax],
          humidity_percent: [IDEAL.humidityMin, IDEAL.humidityMax],
        },
      });
    } catch (error) {
      return toolError(error);
    }
  }
  if (name !== 'get_cellar_climate') {
    return { isError: true, content: [{ type: 'text', text: `Ukjent verktøy: ${name}` }] };
  }
  try {
    const data = await getCellarClimate();
    const ageMinutes = data.measuredAt
      ? Math.round((Date.now() - new Date(data.measuredAt).getTime()) / 60000)
      : null;
    const result = {
      temperature_c: data.temperature,
      humidity_percent: data.humidity,
      battery_percent: data.battery,
      measured_at: data.measuredAt,
      minutes_since_measurement: ageMinutes,
      ideal: {
        temperature_c: [IDEAL.tempMin, IDEAL.tempMax],
        humidity_percent: [IDEAL.humidityMin, IDEAL.humidityMax],
      },
      assessment: assess(data),
    };
    return toolResult(result);
  } catch (error) {
    return toolError(error);
  }
}

async function handleMessage(msg) {
  const { id, method, params } = msg || {};
  const isNotification = id === undefined || id === null;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

  if (!msg || msg.jsonrpc !== '2.0' || typeof method !== 'string') {
    // Svar på klientens svar (uten method) ignoreres; ellers ugyldig forespørsel.
    return msg && msg.jsonrpc === '2.0' && !method ? null : fail(-32600, 'Invalid Request');
  }

  if (isNotification) return null; // f.eks. notifications/initialized

  switch (method) {
    case 'initialize': {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0];
      return reply({
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call':
      return reply(await callTool(params?.name, params?.arguments || {}));
    default:
      return fail(-32601, `Method not found: ${method}`);
  }
}

function tokenFromPath(path) {
  // /mcp/<token> (via redirect) eller /.netlify/functions/cellar-mcp/<token>
  const parts = (path || '').split('/').filter(Boolean);
  return parts[parts.length - 1] || '';
}

function isAuthorized(event) {
  const secret = process.env.MCP_SECRET;
  if (!secret || secret.length < 16) return false;
  const given = tokenFromPath(event.path);
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const handler = async (event) => {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };

  if (!isAuthorized(event)) {
    return { statusCode: 404, headers, body: JSON.stringify({ error: 'Not found' }) };
  }

  if (event.httpMethod === 'GET' || event.httpMethod === 'DELETE') {
    // Ingen server-initierte strømmer eller sesjoner.
    return { statusCode: 405, headers: { ...headers, Allow: 'POST' }, body: '' };
  }
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, headers: { ...headers, Allow: 'POST' }, body: '' };
  }

  let payload;
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body;
    payload = JSON.parse(raw || '');
  } catch {
    return {
      statusCode: 400,
      headers,
      body: JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }),
    };
  }

  const messages = Array.isArray(payload) ? payload : [payload];
  const responses = (await Promise.all(messages.map(handleMessage))).filter(Boolean);

  if (responses.length === 0) {
    return { statusCode: 202, headers, body: '' };
  }
  return {
    statusCode: 200,
    headers,
    body: JSON.stringify(Array.isArray(payload) ? responses : responses[0]),
  };
};
