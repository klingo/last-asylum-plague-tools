import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { defence, defencePower, defenceScale, formatDay, formatMoment, naturalDirection, nextSort, outcome, plunderAttempts, relativeDay, share, sortStats } from '../../public/caravan-rides/format.js';
import { lookup, translate } from '../../public/shell/i18n.js';

const PUBLIC = fileURLToPath(new URL('../../public/caravan-rides/', import.meta.url));
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));

const row = (uid, name, rides, last) => ({ uid, name, rides, last });

test('the statistics are sorted by rides, the newest last ride breaking a tie, or by the last ride, the rides breaking a tie; then by name', () => {
    const rows = [row(1, 'Bob', 5, 100), row(2, 'Amy', 7, 50), row(3, 'Cy', 5, 200), row(4, 'Al', 5, 200)];
    assert.deepEqual(sortStats(rows, 'rides').map((r) => r.name), ['Amy', 'Al', 'Cy', 'Bob']);
    assert.deepEqual(sortStats(rows, 'last').map((r) => r.name), ['Al', 'Cy', 'Bob', 'Amy']);
    assert.deepEqual(sortStats(rows, undefined).map((r) => r.name), ['Amy', 'Al', 'Cy', 'Bob']);
    assert.deepEqual(rows.map((r) => r.name), ['Bob', 'Amy', 'Cy', 'Al']); // the input is left as it was
});

test('the statistics can be sorted by the player, A to Z, the most rides breaking a tie, and each order can be reversed', () => {
    const rows = [row(1, 'Bob', 5, 100), row(2, 'Amy', 7, 50), row(3, 'Cy', 5, 200), row(4, 'Bob', 9, 10)];
    assert.deepEqual(sortStats(rows, 'name').map((r) => r.uid), [2, 4, 1, 3]); // Amy, Bob (9 rides) before Bob (5): two of a name are ordered by rides
    assert.deepEqual(sortStats(rows, 'name', 'asc').map((r) => r.uid), [2, 4, 1, 3]);
    assert.deepEqual(sortStats(rows, 'name', 'desc').map((r) => r.uid), [3, 4, 1, 2]);
    assert.deepEqual(sortStats(rows, 'rides', 'asc').map((r) => r.name), ['Cy', 'Bob', 'Amy', 'Bob']); // the fewest first; the tie of 5 rides stays by the newest ride
    assert.deepEqual(sortStats(rows, 'last', 'asc').map((r) => r.name), ['Bob', 'Amy', 'Bob', 'Cy']);
    assert.deepEqual(rows.map((r) => r.uid), [1, 2, 3, 4]);
    const guests = [{ ...row(1, 'Bob', 5, 100), vip: 1, guard: 4 }, { ...row(2, 'Amy', 7, 50), vip: 5, guard: 2 }, { ...row(3, 'Cy', 3, 200), vip: 3, guard: 0 }];
    assert.deepEqual(sortStats(guests, 'vip').map((r) => r.name), ['Amy', 'Cy', 'Bob']); // the VIP rides, the most first
    assert.deepEqual(sortStats(guests, 'guard').map((r) => r.name), ['Bob', 'Amy', 'Cy']);
    assert.deepEqual(sortStats(guests, 'guard', 'asc').map((r) => r.name), ['Cy', 'Amy', 'Bob']);
    assert.deepEqual(sortStats([row(1, 'Bob', 5, 100), row(2, 'Amy', 5, 50)], 'vip').map((r) => r.name), ['Bob', 'Amy']); // no counts: the rides, then the last ride
    assert.deepEqual(sortStats([row(1, 'Zoë', 1, 1), row(2, 'Ärger', 1, 1), row(3, 'Anna', 1, 1)], 'name', 'asc', 'de').map((r) => r.name), ['Anna', 'Ärger', 'Zoë']); // the language's own order
});

test('a click on a column head chooses it in its natural direction, a second one turns it round', () => {
    assert.equal(naturalDirection('name'), 'asc');
    assert.equal(naturalDirection('rides'), 'desc');
    assert.equal(naturalDirection('last'), 'desc');
    const rides = { by: 'rides', dir: 'desc' };
    assert.deepEqual(nextSort(rides, 'rides'), { by: 'rides', dir: 'asc' });
    assert.deepEqual(nextSort({ by: 'rides', dir: 'asc' }, 'rides'), { by: 'rides', dir: 'desc' });
    assert.deepEqual(nextSort(rides, 'name'), { by: 'name', dir: 'asc' });
    assert.deepEqual(nextSort(nextSort(rides, 'name'), 'name'), { by: 'name', dir: 'desc' });
    assert.deepEqual(nextSort(nextSort(rides, 'name'), 'last'), { by: 'last', dir: 'desc' }); // another column starts afresh
});

