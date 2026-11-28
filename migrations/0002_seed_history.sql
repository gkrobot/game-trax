-- Sample data for trying the app. Your own history is loaded separately and isn't stored in this repo.
-- (The filename is kept so databases that already ran this migration aren't changed.)
INSERT INTO players (id, name, created_at) VALUES
  ('sample-player-a', 'Player A', '2025-01-01T00:00:00Z'),
  ('sample-player-b', 'Player B', '2025-01-01T00:00:00Z');

INSERT INTO games (id, name, created_at) VALUES
  ('sample-card-game', 'Sample Card Game', '2025-01-01T00:00:00Z'),
  ('sample-board-game', 'Sample Board Game', '2025-01-01T00:00:00Z');

INSERT INTO results (id, played_on, game_id, winner_id, created_at) VALUES
  ('sample-1', '2025-01-10', 'sample-card-game', 'sample-player-a', '2025-01-01T00:00:00Z'),
  ('sample-2', '2025-01-10', 'sample-card-game', 'sample-player-b', '2025-01-01T00:00:00Z'),
  ('sample-3', '2025-01-10', 'sample-card-game', 'sample-player-a', '2025-01-01T00:00:00Z'),
  ('sample-4', '2025-02-03', 'sample-board-game', 'sample-player-b', '2025-01-01T00:00:00Z'),
  ('sample-5', '2025-02-03', 'sample-board-game', 'sample-player-b', '2025-01-01T00:00:00Z'),
  ('sample-6', '2025-02-17', 'sample-card-game', 'sample-player-a', '2025-01-01T00:00:00Z');
