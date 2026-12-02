import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
    MAX_PER_TICK,
    allianceOf,
    batchSize,
    checkInterval,
    chunkLines,
    configSignature,
    dayOf,
    detectChanges,
    leftAlliance,
    nextBatch,
    nextMidnight,
    parsePlayer,
    readConfig,
    ticksLeftToday,
    watchedUids,
} from '../src/watch.js';
import {
    STALE_MINUTES,
    alertLine,
    formatAge,
    formatPower,
    leftLine,
    limitLine,
    moveLine,
    serverTime,
    toTelegramHtml,
    welcomeLines,
} from '../src/messages.js';

const NOON = new Date('2026-11-30T12:00:00Z');

test('ticksLeftToday counts the 5-minute ticks to the UTC midnight, the current one included', () => {
    assert.equal(ticksLeftToday(new Date('2026-11-30T00:00:00Z')), 288);
    assert.equal(ticksLeftToday(NOON), 144);
    assert.equal(ticksLeftToday(new Date('2026-11-30T23:56:00Z')), 1);
    assert.equal(ticksLeftToday(new Date('2026-11-30T23:59:59Z')), 1);
});

test('dayOf and nextMidnight are on UTC days', () => {
    assert.equal(dayOf(new Date('2026-11-30T23:59:59Z')), '2026-11-30');
    assert.equal(nextMidnight(new Date('2026-11-30T23:59:59Z')), Date.parse('2026-12-01T00:00:00Z'));
});

test('batchSize spreads the budget left over the ticks left', () => {
    assert.equal(batchSize({ budget: 900, used: 0, now: new Date('2026-11-30T00:00:00Z') }), 4); // 900 / 288 = 3.1
    assert.equal(batchSize({ budget: 900, used: 450, now: NOON }), 4); // 450 / 144 = 3.1
    assert.equal(batchSize({ budget: 288, used: 0, now: new Date('2026-11-30T00:00:00Z') }), 1);
});

test('batchSize never overspends: nothing left, the API\'s remaining, the per-tick cap', () => {
    assert.equal(batchSize({ budget: 900, used: 900, now: NOON }), 0);
    assert.equal(batchSize({ budget: 900, used: 950, now: NOON }), 0);
    assert.equal(batchSize({ budget: 900, used: 0, remaining: 0, now: NOON }), 0);
    assert.equal(batchSize({ budget: 900, used: 0, remaining: 2, now: new Date('2026-11-30T23:56:00Z') }), 2);
    assert.equal(batchSize({ budget: 900, used: 0, now: new Date('2026-11-30T23:56:00Z') }), MAX_PER_TICK);
});

test('nextBatch takes the next n and wraps round', () => {
    const list = ['a', 'b', 'c', 'd', 'e'];
    assert.deepEqual(nextBatch(list, 0, 2), { batch: ['a', 'b'], cursor: 2 });
    assert.deepEqual(nextBatch(list, 4, 3), { batch: ['e', 'a', 'b'], cursor: 2 });
    assert.deepEqual(nextBatch(list, 3, 10), { batch: ['d', 'e', 'a', 'b', 'c'], cursor: 3 });
    assert.deepEqual(nextBatch(list, 1, 0), { batch: [], cursor: 1 });
    assert.deepEqual(nextBatch([], 3, 4), { batch: [], cursor: 0 });
});

