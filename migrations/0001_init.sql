CREATE TABLE players (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX players_name_nocase ON players(name COLLATE NOCASE);

CREATE TABLE games (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX games_name_nocase ON games(name COLLATE NOCASE);

-- One row per game played: the date, the game, and who won.
CREATE TABLE results (
  id         TEXT PRIMARY KEY,
  played_on  TEXT NOT NULL,
  game_id    TEXT NOT NULL REFERENCES games(id),
  winner_id  TEXT NOT NULL REFERENCES players(id),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_results_game ON results(game_id);
CREATE INDEX idx_results_winner ON results(winner_id);
CREATE INDEX idx_results_date ON results(played_on);

-- One login per person. Each has its own password and TOTP secret.
CREATE TABLE accounts (
  username      TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  totp_secret   TEXT NOT NULL,
  last_counter  INTEGER NOT NULL DEFAULT -1,
  created_at    TEXT NOT NULL
);

-- A setup in progress, held until the authenticator code is confirmed.
CREATE TABLE setup_pending (
  username       TEXT PRIMARY KEY,
  password_hash  TEXT NOT NULL,
  totp_secret    TEXT NOT NULL,
  expires_at     INTEGER NOT NULL
);
