/**
 * When the Worker starts a map scan by itself (pure, no I/O: index.js does the calls and keeps the documents).
 *
 * A scan is started for the servers somebody has a map page open on (`watched`: the page polls `GET /api/map/update` while its tab is
 * visible, and every poll marks its server as watched for `WATCH_MS`); nobody watching, nothing is scanned (the one standing watcher is Player Watch: while it is switched on, `scanForWatch` counts the home server as watched). Two rules decide the time:
 *  - the kingdom: it can be scanned only `KINGDOM_GAP_MS` (10 minutes) after its last scan by anybody (`kingdomLeftMs`, from the kept views' scan
 *    times and the server's own state);
 *  - the key: one scan every `KEY_GAP_MS` (10 minutes) across all servers, per Pro key (`slots`: when each key may start its next). With several
 *    keys the scans can follow each other `KEY_GAP_MS / keys` apart, never closer than the kingdom's 10 minutes (`intervalMs`), so a second key adds nothing for one kingdom.
 * Our own server (the home pages) is scanned from the first visit; a caravan or raid server (the Pumpkin Caravans and Alliance Duel Raid pages) waits for a first manual scan (`ARM_MS`).
 * Among the servers that can be scanned now the home server goes first (it is what Thieves, Visitors and the Plunder Watch show), but a server whose
 * map is older than home's goes before it, so a watcher of a caravan server isn't starved while home is watched too (`pickScan`).
 */
import { KEY_GAP_MS, KINGDOM_GAP_MS } from '../../../public/shell/game-time.js';
import { listedKeys } from '../../tracker/keys.js';

/** A server counts as watched this long after its page's last poll (the idle poll is every 30 seconds). */
export const WATCH_MS = 90_000;
/** The presence is written at most this often per server: every other poll of the idle page, and well inside `WATCH_MS`. */
export const WATCH_WRITE_MS = 45_000;
/**
 * A caravan server is only scanned by itself after somebody with the action password has started a scan of it by hand (`armed`); that lasts as long as the page
 * keeps polling with `auto=1` (a tab that was hidden for a while may come back to it), at most this long after its last poll. Our own server needs no arming.
 */
export const ARM_MS = 1_800_000;

/** The keys that may start scans: those of `MAP_KEYS` (`"0,1"`, the keys with a Pro membership; all keys where unset) that haven't answered `pro_required` today. */
export function usableKeys(count, mapKeys, notPro, day) {
    const listed = listedKeys(mapKeys);
    const out = notPro?.day === day ? notPro.keys : [];
    return Array.from({ length: count }, (_, index) => index).filter((index) => (listed ? listed.includes(index) : true) && !out.includes(index));
}

/** The time between two scans the keys allow: the key's gap shared by `keys` keys, at least the kingdom's. Without a usable key, the key's gap. */
export const intervalMs = (keys) => (keys > 0 ? Math.max(KINGDOM_GAP_MS, Math.round(KEY_GAP_MS / keys)) : KEY_GAP_MS);

/** The key whose slot comes first, `{ key, at }` (`at` in ms, 0 where it has never started a scan), or null without a usable key. `nextAt` maps a key's index to its slot. */
export function firstSlot(keys, nextAt) {
    let best = null;
    for (const key of keys) {
        const at = nextAt?.[key] ?? 0;
        if (best === null || at < best.at) best = { key, at };
    }
    return best;
}

/**
 * How long (ms) the tracker still refuses a scan of the kingdom because it was scanned less than `KINGDOM_GAP_MS` ago, by anybody, as far as the kept
 * views know: their `scanAt` on the tracker's clock, which runs on from `serverMs` since `fetchedAt`. 0 where they say nothing.
 */
export function kingdomLeftMs(views, nowMs) {
    let left = 0;
    for (const { body, fetchedAt } of views) {
        if (body?.scanAt == null) continue;
        left = Math.max(left, body.scanAt + KINGDOM_GAP_MS - (body.serverMs + (nowMs - fetchedAt)));
    }
    return Math.max(0, left);
}

/** The newest scan time of the kept views (the tracker's clock, ms), 0 where none is known. */
export const lastScanOf = (views) => views.reduce((newest, { body }) => Math.max(newest, body?.scanAt ?? 0), 0);

/**
 * Which server's scan to start now, or null. `servers` is `{ [kid]: { watched, busy, readyAt, lastScan } }` (`readyAt`: when the kingdom may be
 * scanned, ms; `busy`: a scan of it is going), `home` our own server, `slotAt` when a key may start a scan (ms). Nothing before the slot, and only watched servers
 * that are not busy and whose kingdom is ready. Of those the home server, unless another one's last scan is older than its.
 */
export function pickScan({ servers, home, slotAt, nowMs }) {
    if (slotAt === null || slotAt > nowMs) return null;
    const due = Object.entries(servers)
        .filter(([, info]) => info.watched && !info.busy && info.readyAt <= nowMs)
        .map(([kid, info]) => ({ kid: Number(kid), lastScan: info.lastScan }));
    if (!due.length) return null;
    due.sort((a, b) => a.lastScan - b.lastScan || (b.kid === home) - (a.kid === home));
    return due[0].kid;
}

/**
 * What the countdown of server `kid` shows (assuming it stays watched): `nextAutoAt` (ms) when the Worker starts its next scan, `keyReadyAt` when a key
 * may start one, `intervalMs`, `behindHome` where home, due no later, goes first so this server is one slot later, and `manual` (as the caller says) where it
 * waits for a first manual scan. `nextAutoAt` is null while a scan of it is going, no key may scan, or it is manual.
 */
export function planFor({ kid, servers, home, slot, keys, nowMs, manual = false }) {
    const slotAt = slot ? slot.at : null;
    const info = servers[kid];
    const plan = { nextAutoAt: null, keyReadyAt: slotAt, intervalMs: intervalMs(keys), behindHome: false, manual };
    if (manual || slotAt === null || !info || info.busy) return plan;
    let at = Math.max(info.readyAt, slotAt, nowMs);
    const other = servers[home];
    if (kid !== home && other?.watched && !other.busy && Math.max(other.readyAt, slotAt, nowMs) <= at && other.lastScan <= info.lastScan) {
        plan.behindHome = true;
        at += plan.intervalMs;
    }
    return { ...plan, nextAutoAt: at };
}
