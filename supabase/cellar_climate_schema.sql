-- Historikk for kjellerklima (Shelly H&T i vinkjelleren)
-- Kjør dette i Supabase: SQL Editor -> New Query -> lim inn -> Run.
-- Fylles av Netlify-funksjonen cellar-climate-log (planlagt hvert 15. minutt).

CREATE TABLE IF NOT EXISTS cellar_climate_readings (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  measured_at TIMESTAMP WITH TIME ZONE NOT NULL UNIQUE, -- tidspunkt for målingen på sensoren
  temperature_c NUMERIC(5, 2),
  humidity_percent NUMERIC(5, 2),
  battery_percent SMALLINT,
  created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cellar_climate_measured_at
  ON cellar_climate_readings (measured_at DESC);

-- Row Level Security: ingen offentlig tilgang. Netlify-funksjonene bruker
-- service role-nøkkelen, som går forbi RLS, og appen leser via funksjonene.
ALTER TABLE cellar_climate_readings ENABLE ROW LEVEL SECURITY;
