-- Swoop persistent storage (PostgreSQL). The server also creates this automatically on startup.
CREATE TABLE IF NOT EXISTS rooms (
  code       CHAR(6) PRIMARY KEY,
  data       JSONB NOT NULL,          -- full authoritative room + game state
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rooms_updated_at_idx ON rooms (updated_at);
