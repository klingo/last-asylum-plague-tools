import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { METRICS } from '../public/compare.js';
import { DEFAULT_AVATAR, GEAR_PIECES, avatarSrc, decodeGear, fmt, fmtPower, gearPicture, gearSlotPicture, isHttpsUrl, openPlayerFrom, playerUrl, rarityName, signed, stars } from '../public/format.js';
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
    assert.deepEqual(readdirSync(join(PUBLIC, 'i18n')).sort(), LANGUAGES.map(([code]) => `${code}.json`).sort());
});

test('the dictionaries have the same keys in the same order, and the same {placeholders}', () => {
    const english = leaves(dictionary('en'));
    // plural forms differ by language (Russian has few / many): compare the keys without them
    const base = (path) => path.replace(/\.(zero|one|two|few|many|other)$/, '');
    const keys = (list) => [...new Set(list.map(([path]) => base(path)))];
    for (const [code] of LANGUAGES.filter(([c]) => c !== 'en')) {
        const other = leaves(dictionary(code));
        assert.deepEqual(keys(other), keys(english), `${code}.json: keys differ from en.json`);
        const placeholders = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
        for (const [path, text] of other) {
            const same = english.find(([p]) => p === path) ?? english.find(([p]) => base(p) === base(path));
            assert.deepEqual(placeholders(text), placeholders(same[1]), `${code}.json ${path}: placeholders differ`);
        }
    }
});