test('readConfig takes lists as arrays or comma separated text', () => {
    const env = { SERVER: '127', ALLIANCES: ['STBF', ' NML '], PLAYERS: 'Anna, Bob:[STBF],', FRESH: 'true' };
    const config = readConfig(env);
    assert.deepEqual(config, {
        server: 127,
        alliances: ['STBF', 'NML'],
        players: [
            { name: 'Anna', tag: '' },
            { name: 'Bob', tag: 'STBF' },
        ],
        keys: [],
        dailyBudget: 900,
        fresh: true,
        shieldedMoves: true,
        webhooks: [],
        telegram: { token: '', chats: [], secret: '' },
    });
    const botEnv = { SERVER: 1, TELEGRAM_BOT_TOKEN: ' 123:abc ', TELEGRAM_CHAT_ID: '111, -222', TELEGRAM_WEBHOOK_SECRET: 's' };
    assert.deepEqual(readConfig(botEnv).telegram, { token: '123:abc', chats: ['111', '-222'], secret: 's' });
    const hooks = readConfig({ SERVER: 1, DISCORD_WEBHOOK_URL: 'https://a.test/1, https://b.test/2' }).webhooks;
    assert.deepEqual(hooks, ['https://a.test/1', 'https://b.test/2']);
    assert.deepEqual([false, 'false', true, 'true', undefined].map((v) => readConfig({ SERVER: 1, SHIELDED_MOVES: v }).shieldedMoves), [
        false,
        false,
        true,
        true,
        true,
    ]);
    const empty = readConfig({ SERVER: 1, DAILY_BUDGET: '500' });
    assert.deepEqual([empty.alliances, empty.players, empty.dailyBudget, empty.fresh], [[], [], 500, false]);
    assert.notEqual(configSignature(config), configSignature(empty));
});

test('readConfig pairs the API keys with their daily budgets, in order', () => {
    const keys = (env) => readConfig({ SERVER: 1, ...env });
    const two = keys({ LAT_API_KEY: 'lap_a, lap_b', DAILY_BUDGET: [1900, 900] });
    assert.deepEqual(two.keys, [
        { key: 'lap_a', budget: 1900 },
        { key: 'lap_b', budget: 900 },
    ]);
    assert.equal(two.dailyBudget, 2800);
    assert.deepEqual(keys({ LAT_API_KEY: 'a,b', DAILY_BUDGET: '1900, 900' }).keys.map((k) => k.budget), [1900, 900]);
    // one number stands for every key, and for the keys after the last number of a list; 900 without any
    assert.deepEqual(keys({ LAT_API_KEY: 'a,b', DAILY_BUDGET: 500 }).keys.map((k) => k.budget), [500, 500]);
    assert.deepEqual(keys({ LAT_API_KEY: 'a,b,c', DAILY_BUDGET: [1900, 900] }).keys.map((k) => k.budget), [1900, 900, 900]);
    assert.deepEqual(keys({ LAT_API_KEY: 'a,b' }).keys.map((k) => k.budget), [900, 900]);
    // the budget of a key that isn't there yet still counts as one for the interval of the greeting
    assert.deepEqual([keys({}).keys, keys({}).dailyBudget, keys({ DAILY_BUDGET: 1900 }).dailyBudget], [[], 900, 1900]);
});

test('parsePlayer splits an optional :TAG off the name', () => {
    assert.deepEqual(parsePlayer('Anna'), { name: 'Anna', tag: '' });
    assert.deepEqual(parsePlayer('Anna:STBF'), { name: 'Anna', tag: 'STBF' });
    assert.deepEqual(parsePlayer('Anna : [STBF]'), { name: 'Anna', tag: 'STBF' });
    assert.deepEqual(parsePlayer('Anna:'), { name: 'Anna', tag: '' });
});

test('configSignature tells a changed tag, and is the plain name for an untagged one', () => {
    const base = readConfig({ SERVER: 1, PLAYERS: ['Anna:STBF', 'Bob'] });
    assert.equal(configSignature(base), '[1,[],["Anna:STBF","Bob"]]');
    assert.notEqual(configSignature(base), configSignature(readConfig({ SERVER: 1, PLAYERS: ['Anna', 'Bob'] })));
});

test('watchedUids joins the rosters and the names, without twins, in a stable order', () => {
    const state = { alliances: { A: ['30', '10'], B: ['20', '10'] }, nameToUid: { x: '5', y: '30' }, dropped: {} };
    assert.deepEqual(watchedUids(state), ['5', '10', '20', '30']);
});

test('watchedUids leaves out a named player who left', () => {
    const state = { alliances: {}, nameToUid: { x: '5', y: '7' }, dropped: { x: 'STBF' } };
    assert.deepEqual(watchedUids(state), ['7']);
});

