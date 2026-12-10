import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { PRO_COOLDOWN_SEC, SERVER_OFFSET_HOURS, mapUrl, parseServer, positionAt, searchWithServer, serverClock, serverFromSearch, updateKind } from '../../public/caravans/format.js';
import { lookup, translate } from '../../public/shell/i18n.js';
import { PAGES } from '../../public/shell/pages.js';
import { DEFAULT_BOUNDS } from '../../public/shell/map.js';

const PUBLIC = fileURLToPath(new URL('../../public/caravans/', import.meta.url));
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const pageScripts = () => read('app.js') + read('../shell/map-update.js'); // the page and the update line it shares with the thieves page
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));

/** Every leaf of a dictionary as `[path, text]`. */
function leaves(node, path = []) {
    if (typeof node === 'string') return [[path.join('.'), node]];
    return Object.entries(node).flatMap(([key, value]) => leaves(value, [...path, key]));
}

test('every text of en.json is used by the page', () => {
    const script = pageScripts();
    const dynamic = ['table.', 'duration.', 'age.', 'error.']; // used through a variable
    for (const [path] of leaves(dictionary('en'))) {
        const key = path.replace(/\.(zero|one|two|few|many|other)$/, '');
        if (dynamic.some((prefix) => key.startsWith(prefix))) continue;
        assert.ok(script.includes(`'${key}'`), `${key} is in en.json but the page never asks for it`);
    }
});

test('the counts read right in every language', () => {
    const count = (code, n) => translate({ en: dictionary('en'), [code]: dictionary(code) }, code, 'summary.count', { n });
    assert.deepEqual([1, 2].map((n) => count('en', n)), ['1 Pumpkin Caravan on the way', '2 Pumpkin Caravans on the way']);
    assert.deepEqual([1, 5].map((n) => count('de', n)), ['1 Kürbis-Karawane unterwegs', '5 Kürbis-Karawanen unterwegs']);
    assert.deepEqual([1, 3, 5, 21].map((n) => count('ru', n)), ['1 тыквенный караван в пути', '3 тыквенных каравана в пути', '5 тыквенных караванов в пути', '21 тыквенный караван в пути']);
});

test('serverClock: the game\'s server time is UTC−2, written as HH:MM ST', () => {
    const at = (iso) => serverClock(Date.parse(iso));
    assert.equal(SERVER_OFFSET_HOURS, -2);
    assert.equal(at('2026-12-05T18:08:06Z'), '16:08 ST');
    assert.equal(at('2026-12-06T01:15:00Z'), '23:15 ST'); // the day before on the server's calendar
    assert.equal(at('2026-12-06T02:00:00Z'), '00:00 ST'); // the game's reset
    assert.equal(at('2026-07-01T01:59:00Z'), '23:59 ST'); // no daylight saving
});

test('positionAt: on the straight line from the start to the destination, by the time passed', () => {
    const caravan = { from: { x: 100, y: 800 }, to: { x: 900, y: 200 }, departedAt: 1000, arrivesAt: 3000 };
    assert.deepEqual(positionAt(caravan, 1000), { x: 100, y: 800, progress: 0 });
    assert.deepEqual(positionAt(caravan, 2000), { x: 500, y: 500, progress: 0.5 });
    assert.deepEqual(positionAt(caravan, 2500), { x: 700, y: 350, progress: 0.75 });
    assert.deepEqual(positionAt(caravan, 3000), { x: 900, y: 200, progress: 1 });
    // before it left or after it arrived: the start / the destination, never beyond
    assert.equal(positionAt(caravan, 0).x, 100);
    assert.deepEqual(positionAt(caravan, 99_999), { x: 900, y: 200, progress: 1 });
    // a caravan that arrives when it leaves is at its destination
    assert.deepEqual(positionAt({ ...caravan, arrivesAt: 1000 }, 1000), { x: 900, y: 200, progress: 1 });
});

test('the map is a square of 0 to 1000 each way, with the playable squares 1 to 999, like the game world', () => {
    assert.deepEqual({ ...DEFAULT_BOUNDS }, { min: 1, max: 1000 });
});

test('server 127 has a page of its own (visitors.html) instead of a bubble, and the masthead lists both', () => {
    const script = read('app.js');
    const home = readFileSync(join(PUBLIC, '..', '..', 'wrangler.toml'), 'utf8').match(/^SERVER = "(\d+)"$/m)[1]; // our own server is set there, nowhere else
    assert.ok(!/\b127\b/.test(script.replace(/\/\/.*$/gm, '')), 'the page script names no server of its own');
    assert.ok(!script.match(/const SHORTCUT_SERVERS = \[([^\]]*)\]/)[1].split(',').map((n) => n.trim()).includes(home));
    const [caravans, visitors] = [read('index.html'), read('visitors.html')];
    assert.ok(caravans.includes('<body data-page="caravans">') && visitors.includes('<body data-page="visitors">'));
    assert.ok(caravans.includes('id="find"') && !visitors.includes('id="find"'), 'no server to pick on the visitors page');
    assert.deepEqual(PAGES.filter((page) => page.href.startsWith('/caravans/')).map((page) => page.key), ['caravans', 'visitors']);
});

test('the caravans page is headed as the masthead names it', () => {
    for (const code of ['en', 'de', 'ru']) assert.equal(dictionary(code).header.title, JSON.parse(read(`../shell/i18n/${code}.json`)).pages.caravans.name, code);
});

