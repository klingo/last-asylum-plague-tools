import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    REFRESH_COOLDOWN,
    distance,
    entryFromProfile,
    nextRefreshAllowedAt,
    parseQuery,
    ratioFromAmounts,
    sortTargets,
} from '../../src/tools/plunder/watchlist.js';

const NOW = new Date('2026-12-05T12:00:00Z');
const LATER = new Date('2026-12-06T02:30:00Z');
const profile = (extra = {}) => ({
    uid: 114812657791,
    nick: 'QueenSirox',
    union_abbr: 'STBF',
    sid: 127,
    x: 537,
    y: 422,
    power: 189_600_000,
    vip: 16,
    level: 30,
    avatar_url: 'https://example.test/a.jpg',
    shielding: 0,
    map_updated_at: 1_796_400_000.5,
    ...extra,
});

test('entryFromProfile keeps what the page shows, with the uid as a text', () => {
    const entry = entryFromProfile(profile(), null, NOW);
    assert.deepEqual(entry, {
        uid: '114812657791',
        nick: 'QueenSirox',
        abbr: 'STBF',
        kid: 127,
        x: 537,
        y: 422,
        power: 189_600_000,
        vip: 16,
        level: 30,
        avatar_url: 'https://example.test/a.jpg',
        icon_id: null,
        shielding: 0,
        map_updated_at: 1_796_400_000.5,
        refreshed_at: '2026-12-05T12:00:00.000Z',
        failed_at: null,
        alliance_joined_at: null,
        moved: null,
        ratio: null,
    });
});

test('entryFromProfile reads the alternative field names of the tracker (player_id, nick_name, lv, kid)', () => {
    const entry = entryFromProfile(
        { player_id: 5, nick_name: 'Anna', alliance_abbr: 'NML', lv: 28, kid: 3, x: 1, y: 2 },
        null,
        NOW,
    );
    assert.deepEqual([entry.uid, entry.nick, entry.abbr, entry.level, entry.kid], ['5', 'Anna', 'NML', 28, 3]);
});

test('a new place is a move: the old one is kept with the time, and carried on until the next move', () => {
    const first = entryFromProfile(profile(), null, NOW);
    const moved = entryFromProfile(profile({ x: 670, y: 300 }), first, LATER);
    assert.deepEqual([moved.x, moved.y], [670, 300]);
    assert.deepEqual(moved.moved, { x: 537, y: 422, kid: 127, at: '2026-12-06T02:30:00.000Z' });
    const same = entryFromProfile(profile({ x: 670, y: 300 }), moved, new Date('2026-12-07T02:30:00Z'));
    assert.deepEqual(same.moved, moved.moved);
});

test('a move to another kingdom counts too, and the first sighting is no move', () => {
    const first = entryFromProfile(profile(), null, NOW);
    assert.equal(first.moved, null);
    assert.deepEqual(entryFromProfile(profile({ sid: 128 }), first, LATER).moved?.kid, 127);
});

test('a profile without a position or without fields keeps the previous values and the ratio', () => {
    const prev = { ...entryFromProfile(profile(), null, NOW), ratio: { grain: 50, timber: 30, herb: 20 } };
    const entry = entryFromProfile({ uid: 114812657791, x: null, y: null, power: null }, prev, LATER);
    assert.deepEqual([entry.x, entry.y, entry.power, entry.nick], [537, 422, 189_600_000, 'QueenSirox']);
    assert.equal(entry.moved, null);
    assert.deepEqual(entry.ratio, { grain: 50, timber: 30, herb: 20 });
});

test('distance is the straight line on the square map', () => {
    assert.equal(distance({ x: 0, y: 0, kid: 127 }, { x: 3, y: 4, kid: 127 }), 5);
    assert.equal(distance({ x: 10, y: 10, kid: 127 }, { x: 10, y: 10, kid: 127 }), 0);
});

test('distance is null for an unknown place, another kingdom or no base', () => {
    const base = { x: 0, y: 0, kid: 127 };
    assert.equal(distance({ x: null, y: 4, kid: 127 }, base), null);
    assert.equal(distance({ x: 3, y: 4, kid: 128 }, base), null);
    assert.equal(distance({ x: 3, y: 4, kid: 127 }, null), null);
    assert.equal(distance({ x: 3, y: 4, kid: null }, base), 5);
});

test('sortTargets: nearest first, then those without a distance by name; the distance is added', () => {
    const me = { x: 100, y: 100, kid: 127 };
    const targets = {
        1: { uid: '1', nick: 'Far', x: 400, y: 400, kid: 127 },
        2: { uid: '2', nick: 'Near', x: 110, y: 100, kid: 127 },
        3: { uid: '3', nick: 'Zed', x: 5, y: 5, kid: 128 },
        4: { uid: '4', nick: 'Abe', x: null, y: null, kid: 127 },
        5: { uid: '5', nick: 'Tie', x: 90, y: 100, kid: 127 },
    };
    const sorted = sortTargets(targets, me);
    assert.deepEqual(
        sorted.map((t) => t.nick),
        ['Near', 'Tie', 'Far', 'Abe', 'Zed'],
    );
    assert.equal(sorted[0].distance, 10);
    assert.equal(sorted[3].distance, null);
});

