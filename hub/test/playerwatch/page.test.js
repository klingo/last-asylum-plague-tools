import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { mapPlayers, placeText, scanAgeSec, sortRows } from '../../public/playerwatch/format.js';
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

test('every text key the page script uses exists, and every text of en.json is used', () => {
    const script = read('app.js');
    const english = dictionary('en');
    const used = new Set([...script.matchAll(/\bt\(\s*'([\w.]+)'/g)].map((m) => m[1]));
    for (const [, key] of script.matchAll(/'(\w+\.\w+)'/g)) if (lookup(english, key) !== undefined) used.add(key); // a key chosen by a condition: t(on ? 'status.on' : 'status.off')
    for (const [, key] of script.matchAll(/t\(`([\w.]+)\.\$\{/g)) used.add(`${key}.*`); // a key made of a variable: table.*, age.*, legend.*
    for (const key of used) if (!key.endsWith('.*')) assert.notEqual(lookup(english, key), undefined, key);
    const dynamic = ['table.', 'age.', 'legend.', 'error.'];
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
