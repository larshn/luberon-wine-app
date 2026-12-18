// Siste temperatur/fuktighet fra kjellersensoren, for appen (CellarClimate-kortet).
// Shelly-nøkkelen ligger bare i Netlify og sendes aldri til nettleseren.
import { getCellarClimate, ShellyError } from '../lib/shelly.js';

const json = (statusCode, body, extraHeaders = {}) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', ...extraHeaders },
  body: JSON.stringify(body),
});

export const handler = async (event) => {
  if (event.httpMethod !== 'GET') {
    return json(405, { error: 'Method not allowed' });
  }

  try {
    const data = await getCellarClimate();
    return json(200, data, { 'Cache-Control': 'public, max-age=60' });
  } catch (error) {
    if (error instanceof ShellyError) {
      const body = { error: error.message };
      if (error.configured === false) body.configured = false;
      return json(error.statusCode, body);
    }
    console.error('cellar-temperature failed', error);
    return json(500, { error: 'Kunne ikke hente data fra kjellersensoren.' });
  }
};
