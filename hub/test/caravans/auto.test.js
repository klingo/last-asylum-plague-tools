import assert from 'node:assert/strict';
import { test } from 'node:test';
import { KEY_GAP_MS, KINGDOM_GAP_MS } from '../../public/caravans/servers.js';
import { firstSlot, intervalMs, kingdomLeftMs, lastScanOf, pickScan, planFor, usableKeys } from '../../src/tools/caravans/auto.js';

const NOW = 1_800_000_000_000;
const HOME = 127;
/** A watched server whose kingdom may be scanned at `readyAt` and was last scanned at `lastScan`. */
const server = (readyAt = 0, lastScan = 0, extra = {}) => ({ watched: true, busy: false, readyAt, lastScan, ...extra });

test('the keys that may scan: all, or those of MAP_KEYS, less the ones that had no Pro today', () => {
    assert.deepEqual(usableKeys(3, undefined, null, '2026-12-14'), [0, 1, 2]);
    assert.deepEqual(usableKeys(3, '0, 2', null, '2026-12-14'), [0, 2]);
    assert.deepEqual(usableKeys(3, '', { day: '2026-12-14', keys: [1] }, '2026-12-14'), [0, 2]);
    assert.deepEqual(usableKeys(3, undefined, { day: '2026-12-13', keys: [1] }, '2026-12-14'), [0, 1, 2]); // yesterday's is forgotten
    assert.deepEqual(usableKeys(0, undefined, null, '2026-12-14'), []);
});

test('more keys do not shorten the interval: the kingdom\'s ten minutes are the floor, as long as a key\'s own gap', () => {
    assert.deepEqual([0, 1, 2, 3, 5].map(intervalMs), [KEY_GAP_MS, KEY_GAP_MS, KINGDOM_GAP_MS, KINGDOM_GAP_MS, KINGDOM_GAP_MS]);
    assert.equal(KEY_GAP_MS, 600_000);
    assert.equal(KINGDOM_GAP_MS, 600_000);
});

test('the first slot is the key that may scan soonest; a key that never scanned is free', () => {
    assert.deepEqual(firstSlot([0, 1], { 0: NOW + 1000, 1: NOW + 500 }), { key: 1, at: NOW + 500 });
    assert.deepEqual(firstSlot([0, 1], { 0: NOW + 1000 }), { key: 1, at: 0 });
    assert.equal(firstSlot([], {}), null);
});

test('the kingdom is free ten minutes after its newest scan, by the map clock, which runs on since the view was read', () => {
    const view = { body: { scanAt: NOW - 120_000, serverMs: NOW }, fetchedAt: NOW }; // scanned two minutes before it was read
    assert.equal(kingdomLeftMs([view], NOW), 480_000);
    assert.equal(kingdomLeftMs([view], NOW + 60_000), 420_000);
    assert.equal(kingdomLeftMs([view], NOW + 700_000), 0); // over
    assert.equal(kingdomLeftMs([{ body: { scanAt: null }, fetchedAt: NOW }], NOW), 0);
    assert.equal(kingdomLeftMs([], NOW), 0);
    assert.equal(lastScanOf([view, { body: { scanAt: NOW - 1000 }, fetchedAt: NOW }, { body: {}, fetchedAt: NOW }]), NOW - 1000);
    assert.equal(lastScanOf([]), 0);
});

test('nothing is scanned before the slot, for a server nobody watches, a busy one, or one whose kingdom is not ready', () => {
    const servers = { [HOME]: server(0, NOW - 700_000) };
    assert.equal(pickScan({ servers, home: HOME, slotAt: NOW + 1, nowMs: NOW }), null);
    assert.equal(pickScan({ servers, home: HOME, slotAt: null, nowMs: NOW }), null);
    assert.equal(pickScan({ servers: { [HOME]: server(NOW + 1) }, home: HOME, slotAt: 0, nowMs: NOW }), null);
    assert.equal(pickScan({ servers: { [HOME]: server(0, 0, { busy: true }) }, home: HOME, slotAt: 0, nowMs: NOW }), null);
    assert.equal(pickScan({ servers: { [HOME]: server(0, 0, { watched: false }) }, home: HOME, slotAt: 0, nowMs: NOW }), null);
    assert.equal(pickScan({ servers: {}, home: HOME, slotAt: 0, nowMs: NOW }), null);
    assert.equal(pickScan({ servers, home: HOME, slotAt: NOW, nowMs: NOW }), HOME);
});

