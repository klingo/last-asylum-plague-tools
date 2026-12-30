import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SERVER_OFFSET_HOURS, parseServer, positionAt, searchWithServer, serverClock, serverFromSearch } from '../../public/caravans/format.js';
import { SHORTCUT_SERVERS, offered } from '../../public/caravans/servers.js';
import { updateKind } from '../../public/shell/format.js';
import { clock, countdownOf, waitSec } from '../../public/shell/map-countdown.js';
import { lookup, mergeTexts, translate } from '../../public/shell/i18n.js';
import { PAGES } from '../../public/shell/pages.js';
import { DEFAULT_BOUNDS } from '../../public/shell/map.js';

const PUBLIC = fileURLToPath(new URL('../../public/caravans/', import.meta.url));
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const pageScripts = () => read('app.js') + read('../shell/map-update.js') + read('../shell/map-countdown.js') + read('../shell/map-age.js'); // the page and the update line it shares with the thieves page
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));
const withShell = (code) => mergeTexts(JSON.parse(read(`../shell/i18n/${code}.json`)), dictionary(code)); // what the page finds with `t`: its own texts over the shell's

/** Every leaf of a dictionary as `[path, text]`. */
function leaves(node, path = []) {
    if (typeof node === 'string') return [[path.join('.'), node]];
    return Object.entries(node).flatMap(([key, value]) => leaves(value, [...path, key]));
}

