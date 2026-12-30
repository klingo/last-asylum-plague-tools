import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { defence, formatDay, formatMoment, plunderAttempts, sortStats } from '../../public/caravan-rides/format.js';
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
    for (const key of ['date', 'coachman', 'guest', 'defence', 'passengers', 'plundered']) assert.notEqual(lookup(english, `recent.${key}`), undefined, key);
    for (const key of ['player', 'rides', 'vip', 'guard', 'last', 'coachmen', 'guests', 'passengers']) assert.notEqual(lookup(english, `stats.${key}`), undefined, key);
    for (const key of ['plunder_time', 'plunder_player', 'plunder_server', 'plunder_result', 'won', 'lost']) assert.notEqual(lookup(english, `ride.${key}`), undefined, key);
    for (const kind of ['golden', 'regular']) assert.notEqual(lookup(english, `type.${kind}`), undefined, kind);
    for (const role of ['vip', 'guard']) assert.notEqual(lookup(english, `role.${role}`), undefined, role);
    for (const name of ['network', 'not_found', 'generic']) assert.notEqual(lookup(english, `error.${name}`), undefined, name);
});

test('the counts read right in every language', () => {
    const text = (lang, key, n) => translate({ en: dictionary('en'), [lang]: dictionary(lang) }, lang, key, { n, date: 'D', time: 'T', powers: 'P' });
    assert.deepEqual([1, 2].map((n) => text('en', 'ride.attempts', n)), ['1 attempt', '2 attempts']);
    assert.deepEqual([1, 2, 5].map((n) => text('ru', 'ride.attempts', n)), ['1 попытка', '2 попытки', '5 попыток']);
    assert.equal(text('de', 'ride.passengers', 3), '3 Passagiere');
    assert.deepEqual([1, 2, 5].map((n) => text('ru', 'ride.passengers', n)), ['1 пассажир', '2 пассажира', '5 пассажиров']);
    assert.equal(text('en', 'stats.since', 1), 'Everything recorded since D: 1 trip.');
});

test('the page is headed as the masthead names it, needs the view password, and its pictures exist', () => {
    for (const code of ['en', 'de', 'ru']) assert.equal(dictionary(code).header.title, JSON.parse(read(`../shell/i18n/${code}.json`)).pages.caravanRides.name, code);
    assert.match(read('index.html'), /<body[^>]* data-requires="view"/);
    for (const name of ['golden_small', 'regular_small', 'role_vip', 'role_guard']) assert.ok(readFileSync(join(PUBLIC, '..', 'assets', 'caravan-rides', `${name}.png`)).length > 1000, name);
});
