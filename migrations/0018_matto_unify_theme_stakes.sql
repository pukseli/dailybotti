-- Make every theme's stakes use one stat: winners get +1 and last place gets -1 in the
-- theme's win_stat. lose_stat is set to win_stat; win_stat does not change.
--
-- Rollback: the old values are kept in matto_theme_stakes_backup. To restore them, run:
--   UPDATE matto_themes SET lose_stat = (SELECT b.lose_stat FROM matto_theme_stakes_backup b WHERE b.theme_id = matto_themes.id)
--   WHERE id IN (SELECT theme_id FROM matto_theme_stakes_backup);
-- Character stat changes from contests played after this migration are not undone by that.

CREATE TABLE IF NOT EXISTS matto_theme_stakes_backup (
  theme_id INTEGER PRIMARY KEY REFERENCES matto_themes(id),
  win_stat TEXT NOT NULL,
  lose_stat TEXT NOT NULL,
  backed_up_at TEXT NOT NULL
);

INSERT OR IGNORE INTO matto_theme_stakes_backup (theme_id, win_stat, lose_stat, backed_up_at)
SELECT id, win_stat, lose_stat, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM matto_themes;

UPDATE matto_themes SET lose_stat = win_stat WHERE lose_stat <> win_stat;