test('allianceOf and leftAlliance: the tag a profile shows, none, or unknown', () => {
    assert.equal(allianceOf({ union_abbr: 'STBF' }), 'STBF');
    assert.equal(allianceOf({ alliance_abbr: 'NML' }), 'NML');
    assert.equal(allianceOf({ union_abbr: null, alliance_abbr: '' }), '');
    assert.equal(allianceOf({ nick: 'Anna' }), undefined);

    assert.equal(leftAlliance({ union_abbr: 'STBF' }, 'STBF'), false);
    assert.equal(leftAlliance({ union_abbr: 'stbf' }, 'STBF'), false); // the case doesn't matter
    assert.equal(leftAlliance({ union_abbr: 'NML' }, 'STBF'), true);
    assert.equal(leftAlliance({ union_abbr: null }, 'STBF'), true); // no alliance
    assert.equal(leftAlliance({ nick: 'Anna' }, 'STBF'), false); // the profile doesn't say: no change
});

const profile = (shielding, extra = {}) => ({
    shielding,
    nick: 'Anna',
    union_abbr: 'STBF',
    sid: 127,
    x: 537,
    y: 422,
    power: 189_599_950,
    map_updated_at: 1000,
    ...extra,
});

test('detectChanges alerts on a first sighting unshielded and on shielded > unshielded, not otherwise', () => {
    const shielded = detectChanges(undefined, profile(1));
    assert.equal(shielded.alert, false); // first sighting, shielded: stored only
    assert.equal(shielded.entry.shielding, 1);

    assert.equal(detectChanges(undefined, profile(0)).alert, true); // first sighting, already open
    assert.equal(detectChanges(shielded.entry, profile(1)).alert, false);
    assert.equal(detectChanges(shielded.entry, profile(0)).alert, true);

    const open = detectChanges(shielded.entry, profile(0)).entry;
    assert.equal(detectChanges(open, profile(0)).alert, false); // still open: no second alert
    assert.equal(detectChanges(open, profile(1)).alert, false); // shielded again: silent
});

test('detectChanges keeps what it knows when the profile lacks something', () => {
    const prev = detectChanges(undefined, profile(1)).entry;
    assert.equal(detectChanges(prev, { nick: 'Anna' }).entry, prev); // no shield field: nothing learned
    const moved = detectChanges(prev, profile(0, { x: null, y: null, union_abbr: undefined })).entry;
    assert.deepEqual([moved.x, moved.y, moved.abbr], [537, 422, 'STBF']);
    assert.equal(detectChanges(undefined, { nick: 'Anna' }).entry, undefined);
});

test('formatPower', () => {
    assert.deepEqual([189_599_950, 5_722_747_330, 42_000, 999, null].map(formatPower), [
        '189.6M',
        '5.7B',
        '42.0K',
        '999',
        '?',
    ]);
});

const scanned = (minutes) => profile(0, { map_updated_at: NOON.getTime() / 1000 - minutes * 60 });

test('alertLine shows who, where, the server, the power and the age of the data', () => {
    const entry = detectChanges(undefined, scanned(20)).entry;
    assert.equal(
        alertLine(entry, NOON),
        '⚔️ **Anna** [STBF] unshielded at **X 537 : Y 422** (K127) · power 189.6M · scan 20 min old · 10:00 ST',
    );
});

test('alertLine warns when the map data is old', () => {
    const fresh = alertLine(detectChanges(undefined, scanned(STALE_MINUTES - 1)).entry, NOON);
    assert.doesNotMatch(fresh, /⚠️/);
    const stale = alertLine(detectChanges(undefined, scanned(STALE_MINUTES)).entry, NOON);
    assert.ok(stale.includes(`scan ${STALE_MINUTES} min old ⚠️ stale`));
});

test('alertLine says when the age of the map data is not known', () => {
    const entry = { x: null, y: null, nick: 'a_b*c', abbr: '', kid: null, power: null, map_updated_at: null };
    assert.equal(
        alertLine(entry, NOON),
        '⚔️ **a\\_b\\*c** unshielded at unknown coordinates · power ? · scan age unknown · 10:00 ST',
    );
});

