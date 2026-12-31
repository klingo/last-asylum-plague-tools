-- The Territory Plan's data lives in the territory tables since 0008 (territory_changes, territory_protections, territory_scan, territory_tiles, territory_plan*,
-- territory_owners). Nothing reads or writes the old documents any more, so they go: the changes and protection rows, the snapshot, the plan state, and the
-- orphaned 'changes' document of an older design.
DELETE FROM documents WHERE tool IN ('territory', 'territory_change', 'territory_protect');