test('every text of en.json is used by the page', () => {
    const script = pageScripts();
    const dynamic = ['table.', 'duration.', 'age.', 'error.', 'stale.']; // used through a variable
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
    assert.ok(!SHORTCUT_SERVERS.includes(Number(home)), 'our own server has no bubble');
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

test('the shortcut servers are the ones asked for, in order, and the page takes them from the module the Worker uses', () => {
    assert.deepEqual(SHORTCUT_SERVERS, [98, 100, 107, 110, 113, 118, 125]);
    assert.match(read('app.js'), /import \{ RAID_SERVERS, SHORTCUT_SERVERS, isRaidDay, offered \} from '\.\/servers\.js';/);
});

test('only the bubble servers have caravans, only our own server has visitors, and either may be scanned', () => {
    assert.deepEqual([98, 125, 127, 99].map((kid) => offered('list', kid, 127)), [true, true, false, false]);
    assert.deepEqual([127, 98, 99].map((kid) => offered('foreigners', kid, 127)), [true, false, false]);
    assert.deepEqual([127, 98, 99].map((kid) => offered('update', kid, 127)), [true, true, false]);
    assert.deepEqual([127, 98].map((kid) => offered('foreigners', kid, null)), [false, false]); // our own server not known: no visitors
    for (const bad of [null, undefined, NaN, '98', 98.5]) for (const view of ['list', 'foreigners', 'update', 'thieves']) assert.equal(offered(view, bad, 127), false);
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

test('updateKind sorts the state of a map scan: a job first, then what blocks a new one, then the cooldown', () => {
    const status = (extra = {}) => ({ job: null, cooldownSec: 0, problem: null, budgetUsed: false, ...extra });
    assert.equal(updateKind(status()), 'ready');
    assert.equal(updateKind(status({ cooldownSec: 300 })), 'cooldown');
    assert.equal(updateKind(status({ cooldownSec: 300 }), 0), 'ready'); // what is left now, not what the answer said
    assert.equal(updateKind(status({ job: { status: 'queued' }, cooldownSec: 590 })), 'queued');
    for (const going of ['logging_in', 'scanning', 'saving']) assert.equal(updateKind(status({ job: { status: going } })), 'running');
    assert.equal(updateKind(status({ job: { status: 'done' }, cooldownSec: 500 })), 'cooldown'); // a scan that is over is just a cooldown
    assert.equal(updateKind(status({ job: { status: 'done' } })), 'ready');
    assert.equal(updateKind(status({ job: { status: 'failed' } })), 'failed');
    assert.equal(updateKind(status({ job: { status: 'lost' }, cooldownSec: 500 })), 'failed');
    assert.equal(updateKind(status({ problem: 'game_outage' })), 'outage');
    assert.equal(updateKind(status({ problem: 'map_updates_unavailable' })), 'paused');
    assert.equal(updateKind(status({ problem: 'game_outage', job: { status: 'scanning' } })), 'running'); // a scan that goes on is shown as it is
    assert.equal(updateKind(status({ budgetUsed: true, cooldownSec: 100 })), 'budget');
});

test('every text key the page script uses exists', () => {
    const script = pageScripts();
    const used = new Set([...script.matchAll(/\bt\('([\w.]+)'/g)].map((m) => m[1]));
    for (const [, key] of script.matchAll(/'(update\.\w+)'/g)) used.add(key); // the update's states, by a table
    for (const key of used) assert.notEqual(lookup(withShell('en'), key), undefined, key);
});

test('every error the Worker answers with has a text', () => {
    const tools = join(PUBLIC, '..', '..', 'src', 'tools');
    const source = ['caravans', 'map'].map((tool) => readFileSync(join(tools, tool, 'index.js'), 'utf8')).join('\n'); // the views and the scans the page follows
    const names = new Set([...source.matchAll(/fail\('(\w+)'/g)].map((m) => m[1]));
    for (const name of ['unauthorized', 'forbidden', 'too_many']) if ('caravans' !== 'caravans') names.add(name);
    for (const name of names) {
        if (name === 'not_found' && 'caravans' === 'caravans') continue; // an unknown route: no page asks one
        assert.notEqual(lookup(withShell('en'), `error.${name}`), undefined, `error.${name}`);
    }
});

test('the countdown ring: the time to the next update fills the circle, a scan shows its progress, and what stops it says so', () => {
    const idle = { job: null, cooldownSec: 0, problem: null, budgetUsed: false, nextAutoSec: 150, behindHome: false };
    assert.deepEqual([0, 65, 600, 3599].map(clock), ['0:00', '1:05', '10:00', '59:59']);
    assert.deepEqual(countdownOf(idle, 0, 0), { state: 'counting', fraction: 0.25, main: '2:30', caption: 'update.ring_next' }); // a quarter of ten minutes left
    assert.equal(countdownOf(idle, 0, 30.4).main, '2:00'); // it counts on from the moment the state was read: whole seconds, rounded up
    assert.equal(countdownOf({ ...idle, behindHome: true }, 0, 0).caption, 'update.ring_behind_home');
    assert.deepEqual(countdownOf({ ...idle, nextAutoSec: 0 }, 0, 0), { state: 'starting', fraction: 0, main: '…', caption: 'update.ring_starting' }); // at the end: the next poll starts it
    assert.equal(countdownOf({ ...idle, nextAutoSec: null }, 42, 0).main, '0:42'); // without the Worker's word the wait of the button is what is left
    assert.equal(waitSec({ nextAutoSec: 10 }, 40, 0), 40);
    assert.equal(countdownOf({ ...idle, nextAutoSec: 9999 }, 0, 0).fraction, 1); // never beyond the circle
    assert.equal(countdownOf({ ...idle, nextAutoSec: 300 }, 0, 0).fraction, 0.5); // opened with five minutes left: half full, whatever the interval of the scans
    const manual = { ...idle, nextAutoSec: null, manual: true };
    assert.deepEqual(countdownOf(manual, 0, 0), { state: 'manual', fraction: 0, main: '▶', caption: 'update.ring_manual' }); // a caravan server before its first scan by hand
    assert.deepEqual([countdownOf(manual, 150, 0).main, countdownOf(manual, 150, 0).fraction, countdownOf(manual, 150, 0).caption], ['2:30', 0.25, 'update.ring_manual_wait']); // the wait fills the ring like any other
    const running = { ...idle, nextAutoSec: null, job: { status: 'scanning', progressPct: 40, queuePosition: null, etaSec: 10 } };
    assert.deepEqual(countdownOf(running, 600, 0), { state: 'running', fraction: 0.4, main: '40%', caption: 'update.ring_running' });
    const queued = { ...running, job: { status: 'queued', progressPct: 0, queuePosition: 2, etaSec: 30 } };
    assert.deepEqual([countdownOf(queued, 600, 0).caption, countdownOf(queued, 600, 0).vars], ['update.queued', { position: 2 }]);
    assert.equal(countdownOf({ ...queued, job: { ...queued.job, queuePosition: null } }, 600, 0).caption, 'update.queued_plain');
    for (const [patch, state] of [[{ problem: 'game_outage' }, 'outage'], [{ problem: 'map_updates_unavailable' }, 'paused'], [{ budgetUsed: true }, 'budget']]) {
        const frozen = countdownOf({ ...idle, ...patch }, 0, 0);
        assert.deepEqual([frozen.state, frozen.fraction, frozen.caption], [state, 0, `update.${state === 'paused' ? 'paused' : state}`]);
    }
});
