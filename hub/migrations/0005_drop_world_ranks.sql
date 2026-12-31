-- The world ranks were removed (the tracker's website routes their daily sweep read are blocked): drop what it saved, its job's state,
-- the home server's ranks and days, and every server's boards. Nothing reads them any more.
DELETE FROM documents WHERE tool IN ('ranks', 'world_ranks', 'world_rank_days', 'server_ranks');
