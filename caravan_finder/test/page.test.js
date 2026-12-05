import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_BOUNDS, PRO_COOLDOWN_SEC, SERVER_OFFSET_HOURS, ageParts, durationParts, fmtPower, mapUrl, parseServer, positionAt, searchWithServer, serverClock, serverFromSearch, updateKind } from '../public/format.js';
import { LANGUAGES, lookup, pickLanguage, translate } from '../public/i18n.js';

const PUBLIC = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));

/** Every leaf of a dictionary as `[path, text]`, in file order (a plural object is one entry per form). */
function leaves(node, path = []) {
    if (typeof node === 'string') return [[path.join('.'), node]];
    return Object.entries(node).flatMap(([key, value]) => leaves(value, [...path, key]));
}

test('every language has a file and the other way round', () => {
    assert.deepEqual(
        readdirSync(join(PUBLIC, 'i18n')).sort(),
        LANGUAGES.map(([code]) => `${code}.json`).sort(),
    );
});

test('the dictionaries have the same keys in the same order, and the same {placeholders}', () => {
    const english = leaves(dictionary('en'));
    for (const [code] of LANGUAGES.filter(([c]) => c !== 'en')) {
        const other = leaves(dictionary(code));
        // plural forms differ by language (Russian has few / many): compare the keys without them
        const base = (path) => path.replace(/\.(zero|one|two|few|many|other)$/, '');
        const keys = (list) => [...new Set(list.map(([path]) => base(path)))];
        assert.deepEqual(keys(other), keys(english), `${code}.json: keys differ from en.json`);
        const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
        for (const [path, text] of other) {
            const same = english.find(([p]) => p === path) ?? english.find(([p]) => base(p) === base(path));
            assert.deepEqual(placeholders(text), placeholders(same[1]), `${code}.json ${path}: placeholders differ`);
        }
    }
});

test('a plural text has the forms its language needs', () => {
    for (const [code] of LANGUAGES) {
        const needed = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
        const dict = dictionary(code);
        for (const [name, node] of [['summary.count', dict.summary.count], ['summary.foreign_count', dict.summary.foreign_count], ...['min', 'hour', 'day'].map((u) => [`age.${u}`, dict.age[u]])]) {
            for (const form of needed) assert.ok(Object.keys(node).includes(form), `${code}.json ${name} lacks "${form}"`);
        }
    }
});

/**
 * The text of an HTML document outside its tags and comments, and without the contents of `script`, `style` and `title`.
 * A scan, not a regex clean-up: nothing is removed and then trusted, so no fragment can be glued together by the removal
 * (the same helper as in plunder_watch's tests; the tools share no code).
 */
function textOutsideTags(html) {
    const rawText = ['script', 'style', 'title'];
    let text = '';
    let index = 0;
    while (index < html.length) {
        const open = html.indexOf('<', index);
        if (open < 0) return text + html.slice(index);
        text += html.slice(index, open);
        if (html.startsWith('<!--', open)) {
            const end = html.indexOf('-->', open + 4);
            index = end < 0 ? html.length : end + 3;
            continue;
        }
        const close = html.indexOf('>', open);
        if (close < 0) return text; // a tag that never ends: nothing after it is text
        const name = /^<(\/?)([a-z][a-z0-9-]*)/i.exec(html.slice(open, close));
        index = close + 1;
        if (name && !name[1] && rawText.includes(name[2].toLowerCase())) {
            const end = html.toLowerCase().indexOf(`</${name[2].toLowerCase()}`, index);
            index = end < 0 ? html.length : end; // their content isn't text of the page; the loop reads their closing tag next
        }
    }
    return text;
}

test('the text scan finds the text of a page and nothing else', () => {
    assert.equal(textOutsideTags('<p class="a">hi <b>there</b></p>'), 'hi there');
    assert.equal(textOutsideTags('<title>t</title><style>a > b { }</style><script>if (a < b) {}</script><!-- c <b>x</b> --><p>x</p>'), 'x');
    assert.equal(textOutsideTags('<!doctype html><html lang="en"><body></body></html>'), '');
    assert.equal(textOutsideTags('<scr<script>ipt>alert(1)</script>'), 'ipt>alert(1)');
    assert.equal(textOutsideTags('text <unterminated'), 'text ');
});