test('sortTargets without a base has no distances and sorts by name', () => {
    const sorted = sortTargets([{ uid: '1', nick: 'b', x: 1, y: 1 }, { uid: '2', nick: 'a', x: 2, y: 2 }], null);
    assert.deepEqual(
        sorted.map((t) => t.nick),
        ['a', 'b'],
    );
});

test('parseQuery: nine digits or more is an id, other text a name, nothing is null', () => {
    assert.deepEqual(parseQuery(' 114812657791 '), { uid: '114812657791' });
    assert.deepEqual(parseQuery('QueenSirox'), { name: 'QueenSirox' });
    assert.deepEqual(parseQuery('1234'), { name: '1234' });
    assert.equal(parseQuery('   '), null);
    assert.equal(parseQuery(undefined), null);
});

test('nextRefreshAllowedAt is the last attempt plus the cooldown', () => {
    assert.equal(nextRefreshAllowedAt(null), null);
    const at = '2026-12-05T12:00:00.000Z';
    assert.equal(nextRefreshAllowedAt(at), new Date(new Date(at).getTime() + REFRESH_COOLDOWN).toISOString());
});

test('ratioFromAmounts: the share of what the player holds, whole percentages adding up to 100', () => {
    assert.deepEqual(ratioFromAmounts({ grain: 5_000_000, timber: 3_000_000, herb: 2_000_000 }), { grain: 50, timber: 30, herb: 20 });
    assert.deepEqual(ratioFromAmounts({ grain: 1, timber: 1, herb: 1 }), { grain: 34, timber: 33, herb: 33 });
    assert.deepEqual(ratioFromAmounts({ grain: 7, timber: 0, herb: 0 }), { grain: 100, timber: 0, herb: 0 });
    assert.deepEqual(ratioFromAmounts({ grain: 0.5, timber: 1.5, herb: 0 }), { grain: 25, timber: 75, herb: 0 });
    for (const [grain, timber, herb] of [[1, 2, 4], [10, 20, 33], [123456, 7, 89], [2, 2, 3]]) {
        const ratio = ratioFromAmounts({ grain, timber, herb });
        assert.equal(ratio.grain + ratio.timber + ratio.herb, 100);
    }
});

test('ratioFromAmounts is null for nothing, a negative or a non-number', () => {
    assert.equal(ratioFromAmounts({ grain: 0, timber: 0, herb: 0 }), null);
    assert.equal(ratioFromAmounts({ grain: -1, timber: 5, herb: 5 }), null);
    assert.equal(ratioFromAmounts({ grain: '5', timber: 5, herb: 5 }), null);
    assert.equal(ratioFromAmounts({ grain: null, timber: 5, herb: 5 }), null);
    assert.equal(ratioFromAmounts({ grain: 5, timber: 5 }), null);
    assert.equal(ratioFromAmounts(null), null);
});

test('a player who had no alliance and now has one is marked, and stays marked until they have none again', () => {
    const none = entryFromProfile(profile({ union_abbr: '' }), null, NOW);
    assert.equal(none.alliance_joined_at, null);
    const joined = entryFromProfile(profile({ union_abbr: 'NML' }), none, LATER);
    assert.equal(joined.alliance_joined_at, '2026-12-06T02:30:00.000Z');
    const later = new Date('2026-12-07T02:30:00Z');
    assert.equal(entryFromProfile(profile({ union_abbr: 'NML' }), joined, later).alliance_joined_at, joined.alliance_joined_at);
    assert.equal(entryFromProfile(profile({ union_abbr: 'OTH' }), joined, later).alliance_joined_at, joined.alliance_joined_at);
    assert.equal(entryFromProfile(profile({ union_abbr: '' }), joined, later).alliance_joined_at, null);
});

test('a player first seen in an alliance, or still in the same one, is not marked', () => {
    const member = entryFromProfile(profile({ union_abbr: 'STBF' }), null, NOW);
    assert.equal(member.alliance_joined_at, null);
    assert.equal(entryFromProfile(profile({ union_abbr: 'STBF' }), member, LATER).alliance_joined_at, null);
});

test('a profile without any alliance field keeps the last tag and the mark', () => {
    const none = entryFromProfile(profile({ union_abbr: '' }), null, NOW);
    const joined = entryFromProfile(profile({ union_abbr: 'NML' }), none, LATER);
    const { union_abbr, ...bare } = profile();
    void union_abbr;
    const kept = entryFromProfile(bare, joined, new Date('2026-12-07T02:30:00Z'));
    assert.deepEqual([kept.abbr, kept.alliance_joined_at], ['NML', joined.alliance_joined_at]);
    assert.equal(entryFromProfile(bare, none, LATER).alliance_joined_at, null);
});