test('every plunder attempt counts, the failed ones too, and the successful ones are the tracker\'s count', () => {
    const attempt = (won) => ({ won });
    assert.deepEqual(plunderAttempts({ timesPlundered: 0, plunders: [attempt(false), attempt(false)] }), { attempts: 2, won: 0 });
    assert.deepEqual(plunderAttempts({ timesPlundered: 1, plunders: [attempt(true), attempt(false), attempt(false)] }), { attempts: 3, won: 1 });
    assert.deepEqual(plunderAttempts({ timesPlundered: 2, plunders: [] }), { attempts: 2, won: 2 }); // a count without its list
    assert.deepEqual(plunderAttempts({ timesPlundered: null, plunders: [attempt(true), attempt(false)] }), { attempts: 2, won: 1 }); // a list without a count
    assert.deepEqual(plunderAttempts({ timesPlundered: 0, plunders: [] }), { attempts: 0, won: 0 });
});

test('a trip is defended by its guard squads, or by the coachman where it has none (a VIP as the guest)', () => {
    assert.deepEqual(defence({ squads: [3, 2, 1], coachman: { power: 9 } }), { squads: [3, 2, 1] });
    assert.deepEqual(defence({ squads: [], coachman: { power: 9 } }), { coachman: 9 });
    assert.equal(defence({ squads: [], coachman: { power: null } }), null);
    assert.equal(defence({ squads: [], coachman: null }), null);
});

test('a trip ended as defended, plundered or not attacked at all', () => {
    const attempt = (won) => ({ won });
    assert.equal(outcome({ timesPlundered: 0, plunders: [] }), 'none');
    assert.equal(outcome({ timesPlundered: 0, plunders: [attempt(false), attempt(false)] }), 'defended'); // attacked, and every attempt failed
    assert.equal(outcome({ timesPlundered: 1, plunders: [attempt(true), attempt(false)] }), 'plundered');
    assert.equal(outcome({ timesPlundered: 2, plunders: [] }), 'plundered'); // a count without its list
    assert.equal(outcome({ timesPlundered: null, plunders: [attempt(false)] }), 'defended'); // a list without a count
});

test('a defence is one number, the guard squads\' total or the coachman\'s power, and the bars are its share of the strongest', () => {
    assert.deepEqual(defencePower({ squads: [3, 2, 1], guardPower: 6, coachman: { power: 9 } }), { power: 6, guard: true });
    assert.deepEqual(defencePower({ squads: [3, 2, 1], guardPower: null, coachman: { power: 9 } }), { power: 6, guard: true }); // the squads added up
    assert.deepEqual(defencePower({ squads: [], guardPower: null, coachman: { power: 9 } }), { power: 9, guard: false });
    assert.equal(defencePower({ squads: [], guardPower: null, coachman: null }), null);
    const rides = [{ squads: [3, 2, 1], guardPower: 6, coachman: null }, { squads: [], guardPower: null, coachman: { power: 9 } }, { squads: [], coachman: null }];
    assert.equal(defenceScale(rides), 9);
    assert.equal(defenceScale([{ squads: [], coachman: null }]), 0);
    assert.equal(share(3, 6), 0.5);
    assert.equal(share(9, 6), 1); // never past the full bar
    assert.equal(share(3, 0), 0);
    assert.equal(share(NaN, 6), 0);
});

test('a last ride reads as how long ago it was, by the viewer\'s calendar days', () => {
    const now = new Date(2026, 11, 30, 15, 0).getTime();
    const ago = (days, hour = 9) => new Date(2026, 11, 30 - days, hour, 0).getTime() / 1000;
    assert.equal(relativeDay(ago(0, 1), now, 'en'), 'today'); // also the night before: a day is a calendar day
    assert.equal(relativeDay(ago(1, 23), now, 'en'), 'yesterday');
    assert.equal(relativeDay(ago(3), now, 'en'), '3 days ago');
    assert.equal(relativeDay(ago(13), now, 'en'), '13 days ago');
    assert.match(relativeDay(ago(14), now, 'en'), /^2 wk/);
    assert.match(relativeDay(ago(35), now, 'en'), /^5 wk/);
    assert.match(relativeDay(ago(70), now, 'en'), /^2 mo/);
    assert.match(relativeDay(ago(400), now, 'en'), /yr/);
    assert.equal(relativeDay(ago(-2), now, 'en'), 'today'); // a moment ahead of the clock
    assert.equal(relativeDay(ago(1), now, 'de'), 'gestern');
});

