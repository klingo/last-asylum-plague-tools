import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HERBS, LEVEL_STEPS, allianceCounts, fmtHerbs, herbsOf, newlyFair, parseDismissed, parseMaxLevel, parseMinLevel, pruneDismissed, thiefStatus, withinLevels } from '../../public/thieves/format.js';
import { LEVELS } from '../../src/tools/thieves/thieves.js';
import { translate } from '../../public/shell/i18n.js';
import { PAGES } from '../../public/shell/pages.js';

const PUBLIC = fileURLToPath(new URL('../../public/thieves/', import.meta.url));
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));
const pageScripts = () => read('app.js') + read('../shell/map-update.js') + read('../shell/map-countdown.js') + read('../shell/map-age.js'); // the page and the update line it shares with the caravans page

/** Every leaf of a dictionary as `[path, text]`. */
function leaves(node, path = []) {
    if (typeof node === 'string') return [[path.join('.'), node]];
    return Object.entries(node).flatMap(([key, value]) => leaves(value, [...path, key]));
}

const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;
const FAIR = 3 * HOUR;
const thief = (goneInHours, tag = 'AP3X') => ({ id: `${goneInHours}:${tag}`, x: 10, y: 20, tag, goneAt: NOW + goneInHours * HOUR, fairAt: NOW + goneInHours * HOUR - FAIR });

test('every text of en.json is used by the page', () => {
    const script = pageScripts();
    const dynamic = ['table.', 'tables.', 'duration.', 'age.', 'error.', 'status.', 'legend.', 'stale.']; // used through a variable
    for (const [path] of leaves(dictionary('en'))) {
        const key = path.replace(/\.(zero|one|two|few|many|other)$/, '');
        if (dynamic.some((prefix) => key.startsWith(prefix))) continue;
        assert.ok(script.includes(`'${key}'`), `${key} is in en.json but the page never asks for it`);
    }
});

test('a thief is reserved until its fairAt, then fair game', () => {
    assert.deepEqual(thiefStatus(thief(3.5), NOW, 'SoIM'), { kind: 'reserved', fairAt: NOW + 0.5 * HOUR, own: false });
    assert.equal(thiefStatus(thief(3.01), NOW, 'SoIM').kind, 'reserved');
    assert.equal(thiefStatus(thief(3), NOW, 'SoIM').kind, 'fair'); // exactly three hours left: the hour has passed
    assert.equal(thiefStatus(thief(0.4), NOW, 'SoIM').kind, 'fair');
    assert.equal(thiefStatus(thief(3.5), NOW + 0.5 * HOUR, 'SoIM').kind, 'fair'); // the clock moves it on
});

test('a thief of our own alliance follows the same rule and is only marked own; the alliance is the one given, never a name in the page', () => {
    assert.deepEqual(thiefStatus(thief(3.75, 'SoIM'), NOW, 'SoIM'), { kind: 'reserved', fairAt: NOW + 0.75 * HOUR, own: true }); // reserved for the first hour like any other
    assert.deepEqual(thiefStatus(thief(3.75, 'SoIM'), NOW + HOUR, 'SoIM'), { kind: 'fair', fairAt: NOW + 0.75 * HOUR, own: true }); // fair game afterwards
    assert.equal(thiefStatus(thief(1, 'SoIM'), NOW, 'SoIM').kind, 'fair');
    assert.equal(thiefStatus(thief(3.9, 'SoIM'), NOW, 'OTHR').own, false); // after a move to another alliance
    assert.equal(thiefStatus(thief(3.9, 'OTHR'), NOW, 'OTHR').own, true);
    assert.equal(thiefStatus(thief(3.9, ''), NOW, '').own, false); // no alliance of ours (no profile yet): nobody is
    assert.ok(!/SoIM/.test(read('app.js') + read('format.js')), 'no alliance named in the page');
});

test('the alert is for the thieves that are fair game and not seen yet, never a reserved one', () => {
    const listed = [thief(3.5), { ...thief(2), x: 11 }, { ...thief(1), x: 12 }, { ...thief(3.75, 'SoIM'), x: 13 }].map((one) => ({ thief: one, status: thiefStatus(one, NOW, 'SoIM') }));
    assert.deepEqual(newlyFair(new Set(), listed).map(({ thief: one }) => one.x), [11, 12]); // the reserved ones (ours too) are not
    assert.deepEqual(newlyFair(new Set([listed[1].thief.id]), listed).map(({ thief: one }) => one.x), [12]); // one seen already is not again
    assert.deepEqual(newlyFair(new Set(listed.map(({ thief: one }) => one.id)), listed), []);
    const later = listed.map(({ thief: one }) => ({ thief: one, status: thiefStatus(one, NOW + HOUR, 'SoIM') })); // an hour on, the first and ours turned fair game
    assert.deepEqual(newlyFair(new Set(), later).map(({ thief: one }) => one.x), [10, 11, 12, 13]);
    const withheld = listed.map(({ thief: one, status }) => ({ thief: one.x === 11 ? { ...one, hidden: true } : one, status }));
    assert.deepEqual(newlyFair(new Set(), withheld).map(({ thief: one }) => one.x), [12]); // no alert while there is no place to go to
});