test('home goes first, but a server whose map is older than home\'s goes before it, so both are kept up in turn', () => {
    const both = (homeScan, otherScan) => ({ [HOME]: server(0, homeScan), 118: server(0, otherScan) });
    assert.equal(pickScan({ servers: both(NOW - 100_000, NOW - 100_000), home: HOME, slotAt: 0, nowMs: NOW }), HOME); // a tie: home
    assert.equal(pickScan({ servers: both(NOW - 100_000, NOW - 900_000), home: HOME, slotAt: 0, nowMs: NOW }), 118); // the other one waited longer
    assert.equal(pickScan({ servers: both(NOW - 900_000, NOW - 100_000), home: HOME, slotAt: 0, nowMs: NOW }), HOME);
    assert.equal(pickScan({ servers: both(0, 0), home: HOME, slotAt: 0, nowMs: NOW }), HOME); // nothing known of either (a first visit): home
    const later = { [HOME]: server(NOW + 60_000, NOW - 100_000), 118: server(0, NOW - 100_000) };
    assert.equal(pickScan({ servers: later, home: HOME, slotAt: 0, nowMs: NOW }), 118); // home is not ready yet
});

test('the plan of a server: when its next scan starts, the keys\' slot, and that home goes first', () => {
    const slot = { key: 0, at: NOW + 120_000 };
    const alone = planFor({ kid: HOME, servers: { [HOME]: server(NOW + 30_000) }, home: HOME, slot, keys: 1, nowMs: NOW });
    assert.deepEqual(alone, { nextAutoAt: NOW + 120_000, keyReadyAt: NOW + 120_000, intervalMs: KEY_GAP_MS, behindHome: false, manual: false }); // the later of the kingdom and the slot
    const kingdom = planFor({ kid: HOME, servers: { [HOME]: server(NOW + 200_000) }, home: HOME, slot, keys: 2, nowMs: NOW });
    assert.deepEqual([kingdom.nextAutoAt, kingdom.intervalMs], [NOW + 200_000, KINGDOM_GAP_MS]);
    const ready = planFor({ kid: HOME, servers: { [HOME]: server() }, home: HOME, slot: { key: 0, at: 0 }, keys: 1, nowMs: NOW });
    assert.equal(ready.nextAutoAt, NOW); // now
    const busy = planFor({ kid: HOME, servers: { [HOME]: server(0, 0, { busy: true }) }, home: HOME, slot, keys: 1, nowMs: NOW });
    assert.equal(busy.nextAutoAt, null); // a scan is going
    const none = planFor({ kid: HOME, servers: { [HOME]: server() }, home: HOME, slot: null, keys: 0, nowMs: NOW });
    assert.deepEqual([none.nextAutoAt, none.keyReadyAt], [null, null]); // no key may scan, or the budget is used up
    const unknown = planFor({ kid: 99, servers: {}, home: HOME, slot, keys: 1, nowMs: NOW });
    assert.equal(unknown.nextAutoAt, null);
    const manual = planFor({ kid: 98, servers: { 98: server() }, home: HOME, slot: { key: 0, at: 0 }, keys: 1, nowMs: NOW, manual: true });
    assert.deepEqual([manual.nextAutoAt, manual.manual], [null, true]); // a caravan server waits for its first manual scan
});

test('a caravan server behind a watched home server waits one slot more, unless its map is the older one', () => {
    const slot = { key: 0, at: NOW };
    const servers = (homeScan, otherScan) => ({ [HOME]: server(0, homeScan), 118: server(0, otherScan) });
    const behind = planFor({ kid: 118, servers: servers(NOW - 700_000, NOW - 100_000), home: HOME, slot, keys: 1, nowMs: NOW });
    assert.deepEqual([behind.behindHome, behind.nextAutoAt], [true, NOW + KEY_GAP_MS]);
    const first = planFor({ kid: 118, servers: servers(NOW - 100_000, NOW - 700_000), home: HOME, slot, keys: 1, nowMs: NOW });
    assert.deepEqual([first.behindHome, first.nextAutoAt], [false, NOW]);
    const homeItself = planFor({ kid: HOME, servers: servers(NOW - 700_000, NOW - 100_000), home: HOME, slot, keys: 1, nowMs: NOW });
    assert.equal(homeItself.behindHome, false);
    const unwatched = planFor({ kid: 118, servers: { 118: server(0, NOW - 100_000) }, home: HOME, slot, keys: 1, nowMs: NOW });
    assert.equal(unwatched.behindHome, false); // nobody has home open: no waiting for it
});
