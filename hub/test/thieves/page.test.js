import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { LEVEL_STEPS, parseMaxLevel, thiefId, thiefStatus, withinLevel } from '../../public/thieves/format.js';
import { LEVELS } from '../../src/tools/thieves/thieves.js';
import { translate } from '../../public/shell/i18n.js';
import { PAGES } from '../../public/shell/pages.js';

const PUBLIC = fileURLToPath(new URL('../../public/thieves/', import.meta.url));
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));
const pageScripts = () => read('app.js') + read('../shell/map-update.js') + read('../shell/map-countdown.js'); // the page and the update line it shares with the caravans page

/** Every leaf of a dictionary as `[path, text]`. */
function leaves(node, path = []) {
    if (typeof node === 'string') return [[path.join('.'), node]];
    return Object.entries(node).flatMap(([key, value]) => leaves(value, [...path, key]));
}

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const FAIR = 3 * HOUR;
const thief = (goneInHours, tag = 'AP3X') => ({ x: 10, y: 20, tag, goneAt: NOW + goneInHours * HOUR });

test('every text of en.json is used by the page', () => {
    const script = pageScripts();
    const dynamic = ['table.', 'duration.', 'age.', 'error.', 'status.', 'legend.', 'stale.']; // used through a variable
    for (const [path] of leaves(dictionary('en'))) {
        const key = path.replace(/\.(zero|one|two|few|many|other)$/, '');
        if (dynamic.some((prefix) => key.startsWith(prefix))) continue;
        assert.ok(script.includes(`'${key}'`), `${key} is in en.json but the page never asks for it`);
    }
});

test('a thief of another alliance is reserved until less than three hours are left, then fair game', () => {
    assert.deepEqual(thiefStatus(thief(3.5), NOW, 'SoIM', FAIR), { kind: 'reserved', fairAt: NOW + 0.5 * HOUR });
    assert.equal(thiefStatus(thief(3.01), NOW, 'SoIM', FAIR).kind, 'reserved');
    assert.equal(thiefStatus(thief(3), NOW, 'SoIM', FAIR).kind, 'fair'); // exactly three hours left: the hour has passed
    assert.equal(thiefStatus(thief(0.4), NOW, 'SoIM', FAIR).kind, 'fair');
    assert.equal(thiefStatus(thief(3.5), NOW + 0.5 * HOUR, 'SoIM', FAIR).kind, 'fair'); // the clock moves it on
});

test('a thief of our own alliance is our own, whatever time is left; the alliance is the one given, never a name in the page', () => {
    assert.equal(thiefStatus(thief(3.9, 'SoIM'), NOW, 'SoIM', FAIR).kind, 'own');
    assert.equal(thiefStatus(thief(1, 'SoIM'), NOW, 'SoIM', FAIR).kind, 'own');
    assert.equal(thiefStatus(thief(3.9, 'SoIM'), NOW, 'OTHR', FAIR).kind, 'reserved'); // after a move to another alliance
    assert.equal(thiefStatus(thief(3.9, 'OTHR'), NOW, 'OTHR', FAIR).kind, 'own');
    assert.equal(thiefStatus(thief(3.9, ''), NOW, '', FAIR).kind, 'reserved'); // no alliance of ours (no profile yet): nobody is
    assert.ok(!/SoIM/.test(read('app.js') + read('format.js')), 'no alliance named in the page');
});

test('the level filter offers the levels of the game and hides the thieves above the one chosen, never one it cannot judge', () => {
    assert.deepEqual(LEVEL_STEPS, [40, 50, 60, 70, 80, 90]);
    assert.ok(LEVEL_STEPS.every((level) => [...LEVELS.values()].includes(level))); // all of them levels of the game
    assert.deepEqual(['', null, undefined, 'x', '7', '100', '0', '55', '5'].map(parseMaxLevel), Array(9).fill(null)); // a level that isn't offered (an older choice) is no filter
    assert.deepEqual(['40', '70', '90'].map(parseMaxLevel), [40, 70, 90]);
    assert.ok(withinLevel({ level: 60 }, 60) && withinLevel({ level: 55 }, 60) && !withinLevel({ level: 65 }, 60));
    assert.ok(withinLevel({ level: 100 }, null)); // no filter: everything
    assert.ok(withinLevel({ level: null }, 5)); // a level that isn't known is not hidden
});

test('a thief has an id of its own for the pointer to find it by', () => {
    assert.notEqual(thiefId(thief(1)), thiefId(thief(2)));
    assert.equal(thiefId(thief(1)), thiefId(thief(1)));
});

test('the counts read right in every language', () => {
    const count = (code, n) => translate({ en: dictionary('en'), [code]: dictionary(code) }, code, 'summary.count', { n });
    assert.deepEqual([1, 2].map((n) => count('en', n)), ['1 thief on the map', '2 thieves on the map']);
    assert.deepEqual([1, 5].map((n) => count('de', n)), ['1 Dieb auf der Karte', '5 Diebe auf der Karte']);
    assert.deepEqual([1, 3, 5, 21].map((n) => count('ru', n)), ['1 вор на карте', '3 вора на карте', '5 воров на карте', '21 вор на карте']);
});

test('the page is headed as the masthead names it, and it is a page of the map group that needs the action password', () => {
    for (const code of ['en', 'de', 'ru']) assert.equal(dictionary(code).header.title, JSON.parse(read(`../shell/i18n/${code}.json`)).pages.thieves.name, code);
    assert.deepEqual(PAGES.find((page) => page.key === 'thieves'), { key: 'thieves', href: '/thieves/', level: 'action' });
    assert.ok(read('index.html').includes('data-requires="action"'));
});
