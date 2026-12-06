import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_AVATAR, SECONDS_PER_UNIT, ageParts, avatarSrc, durationParts, fmt, fmtCoords, fmtDistance, fmtPower, dominantResource, isHttpsUrl, mapTargets, targetUrl, travelSeconds } from '../public/format.js';
import { LANGUAGES, lookup, pickLanguage, translate } from '../public/i18n.js';

const RESOURCES = ['grain', 'herb', 'timber'];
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
        for (const unit of ['min', 'hour', 'day']) {
            const forms = Object.keys(dictionary(code).age[unit]);
            for (const form of needed) assert.ok(forms.includes(form), `${code}.json age.${unit} lacks "${form}"`);
        }
    }
});

/**
 * The text of an HTML document outside its tags and comments, and without the contents of `script`, `style` and `title`.
 * A scan, not a regex clean-up: nothing is removed and then trusted, so no fragment can be glued together by the removal
 * (the same helper as in squad_ranking's tests; the tools share no code).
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
    // glued-together tags are the case a regex clean-up gets wrong: here what is not inside a tag is simply read as text
    assert.equal(textOutsideTags('<scr<script>ipt>alert(1)</script>'), 'ipt>alert(1)');
    assert.equal(textOutsideTags('text <unterminated'), 'text ');
});

test('index.html holds no text, and every text key the page script uses exists', () => {
    const html = read('index.html');
    assert.equal(textOutsideTags(html).trim(), '', 'index.html must hold no text; it comes from i18n/*.json');
    const english = dictionary('en');
    const used = new Set();
    for (const file of ['app.js', 'map.js']) for (const [, key] of read(file).matchAll(/\bt\('([\w.]+)'/g)) used.add(key);
    // the keys made of a variable: ratio.<resource>, age.<unit>, error.<what the Worker says>
    for (const key of ['card.shielded', 'age.min', 'age.hour', 'age.day', 'duration.h', 'duration.min', 'duration.s']) used.add(key);
    for (const resource of RESOURCES) used.add(`ratio.${resource}`);
    for (const key of used) assert.notEqual(lookup(english, key), undefined, `en.json lacks ${key}`);
});

test('every error the Worker answers with has a text', () => {
    const source = readFileSync(join(PUBLIC, '..', 'src', 'index.js'), 'utf8');
    const names = new Set([...source.matchAll(/fail\('(\w+)'/g)].map((m) => m[1]));
    for (const name of ['tracker_rejected', 'tracker_limit', 'lookup_failed', 'cooldown']) names.add(name);
    // no text: a cooldown comes with the list (the button waits), an unauthorized call shows the login
    names.delete('cooldown');
    names.delete('unauthorized');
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

test('number formats: apostrophe thousands, point decimals', () => {
    assert.equal(fmt(94150367), "94'150'367");
    assert.equal(fmt(999), '999');
    assert.equal(fmtPower(189_600_000), '189.6M');
    assert.equal(fmtPower(1_250_000_000), '1.25B');
    assert.equal(fmtPower(52_300), '52.3K');
    assert.equal(fmtPower(null), '—');
    assert.equal(fmtDistance(1234.56), "1'234.6");
    assert.equal(fmtDistance(0), '0.0');
});

test('isHttpsUrl accepts https links only', () => {
    assert.ok(isHttpsUrl('https://phs-image.globallap.com/a.jpg'));
    assert.ok(!isHttpsUrl('http://example.test/a.jpg'));
    assert.ok(!isHttpsUrl('javascript:alert(1)'));
    assert.ok(!isHttpsUrl('https://a.test/"onerror="x'));
    assert.ok(!isHttpsUrl(null));
});

test('ageParts: the largest whole unit, a minute at least', () => {
    assert.deepEqual(ageParts(10), { unit: 'min', n: 1 });
    assert.deepEqual(ageParts(20 * 60), { unit: 'min', n: 20 });
    assert.deepEqual(ageParts(3 * 3600 + 59), { unit: 'hour', n: 3 });
    assert.deepEqual(ageParts(2 * 86400), { unit: 'day', n: 2 });
    assert.deepEqual(ageParts(-5), { unit: 'min', n: 1 });
});

test('avatarSrc: the avatar link, the relative default head of the tracker, the head of the icon id, else the default', () => {
    assert.equal(avatarSrc('https://phs-image.globallap.com/a.jpg', 90001), 'https://phs-image.globallap.com/a.jpg');
    assert.equal(avatarSrc('/static/avatars/head_90001.png', 90001), 'https://lastasylumtracker.com/static/avatars/head_90001.png');
    assert.equal(avatarSrc('', 90005), 'https://lastasylumtracker.com/static/avatars/head_90005.png');
    assert.equal(avatarSrc(null, -1), DEFAULT_AVATAR);
    assert.equal(avatarSrc(undefined, undefined), DEFAULT_AVATAR);
    assert.equal(DEFAULT_AVATAR, 'https://lastasylumtracker.com/static/avatars/head_90001.png');
});

test('avatarSrc never builds an address out of something else than an https link or a /static/ path', () => {
    for (const bad of ['http://example.test/a.png', 'javascript:alert(1)', '//evil.test/a.png', '/static/../secret', '/other/a.png', '/static/a b.png']) {
        assert.equal(avatarSrc(bad, null), DEFAULT_AVATAR, bad);
    }
});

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

test('durationParts: the largest two units, a unit left out where it is 0', () => {
    assert.deepEqual(durationParts(170), [['min', 2], ['s', 50]]);
    assert.deepEqual(durationParts(180), [['min', 3]]);
    assert.deepEqual(durationParts(45), [['s', 45]]);
    assert.deepEqual(durationParts(0), [['s', 0]]);
    assert.deepEqual(durationParts(3900), [['h', 1], ['min', 5]]);
    assert.deepEqual(durationParts(7200 + 59), [['h', 2]]);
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
