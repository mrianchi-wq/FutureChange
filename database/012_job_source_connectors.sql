-- FutureChange Stage C: fixed-host public ATS source connector configuration.
CREATE TABLE job_source_connectors (
  source_key text PRIMARY KEY REFERENCES job_source_registry(source_key) ON UPDATE CASCADE ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('greenhouse','lever')),
  board_identifier text NOT NULL CHECK (board_identifier ~ '^[A-Za-z0-9_-]{2,100}$'),
  terms_url text NOT NULL CHECK (terms_url ~ '^https://'),
  last_ingested_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE job_source_connectors IS 'Owner-configured public Greenhouse and Lever board connectors. Requests are restricted to fixed provider hosts.';
