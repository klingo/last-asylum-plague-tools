import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GATHER_KINDS, gatherLeftMs, leftParts, mapGathers, mapPlayers, placeText, scanAgeSec, sortGathers, sortRows } from '../../public/playerwatch/format.js';
import { lookup, translate } from '../../public/shell/i18n.js';

const PUBLIC = fileURLToPath(new URL('../../public/playerwatch/', import.meta.url));
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));

const reading = (extra = {}) => ({ nick: 'Anna', tag: 'STBF', x: 500, y: 400, kid: 127, power: 10, shielded: true, scanAt: 1000, ...extra });
const player = (uid, name, got) => ({ uid, name, addedAt: 'x', reading: got });

test('the rows: unshielded players first, then shielded ones, then those without a reading, each by their current name', () => {
    const rows = sortRows([player('1', 'Zed', reading({ nick: 'Zed' })), player('2', 'Old', null), player('3', 'Bob', reading({ nick: 'Bob', shielded: false })), player('4', 'Old name', reading({ nick: 'Amy' })), player('5', 'Cy', reading({ nick: 'Cy', shielded: false }))]);
    assert.deepEqual(rows.map((row) => row.uid), ['3', '5', '4', '1', '2']);
});

test('the map shows the players of the home kingdom; those in another one are only counted', () => {
    const players = [player('1', 'A', reading()), player('2', 'B', reading({ kid: 128 })), player('3', 'C', null), player('4', 'D', reading({ kid: null }))];
    const { dots, others } = mapPlayers(players, 127);
    assert.deepEqual([dots.map((dot) => dot.uid), others], [['1', '4'], 1]);
});

test('a reading\'s age and its place as text, the kingdom only where it is not the home one', () => {
    assert.equal(scanAgeSec(1000, 61_000), 60);
    assert.equal(scanAgeSec(5000, 1000), 0);
    assert.equal(scanAgeSec(null, 1000), null);
    assert.equal(placeText(reading(), 127), 'X 500 : Y 400');
    assert.equal(placeText(reading({ kid: 128 }), 127), 'X 500 : Y 400 (K128)');
    assert.equal(placeText(reading({ kid: null }), 127), 'X 500 : Y 400');
});

const gather = (extra = {}) => ({ uid: '1', kind: 'herb', type: 'iron', resourceId: 308, level: 8, x: 512, y: 390, amount: 675_000, perHour: 180_000, startedAt: 0, endsAt: 10_000_000, ...extra });

test('the time a gathering has left: from its estimated end, null where there is none, below 0 once past; the ones that end first come first', () => {
    assert.equal(gatherLeftMs(gather(), 4_000_000), 6_000_000);
    assert.equal(gatherLeftMs(gather({ endsAt: null }), 4_000_000), null);
    assert.equal(gatherLeftMs(gather(), 12_000_000), -2_000_000);
    assert.deepEqual(sortGathers([gather({ x: 1, endsAt: null }), gather({ x: 2, endsAt: 30 }), gather({ x: 3, endsAt: 20 })]).map((g) => g.x), [3, 2, 1]);
    assert.deepEqual(sortGathers(undefined), []);
});

test('the map shows the gatherings that are not over by the estimate, with the line to the player\'s city only where it is on the home map', () => {
    const home = (uid, name, gathers, extra = {}) => ({ uid, name, addedAt: 'x', gathers, reading: reading({ nick: name, ...extra }) });
    const players = [
        home('1', 'Anna', [gather({ x: 1, endsAt: 20_000_000 }), gather({ x: 2, endsAt: 3_000_000 })]), // the second is over at 5'000'000
        home('2', 'Bob', [gather({ x: 3, endsAt: null })], { shielded: false, kid: 128 }), // in another kingdom now: no line
        { uid: '3', name: 'Cy', addedAt: 'x', reading: null, gathers: [gather({ x: 4 })] },
        { uid: '4', name: 'Di', addedAt: 'x', reading: reading() }, // a state from before there were gatherings
    ];
    const shown = mapGathers(players, 127, 5_000_000);
    assert.deepEqual(shown.map((entry) => [entry.uid, entry.name, entry.gather.x, entry.from, entry.shielded]), [
        ['1', 'Anna', 1, { x: 500, y: 400 }, true],
        ['2', 'Bob', 3, null, false], // an end that isn't known stays
        ['3', 'Cy', 4, null, null], // no reading: the name of the list
    ]);
});