test('a moment is the viewer\'s own date and time, a day their own date with the year', () => {
    assert.match(formatMoment(Date.UTC(2026, 11, 20, 12, 5) / 1000, 'en'), /Dec/);
    assert.match(formatDay(Date.UTC(2026, 11, 20, 12, 5) / 1000, 'en'), /2026/);
});

test('every text key the page script uses exists, and every text of en.json is used', () => {
    const script = read('app.js');
    const english = dictionary('en');
    const used = new Set([...script.matchAll(/\bt\(\s*'([\w.]+)'/g)].map((m) => m[1]));
    for (const [, key] of script.matchAll(/'(\w+\.\w+)'/g)) if (lookup(english, key) !== undefined) used.add(key); // a key chosen by a condition
    for (const [, key] of script.matchAll(/t\(`([\w.]+)\.\$\{/g)) used.add(`${key}.*`); // a key made of a variable: type.*, role.*, stats.*, error.*
    for (const key of used) if (!key.endsWith('.*')) assert.notEqual(lookup(english, key), undefined, key);
    const dynamic = ['type.', 'role.', 'stats.', 'error.', 'ride.', 'recent.']; // the columns, the kinds and the errors are chosen by name
    const walk = (node, prefix = '') => Object.entries(node).flatMap(([key, value]) => (typeof value === 'object' && !('other' in value) ? walk(value, `${prefix}${key}.`) : [`${prefix}${key}`]));
    for (const key of walk(english)) assert.ok(used.has(key) || dynamic.some((start) => key.startsWith(start)), `${key} is not used`);
});

test('every text the columns, kinds and roles name exists', () => {
    const english = dictionary('en');
    for (const key of ['date', 'coachman', 'defence', 'passengers', 'plundered']) assert.notEqual(lookup(english, `recent.${key}`), undefined, key);
    for (const key of ['player', 'rides', 'last', 'coachmen', 'guests', 'passengers', 'sort']) assert.notEqual(lookup(english, `stats.${key}`), undefined, key);
    for (const key of ['outcome_defended', 'outcome_plundered', 'outcome_none', 'attempts', 'attempts_of']) assert.notEqual(lookup(english, `ride.${key}`), undefined, key); // the chip, by the outcome's name
    for (const key of ['plunder_time', 'plunder_player', 'plunder_server', 'plunder_result', 'no_attempts']) assert.notEqual(lookup(english, `ride.${key}`), undefined, key);
    for (const kind of ['golden', 'regular']) assert.notEqual(lookup(english, `type.${kind}`), undefined, kind);
    for (const role of ['vip', 'guard']) assert.notEqual(lookup(english, `role.${role}`), undefined, role);
    for (const name of ['network', 'not_found', 'generic']) assert.notEqual(lookup(english, `error.${name}`), undefined, name);
});

test('the counts read right in every language', () => {
    const text = (lang, key, n) => translate({ en: dictionary('en'), [lang]: dictionary(lang) }, lang, key, { n, won: 'P', date: 'D', time: 'T', powers: 'P' });
    assert.deepEqual([1, 2].map((n) => text('en', 'ride.attempts', n)), ['1 attempt', '2 attempts']);
    assert.deepEqual([1, 2, 5].map((n) => text('ru', 'ride.attempts', n)), ['1 попытка', '2 попытки', '5 попыток']);
    assert.deepEqual([1, 2].map((n) => text('en', 'ride.attempts_of', n)), ['P of 1 attempt', 'P of 2 attempts']);
    assert.equal(text('de', 'ride.passengers', 3), '3 Passagiere');
    assert.deepEqual([1, 2, 5].map((n) => text('ru', 'ride.passengers', n)), ['1 пассажир', '2 пассажира', '5 пассажиров']);
    assert.deepEqual([1, 2, 5].map((n) => text('ru', 'ride.attempts_of', n)), ['P из 1 попытки', 'P из 2 попыток', 'P из 5 попыток']);
    assert.equal(text('en', 'stats.since', 1), 'Everything recorded since D: 1 trip.');
});

test('the page is headed as the masthead names it, needs the view password, and its pictures exist', () => {
    for (const code of ['en', 'de', 'ru']) assert.equal(dictionary(code).header.title, JSON.parse(read(`../shell/i18n/${code}.json`)).pages.caravanRides.name, code);
    assert.match(read('index.html'), /<body[^>]* data-requires="view"/);
    for (const name of ['golden_small', 'regular_small', 'role_vip', 'role_guard', 'coachman']) assert.ok(readFileSync(join(PUBLIC, '..', 'assets', 'caravan-rides', `${name}.png`)).length > 1000, name);
});
