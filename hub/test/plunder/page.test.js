import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { SECONDS_PER_UNIT, dominantResource, fmtCoords, fmtDistance, mapTargets, sortByShare, targetUrl, travelSeconds } from '../../public/plunder/format.js';
import { lookup } from '../../public/shell/i18n.js';

const PUBLIC = fileURLToPath(new URL('../../public/plunder/', import.meta.url));
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));
const RESOURCES = ['grain', 'herb', 'timber'];

test('targetUrl: the tracker map at the place of the target, their player page without a place, nothing without an id', () => {
    const target = { uid: '127292194943', kid: 127, x: 537, y: 422 };
    assert.equal(targetUrl(target), 'https://lastasylumtracker.com/map?kid=127&x=537&y=422&uid=127292194943');
    assert.equal(targetUrl({ ...target, uid: 127292194943 }), 'https://lastasylumtracker.com/map?kid=127&x=537&y=422&uid=127292194943');
    assert.equal(targetUrl({ ...target, x: null }), 'https://lastasylumtracker.com/player/127292194943');
    assert.equal(targetUrl({ ...target, kid: null }), 'https://lastasylumtracker.com/player/127292194943');
    assert.equal(targetUrl({ ...target, y: '5&evil=1' }), 'https://lastasylumtracker.com/player/127292194943');
    assert.equal(targetUrl({ ...target, uid: '12/../x' }), null);
    assert.equal(targetUrl({ uid: undefined }), null);
});

test('the add form fields are in the order of the resources the bar uses', () => {
    const order = (text, pattern) => [...text.matchAll(pattern)].map((m) => m[1]);
    assert.deepEqual(order(read('index.html'), /id="amount-(\w+)"/g), RESOURCES);
    const script = read('app.js').match(/const RESOURCES = \[([^\]]*)\]/)[1];
    assert.deepEqual(order(script, /'(\w+)'/g), RESOURCES);
});

test('the add form is tabbed name, grain, herb, timber, then the button (source order, no tabindex)', () => {
    const html = read('index.html');
    const form = html.slice(html.indexOf('<form id="add"'), html.indexOf('</form>', html.indexOf('<form id="add"')));
    assert.deepEqual([...form.matchAll(/<(?:input|button)[^>]*id="([\w-]+)"/g)].map((m) => m[1]), ['query', 'amount-grain', 'amount-herb', 'amount-timber', 'add-submit']);
    assert.ok(!/tabindex/i.test(html), 'a tabindex would change the natural tab order');
});

test('travelSeconds: proportional to the distance, 131.7 is the measured 2 min 50 s', () => {
    assert.equal(travelSeconds(131.7), 170);
    assert.equal(travelSeconds(0), 0);
    assert.equal(travelSeconds(263.4), 340);
    assert.ok(Math.abs(SECONDS_PER_UNIT - 1.2908) < 0.0001);
});

test('the dominant resource is the largest share; none for no share or a tie at the top', () => {
    assert.equal(dominantResource({ grain: 50, herb: 30, timber: 20 }), 'grain');
    assert.equal(dominantResource({ grain: 10, herb: 30, timber: 60 }), 'timber');
    assert.equal(dominantResource({ grain: 0, herb: 100, timber: 0 }), 'herb');
    assert.equal(dominantResource({ grain: 50, herb: 50, timber: 0 }), null);
    assert.equal(dominantResource({ grain: 34, herb: 33, timber: 33 }), 'grain');
    assert.equal(dominantResource({ grain: 0, herb: 0, timber: 0 }), null);
    assert.equal(dominantResource(null), null);
});

test('sortByShare: the largest share of the resource first, no share last, ties and no resource keep the order', () => {
    const targets = [
        { uid: '1', ratio: { grain: 20, herb: 50, timber: 30 } },
        { uid: '2', ratio: null },
        { uid: '3', ratio: { grain: 70, herb: 0, timber: 30 } },
        { uid: '4', ratio: { grain: 20, herb: 80, timber: 0 } },
    ];
    const order = (resource) => sortByShare(targets, resource).map((x) => x.uid);
    assert.deepEqual(order('grain'), ['3', '1', '4', '2']);
    assert.deepEqual(order('herb'), ['4', '1', '3', '2']); // a share of 0 is still a known one
    assert.deepEqual(order('timber'), ['1', '3', '4', '2']);
    assert.deepEqual(order(null), ['1', '2', '3', '4']);
    assert.deepEqual(targets.map((x) => x.uid), ['1', '2', '3', '4']); // the list itself stays as the Worker gave it
});

test('the map shows the placed targets of the base\'s kingdom and counts the others', () => {
    const target = (uid, x, y, kid) => ({ uid, x, y, kid });
    const targets = [target('1', 10, 20, 127), target('2', null, null, 127), target('3', 5, 5, 99), target('4', 7, 7, null)];
    const shown = mapTargets(targets, { kid: 127 });
    assert.deepEqual(shown.targets.map((x) => x.uid), ['1', '4']); // no place: not drawn; unknown kingdom: drawn
    assert.equal(shown.others, 1);
    assert.deepEqual(mapTargets(targets, null).targets.map((x) => x.uid), ['1', '3', '4']); // the base's kingdom unknown: all with a place
    assert.equal(mapTargets(targets, null).others, 0);
    assert.equal(fmtCoords(427, 527), 'X 427 : Y 527');
});

test('every text key the page scripts use exists', () => {
    for (const file of ['app.js', 'map.js']) {
        for (const [, key] of read(file).matchAll(/\bt\('([\w.]+)'/g)) assert.notEqual(lookup(dictionary('en'), key), undefined, key);
    }
});

test('every error the Worker answers with has a text', () => {
    const source = readFileSync(join(PUBLIC, '..', '..', 'src', 'tools', 'plunder', 'index.js'), 'utf8');
    const names = new Set([...source.matchAll(/fail\('(\w+)'/g)].map((m) => m[1]));
    for (const name of ['unauthorized', 'forbidden', 'too_many']) if ('plunder' !== 'caravans') names.add(name);
    for (const name of names) {
        if (name === 'not_found' && 'plunder' === 'caravans') continue; // an unknown route: no page asks one
        assert.notEqual(lookup(dictionary('en'), `error.${name}`), undefined, `error.${name}`);
    }
});
