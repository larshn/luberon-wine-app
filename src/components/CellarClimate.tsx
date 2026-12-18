import { useEffect, useState } from 'react';

interface ClimateData {
  configured: boolean;
  online: boolean;
  temperature: number | null;
  humidity: number | null;
  battery: number | null;
  measuredAt: string | null;
}

// Gode lagringsforhold for vin
const TEMP_MIN = 10;
const TEMP_MAX = 15;
const HUMIDITY_MIN = 50;
const HUMIDITY_MAX = 80;
const REFRESH_MS = 5 * 60 * 1000;

function timeAgo(iso: string | null): string {
  if (!iso) return 'ukjent tidspunkt';
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (minutes < 1) return 'akkurat nå';
  if (minutes < 60) return `${minutes} min siden`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} t siden`;
  return new Date(iso).toLocaleString('nb-NO', { dateStyle: 'short', timeStyle: 'short' });
}

function tempStatus(t: number): { label: string; color: string } {
  if (t < TEMP_MIN) return { label: 'For kaldt', color: '#2563eb' };
  if (t > TEMP_MAX) return { label: 'For varmt', color: '#b91c1c' };
  return { label: 'Perfekt for vin', color: '#15803d' };
}

export default function CellarClimate() {
  const [data, setData] = useState<ClimateData | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const res = await fetch('/.netlify/functions/cellar-temperature');
        const body = await res.json();
        if (cancelled) return;
        if (!res.ok) {
          // Ikke konfigurert ennå: skjul kortet helt i stedet for å vise feil.
          if (body.configured === false) {
            setData(null);
            setError('');
          } else {
            setError(body.error || 'Kunne ikke hente kjellertemperatur');
          }
        } else {
          setData(body);
          setError('');
        }
      } catch {
        if (!cancelled) setError('Kunne ikke hente kjellertemperatur');
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    const interval = setInterval(load, REFRESH_MS);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  if (loading) return null;
  if (!data && !error) return null;

  const cardStyle: React.CSSProperties = {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '1.5rem',
    padding: '1rem 1.25rem',
    margin: '0 0 1.5rem',
    borderRadius: '12px',
    background: '#faf7f2',
    border: '1px solid #e8dfd0',
  };

  if (error) {
    return (
      <div style={{ ...cardStyle, color: '#991b1b', fontSize: '0.9rem' }}>
        🌡️ {error}
      </div>
    );
  }

  const status = data!.temperature != null ? tempStatus(data!.temperature) : null;
  const humidityOk =
    data!.humidity != null && data!.humidity >= HUMIDITY_MIN && data!.humidity <= HUMIDITY_MAX;

  return (
    <div style={cardStyle}>
      <div>
        <div style={{ fontSize: '0.8rem', color: '#666', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
          Kjelleren nå
        </div>
        <div style={{ fontSize: '2rem', fontWeight: 700, color: '#722f37', lineHeight: 1.1 }}>
          {data!.temperature != null ? `${data!.temperature.toFixed(1)} °C` : '–'}
        </div>
        {status && (
          <div style={{ fontSize: '0.85rem', fontWeight: 600, color: status.color }}>{status.label}</div>
        )}
      </div>

      <div>
        <div style={{ fontSize: '0.8rem', color: '#666' }}>Luftfuktighet</div>
        <div style={{ fontSize: '1.4rem', fontWeight: 600, color: humidityOk ? '#333' : '#b45309' }}>
          {data!.humidity != null ? `${Math.round(data!.humidity)} %` : '–'}
        </div>
      </div>

      <div style={{ marginLeft: 'auto', fontSize: '0.8rem', color: '#666', textAlign: 'right' }}>
        <div>Målt {timeAgo(data!.measuredAt)}</div>
        {data!.battery != null && (
          <div style={{ color: data!.battery < 20 ? '#b91c1c' : '#666' }}>🔋 {data!.battery} %</div>
        )}
        <div>Ideelt: {TEMP_MIN}–{TEMP_MAX} °C</div>
      </div>
    </div>
  );
}