test('welcomeLines lists the alliances and the named players, and who left', () => {
    const config = readConfig({ SERVER: 127, ALLIANCES: ['STBF'], PLAYERS: ['Anna:STBF', 'Bob', 'a_b:NML'] });
    const state = { alliances: { STBF: ['1', '2', '3'] }, nameToUid: {}, dropped: { a_b: 'NML' } };
    assert.deepEqual(welcomeLines(config, state).slice(3), [
        'Watching on K127:',
        '• alliance **STBF** (3 members)',
        '• **Anna** [STBF]',
        '• **Bob**',
        '• **a\\_b** [NML] (left the alliance, no longer watched)',
        '',
        '⏱ Each player is checked about every 5 min.',
    ]);
    // before the first tick there is no state
    assert.equal(welcomeLines(readConfig({ SERVER: 1, ALLIANCES: ['X'] }), null).at(-1), '• alliance **X**');
    assert.equal(welcomeLines(readConfig({ SERVER: 1 }), null).at(-1), '• nobody yet');
});

test('checkInterval matches the README table', () => {
    const interval = (players) => checkInterval(players, 1900);
    assert.deepEqual([7, 10, 30, 63, 100].map(interval), ['5 min', '8 min', '23 min', '48 min', '76 min']);
    assert.equal(checkInterval(10, 900), '16 min'); // a free key: twice as long
    assert.equal(checkInterval(500, 1900), '6.3 h'); // from two hours on, in hours
});

test('toTelegramHtml turns the Discord markup into HTML', () => {
    const entry = { x: 1, y: 2, nick: 'a_b*c<&>', abbr: 'S&B', kid: 127, power: 5, map_updated_at: null };
    assert.equal(
        toTelegramHtml(alertLine(entry, NOON)),
        '⚔️ <b>a_b*c&lt;&amp;&gt;</b> [S&amp;B] unshielded at <b>X 1 : Y 2</b> (K127) · power 5 · scan age unknown · 10:00 ST',
    );
    assert.equal(toTelegramHtml('**a\\\\b**'), '<b>a\\b</b>');
    const left = leftLine({ nick: 'x>y', tag: 'A', abbr: '', x: 1, y: 2, kid: null }, NOON);
    assert.match(toTelegramHtml(left), /^🚪 <b>x&gt;y<\/b> left \[A\] → no alliance/);
});

test('toTelegramHtml writes the reset out in UTC and drops the relative time', () => {
    assert.equal(
        toTelegramHtml(limitLine(NOON)),
        '⚠️ STBF Watcher: daily request limit used up, paused until 2026-12-01 00:00 UTC.',
    );
});

test('formatAge counts minutes, from a day on days and hours, and is null without a timestamp', () => {
    const ago = (minutes) => NOON.getTime() / 1000 - minutes * 60;
    assert.deepEqual([0, 138, 1439, 1440, 27 * 60 + 40].map((m) => formatAge(ago(m), NOON)), [
        '0 min',
        '138 min',
        '1439 min',
        '1 d 0 h',
        '1 d 3 h',
    ]);
    assert.equal(formatAge(NOON.getTime() / 1000 + 600, NOON), '0 min');
    assert.equal(formatAge(null, NOON), null);
    assert.equal(formatAge(undefined, NOON), null);
});

test('leftLine says where the player was last seen and that they are no longer watched', () => {
    const left = { nick: 'Anna', tag: 'STBF', abbr: 'NML', x: 537, y: 422, kid: 127 };
    assert.equal(
        leftLine(left, NOON),
        '🚪 **Anna** left [STBF] → [NML] · last seen at **X 537 : Y 422** (K127) · no longer watched · 10:00 ST',
    );
    const lone = leftLine({ ...left, abbr: '', x: null, y: null, kid: null }, NOON);
    assert.equal(
        lone,
        '🚪 **Anna** left [STBF] → no alliance · last seen at unknown coordinates · no longer watched · 10:00 ST',
    );
});

