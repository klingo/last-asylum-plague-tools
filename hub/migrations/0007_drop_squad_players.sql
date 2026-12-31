-- The squad ranking's history lives in the squad tables since 0006 (squad_members, squad_names, squad_days, squad_readings). Nothing reads or writes the
-- old per-player documents any more, so they go. The squad job's own state ('squads' / 'job' and 'meta') stays.
DELETE FROM documents WHERE tool = 'squad_players';
