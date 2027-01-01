// What the Blazing Furnace page keeps in localStorage (pure: the storage is handed in). One state object:
// `{ mines, reduction, level, ore, coal, coalRate, workshop, ironWorkshop, pass, skin, exchange, amountsAt }`: the five mine levels, the cost
// reduction (percent), the Furnace level, the Iron Ore and Charcoal on hand and the Charcoal per hour of
// the strongholds, whether the Alliance Charcoal Workshop adds its Charcoal, whether the Alliance Iron Mine Workshop adds its Iron Ore, the three options, and the moment (ms since the epoch) the Iron Ore or Charcoal was last typed (the amounts are
// counted from there). Every entry is a key of its own, written as text; one that is missing or damaged falls back to its default.
import { parseAmount, parseFurnaceLevel, parseMines, parsePercent } from './calc.js';

export const KEYS = {
    mines: 'furnace_mines',
    reduction: 'furnace_reduction',
    level: 'furnace_level',
    ore: 'furnace_ore',
    coal: 'furnace_coal',
    coalRate: 'furnace_coal_rate',
    workshop: 'furnace_workshop',
    ironWorkshop: 'furnace_iron_workshop',
    pass: 'furnace_pass',
    skin: 'furnace_skin',
    exchange: 'furnace_exchange',
    amountsAt: 'furnace_amounts_at',
};
const LEGACY_KEYS = ['furnace_last', 'furnace_bonus']; // the old Calculate button's snapshot (dropped, the amounts are typed again once) and the extra production switch (gone)

/** The state saved in `storage`; `now` is the moment of the amounts where none was saved, and a saved moment is never later than it. */
export function loadState(storage, now) {
    for (const key of LEGACY_KEYS) storage.removeItem(key);
    const read = (key) => storage.getItem(key);
    const amount = (key) => parseAmount(read(key) ?? '') ?? 0;
    const at = Number(read(KEYS.amountsAt));
    return {
        mines: parseMines(read(KEYS.mines)),
        reduction: parsePercent(read(KEYS.reduction) ?? '') ?? 0,
        level: parseFurnaceLevel(read(KEYS.level)),
        ore: amount(KEYS.ore),
        coal: amount(KEYS.coal),
        coalRate: amount(KEYS.coalRate),
        workshop: read(KEYS.workshop) === '1',
        ironWorkshop: read(KEYS.ironWorkshop) === '1',
        pass: read(KEYS.pass) === '1',
        skin: read(KEYS.skin) === '1',
        exchange: read(KEYS.exchange) === '1',
        amountsAt: Number.isFinite(at) && at > 0 ? Math.min(at, now) : now,
    };
}

/** Writes the whole state. */
export function saveState(storage, state) {
    const flag = (on) => (on ? '1' : '0');
    storage.setItem(KEYS.mines, JSON.stringify(state.mines));
    storage.setItem(KEYS.reduction, String(state.reduction));
    storage.setItem(KEYS.level, String(state.level));
    storage.setItem(KEYS.ore, String(state.ore));
    storage.setItem(KEYS.coal, String(state.coal));
    storage.setItem(KEYS.coalRate, String(state.coalRate));
    storage.setItem(KEYS.workshop, flag(state.workshop));
    storage.setItem(KEYS.ironWorkshop, flag(state.ironWorkshop));
    storage.setItem(KEYS.pass, flag(state.pass));
    storage.setItem(KEYS.skin, flag(state.skin));
    storage.setItem(KEYS.exchange, flag(state.exchange));
    storage.setItem(KEYS.amountsAt, String(state.amountsAt));
}