test('chunkLines is one message, or several when too long', () => {
    const line = alertLine(detectChanges(undefined, profile(0)).entry, NOON);
    assert.deepEqual(chunkLines([]), []);
    assert.equal(chunkLines([line, line]).length, 1);
    const many = chunkLines(Array(60).fill(line));
    assert.ok(many.length > 1);
    assert.ok(many.every((message) => message.length <= 2000));
    assert.equal(many.join('\n').split('\n').length, 60);
});

test('detectChanges tells a move of any seen player with both positions known, except at the drop of the shield', () => {
    const open = detectChanges(undefined, profile(0)).entry; // at 537 : 422
    assert.equal(detectChanges(open, profile(0)).moved, null); // same place
    assert.deepEqual(detectChanges(open, profile(0, { x: 540 })).moved, { x: 537, y: 422 });
    assert.deepEqual(detectChanges(open, profile(0, { y: 430 })).moved, { x: 537, y: 422 });
    assert.equal(detectChanges(open, profile(0, { x: null, y: null })).moved, null); // position unknown now

    const shielded = detectChanges(undefined, profile(1)).entry;
    assert.equal(detectChanges(shielded, profile(1)).moved, null); // same place
    assert.deepEqual(detectChanges(shielded, profile(1, { x: 540 })).moved, { x: 537, y: 422 }); // shielded: told too
    assert.equal(detectChanges(shielded, profile(0, { x: 540 })).moved, null); // the drop is the alert
    assert.deepEqual(detectChanges(open, profile(1, { x: 540 })).moved, { x: 537, y: 422 }); // shielded again, elsewhere
    assert.equal(detectChanges(undefined, profile(0)).moved, null);
});

test('serverTime is UTC−2 all year, as HH:MM ST', () => {
    const at = (iso) => serverTime(new Date(iso));
    assert.deepEqual(
        [at('2026-11-30T12:00:00Z'), at('2026-12-01T01:15:00Z'), at('2026-12-01T02:00:00Z'), at('2026-07-01T01:59:00Z')],
        ['10:00 ST', '23:15 ST', '00:00 ST', '23:59 ST'],
    );
});

test('moveLine says where to and from, when the player is shielded and how old the map data is', () => {
    const scan = { map_updated_at: NOON.getTime() / 1000 - 12 * 60 };
    const open = detectChanges(undefined, profile(0, { x: 670, y: 300, ...scan })).entry;
    assert.equal(
        moveLine(open, { x: 666, y: 296 }, NOON),
        '📍⚔️ **Anna** [STBF] moved to X 670 : Y 300 (was X 666 : Y 296) · scan 12 min old · 10:00 ST',
    );
    const shielded = detectChanges(undefined, profile(1, { x: 670, y: 300, ...scan })).entry;
    assert.equal(
        moveLine(shielded, { x: 666, y: 296 }, NOON),
        '📍🛡️ **Anna** [STBF] moved to X 670 : Y 300 (was X 666 : Y 296) · scan 12 min old · 10:00 ST',
    );
    // old data is only aged, not flagged as in an alert; no scan time is said so
    const old = { ...open, map_updated_at: NOON.getTime() / 1000 - 300 * 60 };
    assert.ok(moveLine(old, { x: 666, y: 296 }, NOON).includes(' · scan 300 min old'));
    assert.ok(moveLine({ ...open, map_updated_at: null }, { x: 666, y: 296 }, NOON).includes(' · scan age unknown'));
    // the player is labelled the same in a move as in an alert: with the tag, and without one when there is no alliance
    const loner = { ...open, abbr: '', nick: 'a_b' };
    assert.ok(moveLine(loner, { x: 666, y: 296 }, NOON).startsWith('📍⚔️ **a\\_b** moved to'));
    assert.ok(alertLine(loner, NOON).startsWith('⚔️ **a\\_b** unshielded at'));
});

test('limitLine says until when the checks pause: the next UTC midnight, as Discord timestamps', () => {
    const reset = Date.parse('2026-12-01T00:00:00Z') / 1000;
    const line = limitLine(NOON);
    assert.match(line, /^⚠️ STBF Watcher: daily request limit used up, paused until /);
    assert.ok(line.includes(`<t:${reset}:f> (<t:${reset}:R>)`));
});