test('the pages hold no text, and every text key the page script uses exists', () => {
    for (const page of ['index.html', 'visitors.html']) assert.equal(textOutsideTags(read(page)).trim(), '', `${page} must hold no text; it comes from i18n/*.json`);
    const english = dictionary('en');
    const used = new Set();
    for (const [, key] of read('app.js').matchAll(/\bt\('([\w.]+)'/g)) used.add(key);
    for (const [, key] of read('app.js').matchAll(/'(update\.\w+)'/g)) used.add(key); // the update's states, by a table
    // the keys made of a variable: table.<column>, duration.<unit>, age.<unit>, error.<what the Worker says>
    for (const column of ['number', 'arrives', 'owner', 'now', 'to', 'player', 'home', 'position', 'power']) used.add(`table.${column}`);
    for (const key of ['duration.h', 'duration.min', 'duration.s', 'age.min', 'age.hour', 'age.day']) used.add(key);
    for (const key of used) assert.notEqual(lookup(english, key), undefined, `en.json lacks ${key}`);
});

test('every text of en.json is used by the page', () => {
    const script = read('app.js');
    const dynamic = ['table.', 'duration.', 'age.', 'error.']; // used through a variable
    for (const [path] of leaves(dictionary('en'))) {
        const key = path.replace(/\.(zero|one|two|few|many|other)$/, '');
        if (dynamic.some((prefix) => key.startsWith(prefix))) continue;
        assert.ok(script.includes(`'${key}'`), `${key} is in en.json but the page never asks for it`);
    }
});

test('every error the Worker answers with has a text', () => {
    const source = readFileSync(join(PUBLIC, '..', 'src', 'index.js'), 'utf8');
    const names = new Set([...source.matchAll(/fail\('(\w+)'/g)].map((m) => m[1]));
    names.delete('unauthorized'); // shows the login
    names.delete('not_found'); // no route the page calls
    names.add('network'); // the page's own: no answer at all
    for (const name of names) assert.notEqual(lookup(dictionary('en'), `error.${name}`), undefined, `error.${name}`);
});

test('translate: the language, then English, then the key; plural forms; placeholders', () => {
    const dicts = { en: { a: 'A {x}', n: { one: '{n} day', other: '{n} days' } }, de: { a: 'Ä {x}' } };
    assert.equal(translate(dicts, 'de', 'a', { x: 1 }), 'Ä 1');
    assert.equal(translate(dicts, 'de', 'n', { n: 1 }), '1 day');
    assert.equal(translate(dicts, 'de', 'n', { n: 3 }), '3 days');
    assert.equal(translate(dicts, 'de', 'missing'), 'missing');
    assert.equal(translate(dicts, 'en', 'a'), 'A {x}');
});

test('pickLanguage: a saved choice, else the browser, else English', () => {
    assert.equal(pickLanguage('de', ['ru']), 'de');
    assert.equal(pickLanguage(null, ['fr-CH', 'ru-RU']), 'ru');
    assert.equal(pickLanguage('xx', ['fr']), 'en');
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

test('server 127 has a page of its own (visitors.html) instead of a bubble, and the two pages link to each other', () => {
    const script = read('app.js');
    const home = readFileSync(join(PUBLIC, '..', 'wrangler.toml'), 'utf8').match(/^SERVER = "(\d+)"$/m)[1]; // our own server is set there, nowhere else
    assert.ok(!/\b127\b/.test(script.replace(/\/\/.*$/gm, '')), 'the page script names no server of its own');
    assert.ok(!script.match(/const SHORTCUT_SERVERS = \[([^\]]*)\]/)[1].split(',').map((n) => n.trim()).includes(home));
    const [caravans, visitors] = [read('index.html'), read('visitors.html')];
    assert.ok(caravans.includes('<body data-page="caravans">') && visitors.includes('<body data-page="visitors">'));
    assert.ok(caravans.includes('id="find"') && !visitors.includes('id="find"'), 'no server to pick on the visitors page');
    for (const page of [caravans, visitors]) assert.ok(page.includes('href="./"') && page.includes('href="visitors.html"'));
    assert.ok(caravans.includes('href="./" aria-current="page"') && visitors.includes('href="visitors.html" aria-current="page"'));
});

test('the visitors page is titled by its server in every language', () => {
    for (const code of ['en', 'de', 'ru']) assert.ok(translate({ en: dictionary('en'), [code]: dictionary(code) }, code, 'header.visitors_title', { server: 127 }).startsWith('#127 '), code);
});

test('fmtPower: a might short, plain below a thousand, a dash for none', () => {
    assert.equal(fmtPower(70_232_288), '70.2M');
    assert.equal(fmtPower(189_599_950), '189.6M');
    assert.equal(fmtPower(1_250_000_000), '1.25B');
    assert.equal(fmtPower(52_300), '52.3K');
    assert.equal(fmtPower(999), '999');
    assert.equal(fmtPower(0), '0');
    for (const none of [null, undefined, NaN, 'x']) assert.equal(fmtPower(none), '—');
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

test('durationParts: the largest two units, a unit left out where it is 0', () => {
    assert.deepEqual(durationParts(170), [['min', 2], ['s', 50]]);
    assert.deepEqual(durationParts(180), [['min', 3]]);
    assert.deepEqual(durationParts(45), [['s', 45]]);
    assert.deepEqual(durationParts(-3), [['s', 0]]);
    assert.deepEqual(durationParts(3900), [['h', 1], ['min', 5]]);
    assert.deepEqual(durationParts(7200 + 59), [['h', 2]]);
});

test('ageParts: the largest whole unit, a minute at least', () => {
    assert.deepEqual(ageParts(10), { unit: 'min', n: 1 });
    assert.deepEqual(ageParts(77 * 60), { unit: 'hour', n: 1 });
    assert.deepEqual(ageParts(20 * 60), { unit: 'min', n: 20 });
    assert.deepEqual(ageParts(2 * 86400), { unit: 'day', n: 2 });
    assert.deepEqual(ageParts(-5), { unit: 'min', n: 1 });
});