test("the visitors page is titled as the masthead names it in every language, with no server number in it (the server is the profile's)", () => {
    for (const code of ['en', 'de', 'ru']) {
        const menu = JSON.parse(read(`../shell/i18n/${code}.json`)).pages.visitors.name;
        assert.equal(dictionary(code).header.visitors_title, menu, code);
        assert.ok(!menu.includes('{server}') && !menu.includes('#'), code);
    }
    assert.equal(dictionary('en').header.visitors_title, 'Alliances & Visitors');
});

test('the counts of the players from other servers read right in every language', () => {
    const count = (code, n) => translate({ en: dictionary('en'), [code]: dictionary(code) }, code, 'summary.foreign_count', { n });
    assert.deepEqual([1, 2].map((n) => count('en', n)), ['1 player from another server', '2 players from other servers']);
    assert.deepEqual([1, 5].map((n) => count('de', n)), ['1 Spieler von einem anderen Server', '5 Spieler von anderen Servern']);
    assert.deepEqual([1, 3, 5, 21].map((n) => count('ru', n)), ['1 игрок с другого сервера', '3 игрока с другого сервера', '5 игроков с другого сервера', '21 игрок с другого сервера']);
});

test('the shortcut servers are the ones asked for, in order', () => {
    const list = read('app.js').match(/const SHORTCUT_SERVERS = \[([^\]]*)\]/)[1];
    assert.deepEqual(list.split(',').map((n) => Number(n)), [98, 100, 107, 110, 113, 118, 125]);
});

test('parseServer takes a whole server number of 1 to 9999 and nothing else', () => {
    assert.deepEqual([127, '127', ' 98 ', '0127', 9999].map(parseServer), [127, 127, 98, 127, 9999]);
    for (const bad of ['', '0', 0, '10000', '-1', '1.5', '12a', 'abc', '1e2', null, undefined, NaN]) assert.equal(parseServer(bad), null, String(bad));
});

test('the selected server is in the address as ?server=, and other parameters stay', () => {
    assert.equal(serverFromSearch('?server=118'), 118);
    assert.equal(serverFromSearch('?a=1&server=98&b=2'), 98);
    for (const bad of ['', '?', '?server=', '?server=abc', '?server=0', '?server=12345', '?kid=127']) assert.equal(serverFromSearch(bad), null, bad);
    assert.equal(searchWithServer('', 127), '?server=127');
    assert.equal(searchWithServer('?server=98', 118), '?server=118');
    assert.equal(searchWithServer('?a=1&server=98&b=2', '125'), '?a=1&server=125&b=2');
});

test('mapUrl: the map page of the tracker for a whole server number, nothing else', () => {
    assert.equal(mapUrl(127), 'https://lastasylumtracker.com/map?kid=127');
    for (const bad of [0, -1, 1.5, '127', '127&x=1', null, undefined, NaN]) assert.equal(mapUrl(bad), null, String(bad));
});

test('updateKind sorts the state of a map update the way the page of the tracker does', () => {
    const status = (extra = {}) => ({ paused: false, outage: false, job: null, cooldownSec: 0, cooldownTotalSec: 1800, ...extra });
    assert.equal(updateKind(status()), 'ready');
    assert.equal(updateKind(status({ cooldownSec: 1700 })), 'cooldown'); // 100 s after the last update: nobody can yet
    assert.equal(updateKind(status({ cooldownSec: 316 }), 0), 'ready'); // what is left now, not what the answer said
    // from 5 minutes after the last update a Pro member can: 'pro' until the 30 minutes are over for everybody
    assert.equal(PRO_COOLDOWN_SEC, 300);
    assert.equal(updateKind(status({ cooldownSec: 1500 })), 'pro');
    assert.equal(updateKind(status({ cooldownSec: 1501 })), 'cooldown');
    assert.equal(updateKind(status({ cooldownSec: 316 })), 'pro');
    assert.equal(updateKind(status({ cooldownSec: 1 })), 'pro');
    assert.equal(updateKind(status({ cooldownSec: 1700, cooldownTotalSec: 300 })), 'cooldown'); // a total of its own
    assert.equal(updateKind(status({ job: { status: 'running', progressPct: 5 }, cooldownSec: 99 })), 'running');
    assert.equal(updateKind(status({ job: { status: 'queued', progressPct: 0 } })), 'queued');
    assert.equal(updateKind(status({ paused: true, job: { status: 'running' } })), 'paused');
    assert.equal(updateKind(status({ outage: true })), 'outage');
    assert.equal(updateKind(status({ outage: true, job: { status: 'running' } })), 'running'); // a job in progress goes on
    assert.equal(updateKind(status({ outage: true, job: { status: 'queued' } })), 'outage');
});

test('every text key the page script uses exists', () => {
    const script = pageScripts();
    const used = new Set([...script.matchAll(/\bt\('([\w.]+)'/g)].map((m) => m[1]));
    for (const [, key] of script.matchAll(/'(update\.\w+)'/g)) used.add(key); // the update's states, by a table
    for (const key of used) assert.notEqual(lookup(dictionary('en'), key), undefined, key);
});

test('every error the Worker answers with has a text', () => {
    const source = readFileSync(join(PUBLIC, '..', '..', 'src', 'tools', 'caravans', 'index.js'), 'utf8');
    const names = new Set([...source.matchAll(/fail\('(\w+)'/g)].map((m) => m[1]));
    for (const name of ['unauthorized', 'forbidden', 'too_many']) if ('caravans' !== 'caravans') names.add(name);
    for (const name of names) {
        if (name === 'not_found' && 'caravans' === 'caravans') continue; // an unknown route: no page asks one
        assert.notEqual(lookup(dictionary('en'), `error.${name}`), undefined, `error.${name}`);
    }
});
