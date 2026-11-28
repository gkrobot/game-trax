-- Usernames allowed to set up a login. Add rows in the database Console, for example:
--   INSERT INTO allowed_usernames (username) VALUES ('your-username');
-- Each username can set up its account once.
CREATE TABLE allowed_usernames (
  username TEXT PRIMARY KEY
);