/**
 * The text of an HTML document outside its tags and comments, and without the contents of `script`, `style` and `title`.
 * A scan, not a regex clean-up: nothing is removed and then trusted, so no fragment can be glued together by the removal
 * (the same helper as in the other tools' tests; the tools share no code).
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
        if (close < 0) return text;
        const name = /^<(\/?)([a-z][a-z0-9-]*)/i.exec(html.slice(open, close));
        index = close + 1;
        if (name && !name[1] && rawText.includes(name[2].toLowerCase())) {
            const end = html.toLowerCase().indexOf(`</${name[2].toLowerCase()}`, index);
            index = end < 0 ? html.length : end;
        }
    }
    return text;
}

test('the text scan finds the text of a page and nothing else', () => {
    assert.equal(textOutsideTags('<p class="a">hi <b>there</b></p>'), 'hi there');
    assert.equal(textOutsideTags('<title>t</title><style>a > b { }</style><script>if (a < b) {}</script><!-- c <b>x</b> --><p>x</p>'), 'x');
    assert.equal(textOutsideTags('<scr<script>ipt>alert(1)</script>'), 'ipt>alert(1)');
    assert.equal(textOutsideTags('text <unterminated'), 'text ');
});

test('index.html holds no text, and every text key the page script uses exists', () => {
    assert.equal(textOutsideTags(read('index.html')).trim(), '', 'index.html must hold no text; it comes from i18n/*.json');
    const english = dictionary('en');
    const used = new Set();
    for (const [, key] of read('app.js').matchAll(/\bt\('([\w.]+)'/g)) used.add(key);
    // the keys made of a variable
    for (const key of METRICS) {
        used.add(`col.${key}`);
        used.add(`tip.${key}`);
    }
    for (const piece of ['sword', 'armor', 'gauntlets', 'boots']) used.add(`gear.${piece}`);
    for (const slot of ['auto', 'ultimate', 'active', 'passive', 'tenacity']) used.add(`skill.${slot}`);
    for (const key of ['raven.piece', 'raven.set']) used.add(key);
    for (const key of used) assert.notEqual(lookup(english, key), undefined, `en.json lacks ${key}`);
});

test('every error the Worker answers with has a text', () => {
    const source = readFileSync(join(PUBLIC, '..', 'src', 'index.js'), 'utf8');
    const names = new Set([...source.matchAll(/fail\('(\w+)'/g)].map((m) => m[1]));
    names.add('cooldown'); // answered with the list; the page shows it as a notice too
    names.add('no_players');
    names.delete('unauthorized'); // shows the login, no text
    for (const name of names) assert.notEqual(lookup(dictionary('en'), `error.${name}`), undefined, `error.${name}`);
});

test('every dictionary key is used by the page (no dead texts)', () => {
    const app = read('app.js');
    const dynamic = [/^col\./, /^tip\./, /^gear\.(sword|armor|gauntlets|boots)$/, /^skill\./, /^raven\.(piece|set)$/, /^error\./];
    for (const [path] of leaves(dictionary('en'))) {
        const key = path.replace(/\.(one|other)$/, '');
        if (dynamic.some((pattern) => pattern.test(key))) continue;
        assert.ok(app.includes(`'${key}'`) || app.includes(`'${key}',`), `en.json ${key} is not used by app.js`);
    }
});

test('translate: the language, then English, then the key; plural forms; placeholders', () => {
    const dicts = { en: { a: 'A {x}', n: { one: '{n} day', other: '{n} days' } }, de: { a: 'Ä {x}' } };
    assert.equal(translate(dicts, 'de', 'a', { x: 1 }), 'Ä 1');
    assert.equal(translate(dicts, 'de', 'n', { n: 1 }), '1 day');
    assert.equal(translate(dicts, 'de', 'n', { n: 3 }), '3 days');
    assert.equal(translate(dicts, 'de', 'missing'), 'missing');
});

test('pickLanguage: a saved choice, else the browser, else English', () => {
    assert.equal(pickLanguage('de', ['ru']), 'de');
    assert.equal(pickLanguage(null, ['fr-CH', 'ru-RU']), 'ru');
    assert.equal(pickLanguage('xx', ['fr']), 'en');
});

test('number formats: apostrophe thousands, short powers, signed changes', () => {
    assert.equal(fmt(94150367), "94'150'367");
    assert.equal(fmtPower(189_600_000), '189.6M');
    assert.equal(fmtPower(1_250_000_000), '1.25B');
    assert.equal(fmtPower(52_300), '52.3K');
    assert.equal(fmtPower(-2_500_000), '-2.5M');
    assert.equal(fmtPower(null), '—');
    assert.equal(signed(1234), "+1'234");
    assert.equal(signed(-5), '−5');
    assert.equal(signed(0), '0');
    assert.equal(signed(2_500_000, true), '+2.5M');
    assert.equal(stars(50), '10');
    assert.equal(stars(37), '7.4');
    assert.deepEqual(decodeGear(5042), { tier: 5, lv: 42 });
});

test('isHttpsUrl, avatarSrc, playerUrl and openPlayerFrom only let safe values through', () => {
    assert.ok(isHttpsUrl('https://phs-image.globallap.com/a.jpg'));
    for (const bad of ['http://example.test/a.png', 'javascript:alert(1)', '//evil.test/a.png', '/static/../secret', '/other/a.png', '/static/a b.png', null]) assert.ok(!isHttpsUrl(bad), String(bad));
    for (const bad of ['http://example.test/a.png', 'javascript:alert(1)', '//evil.test/a.png', '/static/../secret', '/other/a.png', '/static/a b.png', null]) assert.equal(avatarSrc(bad), DEFAULT_AVATAR, String(bad));
    assert.equal(avatarSrc('/static/avatars/head_90001.png'), DEFAULT_AVATAR);
    assert.equal(avatarSrc('https://phs-image.globallap.com/a.jpg'), 'https://phs-image.globallap.com/a.jpg');
    assert.equal(playerUrl('114509414527'), 'https://lastasylumtracker.com/player/114509414527');
    assert.equal(playerUrl('1/../x'), null);
    assert.equal(openPlayerFrom('?player=123&lang=de'), '123');
    assert.equal(openPlayerFrom('?player=12a'), null);
    assert.equal(openPlayerFrom(''), null);
});

test("gear: the slots and rarities are the game's (Sword, Armor, Gauntlets, Boots; R, SR, SSR, UR) and every picture exists", () => {
    assert.deepEqual(GEAR_PIECES, ['sword', 'armor', 'gauntlets', 'boots']);
    assert.deepEqual([2, 3, 4, 5, 6, 1].map(rarityName), ['R', 'SR', 'SSR', 'UR', null, null]);
    assert.equal(gearPicture(5, 2), 'assets/gear/ur_armor.png');
    assert.equal(gearPicture(4, 4), 'assets/gear/ssr_boots.png');
    assert.equal(gearPicture(6, 1), null);
    assert.equal(gearPicture(5, 5), null);
    assert.equal(gearSlotPicture(3), 'assets/gear/slots/gauntlets.png');
    assert.equal(gearSlotPicture(0), null);
    for (const tier of [2, 3, 4, 5]) for (let slot = 1; slot <= 4; slot++) assert.ok(existsSync(join(PUBLIC, gearPicture(tier, slot))), gearPicture(tier, slot));
    for (let slot = 1; slot <= 4; slot++) assert.ok(existsSync(join(PUBLIC, gearSlotPicture(slot))));
});

test('every CSS variable the stylesheet uses is defined (an undefined colour draws nothing)', () => {
    const css = read('style.css');
    const used = new Set([...css.matchAll(/var\(--([\w-]+)\)/g)].map((m) => m[1]));
    const defined = new Set([...css.matchAll(/^\s*--([\w-]+):/gm)].map((m) => m[1]));
    assert.deepEqual([...used].filter((name) => !defined.has(name)), []);
});

test('skills.json: every picture it names, and the Tenacity one, is in assets/skills/; every hero has names in every language', () => {
    const skills = JSON.parse(read('skills.json'));
    const languages = LANGUAGES.map(([code]) => code);
    assert.ok(Object.keys(skills).length >= 15);
    for (const [hero, bySlot] of Object.entries(skills)) {
        for (const [slot, { name, icon }] of Object.entries(bySlot)) {
            assert.deepEqual(Object.keys(name).sort(), [...languages].sort(), `${hero} slot ${slot}`);
            if (icon) assert.ok(existsSync(join(PUBLIC, 'assets', 'skills', `${icon}.png`)), `${icon}.png`);
        }
    }
    assert.ok(existsSync(join(PUBLIC, 'assets', 'skills', 'tenacity.png')));
});