test('allianceCounts: the thieves per alliance, the most first, then by tag, those without one last among equals', () => {
    const thieves = ['D', '', 'C', 'B', 'C'].map((tag) => ({ tag }));
    assert.deepEqual(allianceCounts(thieves), [{ tag: 'C', n: 2 }, { tag: 'B', n: 1 }, { tag: 'D', n: 1 }, { tag: '', n: 1 }]);
    assert.deepEqual(allianceCounts([]), []);
});

test('the dismissed thieves are read leniently and the ones that are gone are dropped', () => {
    assert.deepEqual(parseDismissed(JSON.stringify({ a: NOW + 1, b: NOW - 1, c: 'x', d: null }), NOW), { a: NOW + 1 });
    assert.deepEqual(parseDismissed(JSON.stringify({ a: NOW + 1, b: NOW - 1 }), 0), { a: NOW + 1, b: NOW - 1 }); // 0: only broken entries go (the page prunes by the server's clock)
    assert.deepEqual([null, undefined, '', '{', '[1]', '"x"', '5', 'null'].map((text) => parseDismissed(text, NOW)), Array(8).fill({}));
    assert.deepEqual(pruneDismissed({ a: NOW, b: NOW + 5 }, NOW), { b: NOW + 5 }); // a thief whose time is now is gone
});

test('the level filter offers every level of the game and hides the thieves outside the range chosen, never one it cannot judge', () => {
    assert.deepEqual(LEVEL_STEPS, [...LEVELS.values()]);
    const none = ['', null, undefined, 'x', '0', '7', '62', '105'];
    assert.deepEqual(none.map(parseMinLevel), Array(none.length).fill(null));
    assert.deepEqual(none.map(parseMaxLevel), Array(none.length).fill(null));
    assert.deepEqual(['5', '10', '100'].map(parseMinLevel), [null, 10, 100]); // the lowest step leaves nothing out
    assert.deepEqual(['5', '40', '95', '100'].map(parseMaxLevel), [5, 40, 95, null]); // so does the highest; a saved choice of the old filter stays
    assert.deepEqual([35, 40, 50, 60, 65].map((level) => withinLevels({ level }, 40, 60)), [false, true, true, true, false]);
    assert.ok(withinLevels({ level: 50 }, 50, 50));
    assert.ok(withinLevels({ level: 100 }, 10, null) && withinLevels({ level: 5 }, null, 10) && !withinLevels({ level: 5 }, 10, null));
    assert.ok(withinLevels({ level: null }, 40, 60)); // a level that isn't known is not hidden
});

test('every level has its herbs, more the higher it is, written short', () => {
    assert.deepEqual([...HERBS.keys()], LEVEL_STEPS);
    const amounts = LEVEL_STEPS.map(herbsOf);
    assert.ok(amounts.every((amount, i) => i === 0 || amount > amounts[i - 1]));
    assert.equal(herbsOf(55), 1_053_000);
    assert.equal(herbsOf(null), null);
    assert.equal(herbsOf(57), null);
    assert.deepEqual([702_000, 1_003_000, 1_053_000, 1_504_000].map(fmtHerbs), ['702K', '1.00M', '1.05M', '1.50M']);
    assert.equal(new Set(amounts.map(fmtHerbs)).size, amounts.length); // short, but no two levels read the same
});

test('the counts read right in every language', () => {
    const count = (code, n) => translate({ en: dictionary('en'), [code]: dictionary(code) }, code, 'summary.count', { n });
    assert.deepEqual([1, 2].map((n) => count('en', n)), ['1 thief on the map', '2 thieves on the map']);
    assert.deepEqual([1, 5].map((n) => count('de', n)), ['1 Dieb auf der Karte', '5 Diebe auf der Karte']);
    assert.deepEqual([1, 3, 5, 21].map((n) => count('ru', n)), ['1 вор на карте', '3 вора на карте', '5 воров на карте', '21 вор на карте']);
});

test('the page is headed as the masthead names it, and it is a page of the map group that needs the view password', () => {
    for (const code of ['en', 'de', 'ru']) assert.equal(dictionary(code).header.title, JSON.parse(read(`../shell/i18n/${code}.json`)).pages.thieves.name, code);
    assert.deepEqual(PAGES.find((page) => page.key === 'thieves'), { key: 'thieves', href: '/thieves/', level: 'view' });
    assert.ok(read('index.html').includes('data-requires="view"'));
});