test('the time left as units for the words: hours and minutes, minutes, under a minute, days', () => {
    const minutes = (n) => n * 60_000;
    assert.deepEqual([minutes(165), minutes(120), minutes(47), 20_000, minutes(27 * 60), minutes(48 * 60)].map(leftParts), [[['h', 2], ['min', 45]], [['h', 2]], [['min', 47]], [['lt1', 1]], [['d', 1], ['h', 3]], [['d', 2]]]);
    assert.deepEqual(GATHER_KINDS, ['grain', 'herb', 'timber', 'diamond']);
});

test('every text key the page script uses exists, and every text of en.json is used', () => {
    const script = read('app.js');
    const english = dictionary('en');
    const used = new Set([...script.matchAll(/\bt\(\s*'([\w.]+)'/g)].map((m) => m[1]));
    for (const [, key] of script.matchAll(/'(\w+\.\w+)'/g)) if (lookup(english, key) !== undefined) used.add(key); // a key chosen by a condition: t(on ? 'status.on' : 'status.off')
    for (const [, key] of script.matchAll(/t\(`([\w.]+)\.\$\{/g)) used.add(`${key}.*`); // a key made of a variable: table.*, age.*, legend.*
    for (const key of used) if (!key.endsWith('.*')) assert.notEqual(lookup(english, key), undefined, key);
    const dynamic = ['table.', 'age.', 'legend.', 'error.', 'gather.kind.', 'gather.unit.'];
    const walk = (node, prefix = '') => Object.entries(node).flatMap(([key, value]) => (typeof value === 'object' && !('other' in value) ? walk(value, `${prefix}${key}.`) : [`${prefix}${key}`]));
    for (const key of walk(english)) assert.ok(used.has(key) || dynamic.some((start) => key.startsWith(start)), `${key} is not used`);
});

test('every error the Worker answers with has a text', () => {
    const source = readFileSync(join(PUBLIC, '..', '..', 'src', 'tools', 'playerwatch', 'index.js'), 'utf8');
    const names = new Set([...source.matchAll(/fail\('(\w+)'/g)].map((m) => m[1]));
    for (const name of ['tracker_rejected', 'tracker_limit', 'lookup_failed', 'keys_used_up']) names.add(name); // chosen from the tracker's status
    for (const name of names) assert.notEqual(lookup(dictionary('en'), `error.${name}`), undefined, `error.${name}`);
});

test('the counts read right in every language', () => {
    const count = (lang, n) => translate({ en: dictionary('en'), [lang]: dictionary(lang) }, lang, 'summary.count', { n, max: 50 });
    assert.deepEqual([1, 2].map((n) => count('en', n)), ['1 player watched (up to 50)', '2 players watched (up to 50)']);
    assert.equal(count('de', 3), '3 Spieler beobachtet (bis zu 50)');
    assert.deepEqual([1, 2, 5].map((n) => count('ru', n)), ['1 игрок под наблюдением (до 50)', '2 игрока под наблюдением (до 50)', '5 игроков под наблюдением (до 50)']);
});

test('the page is headed as the masthead names it, needs the view password and names no alliance', () => {
    for (const code of ['en', 'de', 'ru']) assert.equal(dictionary(code).header.title, JSON.parse(read(`../shell/i18n/${code}.json`)).pages.playerwatch.name, code);
    assert.match(read('index.html'), /<body[^>]* data-requires="view"/);
    assert.ok(!/SoIM/.test(read('app.js') + read('format.js')));
});
