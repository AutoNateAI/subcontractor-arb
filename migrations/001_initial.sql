CREATE TABLE awards (
  award_key text PRIMARY KEY,
  recipient_key text NOT NULL,
  piid text NOT NULL,
  recipient_uei text,
  recipient_name text NOT NULL,
  city text,
  region text,
  country text,
  award_date date NOT NULL,
  latest_action_date date,
  performance_end date,
  naics text NOT NULL,
  reported_naics text NOT NULL,
  psc text,
  psc_description text,
  agency text,
  description text,
  obligated numeric,
  potential_value numeric,
  work_type text NOT NULL CHECK (
    work_type IN ('engineering', 'purchase', 'review')
  )
);
CREATE INDEX awards_date_naics ON awards (award_date, naics);
CREATE INDEX awards_recipient_date ON awards (recipient_key, award_date DESC);

CREATE TABLE sam_entities (
  uei text PRIMARY KEY,
  legal_name text NOT NULL,
  start_date date,
  registration_date date,
  incorporation_region text,
  snapshot_date date NOT NULL
);

CREATE TABLE formations (
  uei text PRIMARY KEY,
  formation_date date NOT NULL,
  registry_url text NOT NULL
);

CREATE TABLE award_imports (
  calendar_year integer PRIMARY KEY,
  through_date date NOT NULL,
  row_count integer NOT NULL,
  source_file text NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sam_imports (
  snapshot_date date PRIMARY KEY,
  row_count integer NOT NULL,
  imported_at timestamptz NOT NULL DEFAULT now()
);
