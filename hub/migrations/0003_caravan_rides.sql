-- Caravan Rides (src/tools/caravan-rides/): our alliance's caravan trips as the tracker's history route lists them, kept for good (the tracker
-- keeps 30 days). A trip is its id (`<alliance id>_<departure in ms>`); a player is always their uid (the tracker's `player_id`), the name is only
-- what they were called at that trip.
CREATE TABLE caravan_rides (
    id TEXT PRIMARY KEY,
    alliance_id INTEGER NOT NULL,
    server INTEGER,
    type TEXT NOT NULL, -- 'golden' or 'regular'
    departed_at INTEGER NOT NULL, -- Unix seconds
    arrives_at INTEGER,
    passenger_count INTEGER,
    times_plundered INTEGER,
    guard_power INTEGER, -- the sum of the guard squads' power (guard_squad_power), null where the trip has none
    updated_at REAL, -- the tracker's: plunders after it aren't in the row yet, a later read replaces them
    json TEXT NOT NULL -- what the columns don't hold: the guard squads' power one by one and the plunders (src/tools/caravan-rides/caravan-rides.js)
);
CREATE INDEX caravan_rides_departed ON caravan_rides (departed_at);

-- Everybody on a trip: the coachman, the guest (`vip` or `guard`) and the passengers (a wagon number each). `departed_at` is copied from the trip so that the
-- statistics read this table alone.
CREATE TABLE caravan_riders (
    ride_id TEXT NOT NULL,
    uid INTEGER NOT NULL,
    role TEXT NOT NULL, -- 'coachman', 'vip', 'guard' or 'passenger'
    wagon INTEGER,
    name TEXT NOT NULL,
    level INTEGER,
    power INTEGER,
    departed_at INTEGER NOT NULL,
    PRIMARY KEY (ride_id, role, uid)
);
CREATE INDEX caravan_riders_role ON caravan_riders (role, uid);
