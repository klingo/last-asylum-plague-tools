import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ageParts, fmt, fmtDistance, fmtPower, isHttpsUrl } from '../public/format.js';
import { LANGUAGES, lookup, pickLanguage, translate } from '../public/i18n.js';
import { DEFAULT_RATIO, RESOURCES, rebalance } from '../public/ratio.js';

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

test('index.html holds no text, and every text key the page script uses exists', () => {
    const html = read('index.html');
    const outside = html.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]*>/g, '').trim();
    assert.equal(outside, '', 'index.html must hold no text; it comes from i18n/*.json');
    const english = dictionary('en');
    const used = new Set();
    for (const [, key] of read('app.js').matchAll(/\bt\('([\w.]+)'/g)) used.add(key);
    // the keys made of a variable: card.<shield>, ratio.<resource>, age.<unit>, error.<what the Worker says>
    for (const key of ['card.shielded', 'card.unshielded', 'age.min', 'age.hour', 'age.day']) used.add(key);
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

test('rebalance keeps three whole numbers adding up to 100', () => {
    for (const key of RESOURCES) {
        for (let value = 0; value <= 100; value += 7) {
            const next = rebalance({ grain: 50, timber: 30, herb: 20 }, key, value);
            assert.equal(next.grain + next.timber + next.herb, 100, `${key} ${value}`);
            assert.equal(next[key], value);
            assert.ok(RESOURCES.every((r) => Number.isInteger(next[r]) && next[r] >= 0));
        }
    }
});

test('rebalance shares what is left in proportion, and evenly when both others are 0', () => {
    assert.deepEqual(rebalance({ grain: 50, timber: 30, herb: 20 }, 'grain', 80), { grain: 80, timber: 12, herb: 8 });
    assert.deepEqual(rebalance({ grain: 100, timber: 0, herb: 0 }, 'grain', 40), { grain: 40, timber: 30, herb: 30 });
    assert.deepEqual(rebalance({ grain: 100, timber: 0, herb: 0 }, 'timber', 51), { grain: 49, timber: 51, herb: 0 });
    assert.deepEqual(rebalance(DEFAULT_RATIO, 'herb', 150), { grain: 0, timber: 0, herb: 100 });
    assert.deepEqual(rebalance(DEFAULT_RATIO, 'herb', -5), { grain: 51, timber: 49, herb: 0 });
});

test('the default ratio is a valid share', () => {
    assert.equal(DEFAULT_RATIO.grain + DEFAULT_RATIO.timber + DEFAULT_RATIO.herb, 100);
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
