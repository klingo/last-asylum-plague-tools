/** What every page of the site has in common: its texts, the masthead's pages, the shared formats and the style variables. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { DEFAULT_AVATAR, ageParts, avatarSrc, durationParts, fmt, fmtPower, isHttpsUrl } from '../public/shell/format.js';
import { LANGUAGES, lookup, mergeTexts, pickLanguage, translate } from '../public/shell/i18n.js';
import { hasLanguage } from './languages.js';
import { openPlayer, withOpenPlayer } from '../public/shell/url.js';
import { ageTier, mapAgeBox } from '../public/shell/map-age.js';
import { LISTED, MENU, NAV, PAGES, allows, currentPage, listClass } from '../public/shell/pages.js';
import { textOutsideTags } from './helpers.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const FOLDERS = ['shell', 'squads', 'ranks', 'caravans', 'thieves', 'plunder', 'arena', 'admin', 'leadership', 'furnace', 'territory', 'playerwatch', 'caravan-rides'];
const HTML = ['index.html', 'squads/index.html', 'ranks/index.html', 'caravans/index.html', 'caravans/visitors.html', 'thieves/index.html', 'plunder/index.html', 'arena/index.html', 'admin/index.html', 'leadership/index.html', 'furnace/index.html', 'territory/index.html', 'playerwatch/index.html', 'caravan-rides/index.html'];
const dictionary = (folder, code) => JSON.parse(read(`${folder}/i18n/${code}.json`));

const PLURAL = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);

/** The texts of a dictionary by key; a text with plural forms is one entry whose value is the object. */
function texts(node, prefix = '', out = new Map()) {
    for (const [key, value] of Object.entries(node)) {
        const path = prefix ? `${prefix}.${key}` : key;
        const plural = value !== null && typeof value === 'object' && Object.keys(value).every((form) => PLURAL.has(form));
        if (typeof value === 'string' || plural) out.set(path, value);
        else texts(value, path, out);
    }
    return out;
}

const placeholders = (value) =>
    [...new Set(Object.values(typeof value === 'string' ? { text: value } : value).flatMap((text) => text.match(/\{\w+\}/g) ?? []))].sort();

test('every folder with texts has every language, with the same keys in the same order and the same {placeholders}', () => {
    for (const folder of FOLDERS) {
        const codes = LANGUAGES.map(([code]) => code).filter((code) => hasLanguage(folder, code));
        assert.deepEqual(readdirSync(join(PUBLIC, folder, 'i18n')).sort(), codes.map((code) => `${code}.json`).sort(), folder);
        const english = texts(dictionary(folder, 'en'));
        for (const code of codes) {
            const other = texts(dictionary(folder, code));
            assert.deepEqual([...other.keys()], [...english.keys()], `${folder}/${code}: keys and their order`);
            for (const [key, value] of english) assert.deepEqual(placeholders(other.get(key)), placeholders(value), `${folder}/${code}: ${key}`);
        }
    }
});

test('a text with plural forms has the forms its language needs', () => {
    for (const folder of FOLDERS) {
        for (const [code] of LANGUAGES.filter(([code]) => hasLanguage(folder, code))) {
            const needed = new Intl.PluralRules(code).resolvedOptions().pluralCategories;
            for (const [key, value] of texts(dictionary(folder, code))) {
                if (typeof value === 'string') continue;
                for (const form of needed) assert.ok(form in value, `${folder}/${code}: ${key} lacks "${form}"`);
            }
        }
    }
});

test('the text scan finds the text of a page and nothing else', () => {
    assert.equal(textOutsideTags('<p class="a">hi <b>there</b></p>'), 'hi there');
    assert.equal(textOutsideTags('<title>t</title><style>a > b { }</style><script>if (a < b) {}</script><!-- c <b>x</b> --><p>x</p>'), 'x');
    assert.equal(textOutsideTags('<scr<script>ipt>alert(1)</script>'), 'ipt>alert(1)');
    assert.equal(textOutsideTags('text <unterminated'), 'text ');
});

test('no page holds a text of its own, and each loads the masthead and its files exist', () => {
    for (const file of HTML) {
        const html = read(file);
        assert.equal(textOutsideTags(html).trim(), '', `${file} must hold no text; it comes from i18n/*.json`);
        assert.ok(html.includes('<script type="module" src="/shell/nav.js"></script>'), file);
        assert.ok(html.includes('href="/shell/shell.css"'), file);
        const folder = file.includes('/') ? file.slice(0, file.indexOf('/')) : '';
        for (const [, link] of html.matchAll(/(?:src|href)="([^"#]+\.(?:js|css))"/g)) {
            assert.ok(existsSync(join(PUBLIC, link.startsWith('/') ? link : join(folder, link))), `${file}: ${link}`);
        }
    }
});

test('every relative import of a page script exists', () => {
    for (const folder of ['', ...FOLDERS]) {
        for (const file of readdirSync(join(PUBLIC, folder)).filter((name) => name.endsWith('.js'))) {
            for (const [, from] of read(join(folder, file)).matchAll(/from '(\.[^']+)'/g)) {
                assert.ok(existsSync(join(PUBLIC, folder, from)), `${folder}/${file}: ${from}`);
            }
        }
    }
});

test('the pages that need a password say so, as the masthead lists them', () => {
    for (const page of PAGES.filter((p) => p.key !== 'duel')) {
        const file = page.href.endsWith('/') ? `${page.href.slice(1)}index.html` : `${page.href.slice(1)}.html`;
        const requires = read(file).match(/<body[^>]* data-requires="(\w+)"/)?.[1];
        assert.equal(requires, page.level, file);
    }
});

test('every page of the masthead has a name and a text in every language, and every group a name', () => {
    for (const [code] of LANGUAGES) {
        const dict = dictionary('shell', code);
        for (const page of PAGES) for (const part of ['name', 'text']) assert.equal(typeof lookup(dict, `pages.${page.key}.${part}`), 'string', `${code} ${page.key}`);
        for (const { group } of NAV.filter((entry) => entry.group)) assert.equal(typeof lookup(dict, `groups.${group}`), 'string');
    }
});

test('the masthead uses only texts that exist', () => {
    const english = dictionary('shell', 'en');
    for (const [, key] of read('shell/nav.js').matchAll(/'((?:lock|brand|language|menu)[\w.]*)'/g)) {
        assert.notEqual(lookup(english, key), undefined, key);
    }
    for (const level of ['view', 'action', 'admin']) assert.equal(typeof lookup(english, `lock.level.${level}`), 'string');
    for (const level of ['action', 'admin']) assert.equal(typeof lookup(english, `lock.private_${level}`), 'string');
});

test('the current page is found by its address', () => {
    const key = (path) => currentPage(path)?.key ?? null;
    assert.deepEqual(
        ['/', '/duel/', '/duel/details.html', '/duel/bottom', '/squads/', '/ranks/', '/caravans/', '/caravans/index.html', '/caravans/visitors', '/caravans/visitors.html', '/thieves/', '/plunder/', '/arena/', '/admin/', '/leadership/', '/furnace/', '/territory/', '/playerwatch/'].map(key),
        [null, 'duel', 'duel', 'duel', 'squads', 'ranks', 'caravans', 'caravans', 'visitors', 'visitors', 'thieves', 'plunder', 'arena', 'admin', 'leadership', 'furnace', 'territory', 'playerwatch'],
    );
});

test('only the pages the action and view passwords cannot open are kept off the lists until the level they need is there', () => {
    const kept = (name) => PAGES.filter((page) => listClass(page) === name).map((page) => page.key);
    assert.deepEqual([kept('needs-action'), kept('needs-admin')], [[], ['leadership', 'plunder', 'arena', 'admin']]);
});

test('a hidden page is off the masthead and the home page, but still found by its address', () => {
    assert.deepEqual(PAGES.filter((page) => page.hidden).map((page) => page.key), ['ranks']);
    assert.ok(!LISTED.some((page) => page.key === 'ranks') && LISTED.length === PAGES.length - 1);
    assert.deepEqual(MENU.find((entry) => entry.group === 'alliance').pages.map((page) => page.key), ['duel', 'squads', 'caravanRides', 'leadership']);
    assert.equal(currentPage('/ranks/')?.key, 'ranks');
});

test('the age of the map is fresh under ten minutes, aging under an hour, old after, and unknown without a scan time', () => {
    assert.deepEqual([0, 599, 600, 3599, 3600, 14_400].map(ageTier), ['fresh', 'fresh', 'aging', 'aging', 'old', 'old']);
    assert.deepEqual([null, undefined].map(ageTier), ['unknown', 'unknown']);
    const h = (tag, props, ...kids) => ({ tag, props, kids: kids.filter(Boolean) });
    const box = mapAgeBox(h, { scan: 'Map scan 4 h ago', scanTitle: 'a', read: 'Read just now', readTitle: 'b', tier: 'old', notice: 'kept' });
    assert.equal(box.props.className, 'map-age tier-old');
    assert.deepEqual(box.kids.map((kid) => kid.props.className), ['map-age-scan', 'map-age-read muted small', 'map-age-notice']);
    assert.equal(mapAgeBox(h, { scan: 's', read: 'r', tier: 'fresh' }).kids.length, 2); // no notice, no third line
});

test('a level allows its own pages and those below', () => {
    assert.ok(allows('public') && allows('view', 'view') && allows('action', 'view') && allows('action', 'action'));
    assert.ok(allows('admin', 'view') && allows('admin', 'action') && allows('admin', 'admin') && allows('action', 'action'));
    assert.ok(!allows('public', 'view') && !allows('view', 'action') && !allows('action', 'admin'));
});

test('translate: the language, then English, then the key; plural forms; placeholders', () => {
    const dicts = {
        en: { a: 'Hello {name}', n: { one: '{n} day', other: '{n} days' }, only: 'English only' },
        ru: { n: { one: '{n} день', few: '{n} дня', many: '{n} дней', other: '{n} дня' } },
    };
    assert.equal(translate(dicts, 'en', 'a', { name: 'Anna' }), 'Hello Anna');
    assert.equal(translate(dicts, 'en', 'a'), 'Hello {name}');
    assert.deepEqual([1, 3, 5, 21].map((n) => translate(dicts, 'ru', 'n', { n })), ['1 день', '3 дня', '5 дней', '21 день']);
    assert.equal(translate(dicts, 'ru', 'only'), 'English only');
    assert.equal(translate(dicts, 'ru', 'nothing'), 'nothing');
});

test('pickLanguage: a saved choice, else the browser, else English', () => {
    assert.equal(pickLanguage('de', ['ru']), 'de');
    assert.equal(pickLanguage('xx', ['fr-CH', 'ru-RU']), 'ru');
    assert.equal(pickLanguage(null, undefined), 'en');
});

test('numbers: apostrophe thousands, short powers', () => {
    assert.equal(fmt(94150367), "94'150'367");
    assert.deepEqual([189_600_000, 1_250_000_000, 52_300, 999, -2_500_000, null, undefined].map(fmtPower), ['189.6M', '1.25B', '52.3K', '999', '-2.5M', '—', '—']);
});

test('ages and durations', () => {
    assert.deepEqual([0, 90, 7200, 200_000].map((s) => Object.values(ageParts(s))), [['min', 1], ['min', 1], ['hour', 2], ['day', 2]]);
    assert.deepEqual(durationParts(170), [['min', 2], ['s', 50]]);
    assert.deepEqual(durationParts(3900), [['h', 1], ['min', 5]]);
    assert.deepEqual(durationParts(0), [['s', 0]]);
});

test('a picture address is only ever an https link or the tracker’s own static head', () => {
    assert.ok(isHttpsUrl('https://phs-image.globallap.com/a.jpg'));
    for (const bad of ['http://example.test/a.png', 'javascript:alert(1)', '//evil.test/a.png', '/static/../secret', '/other/a.png', '/static/a b.png', null]) {
        assert.ok(!isHttpsUrl(bad), String(bad));
        assert.equal(avatarSrc(bad), DEFAULT_AVATAR, String(bad));
    }
    assert.equal(avatarSrc('/static/avatars/head_90001.png'), DEFAULT_AVATAR);
    assert.equal(avatarSrc(null, 90005), 'https://lastasylumtracker.com/static/avatars/head_90005.png');
});

test('every CSS variable a page’s stylesheets use is defined by them (an undefined colour draws nothing)', () => {
    for (const folder of ['squads', 'ranks', 'caravans', 'thieves', 'plunder', 'arena', 'admin', 'leadership']) {
        const charted = ['squads', 'ranks', 'admin'].includes(folder); // the pages with charts also use shell/chart.css
        const css = read(`${folder}/style.css`) + read('shell/map.css') + (charted ? read('shell/chart.css') : '');
        const used = new Set([...css.matchAll(/var\(--([\w-]+)\)/g)].map((m) => m[1]));
        const defined = new Set([...css.matchAll(/(?:^|[{;])\s*--([\w-]+):/gm)].map((m) => m[1]));
        assert.deepEqual([...used].filter((name) => !defined.has(name)), [], folder);
    }
});

test('the open player is read from the address: a digit string, or null; of several the first counts', () => {
    assert.equal(openPlayer('?player=118101311615'), '118101311615');
    assert.equal(openPlayer('?x=1&player=abc,7,12'), '7', 'an older link with several: the first valid one');
    assert.equal(openPlayer(''), null);
    assert.equal(openPlayer('?player='), null);
    assert.equal(openPlayer('?player=javascript:alert(1),<b>,%22'), null);
});

test('the open player is put into the address, which keeps everything else', () => {
    assert.equal(withOpenPlayer('https://x.github.io/repo/squads/', '1'), 'https://x.github.io/repo/squads/?player=1');
    assert.equal(withOpenPlayer('https://x.github.io/squads/?player=1,22&lang=de#top', '22'), 'https://x.github.io/squads/?lang=de&player=22#top');
    assert.equal(withOpenPlayer('https://x.github.io/squads/?player=1', null), 'https://x.github.io/squads/');
    assert.equal(withOpenPlayer('https://x.github.io/squads/?a=b%20c&player=1', null), 'https://x.github.io/squads/?a=b%20c');
});

test('a page finds the shell\'s texts under its own: the page wins, a text with plural forms is replaced whole', () => {
    const shell = { update: { label: 'Map', queued: 'Queued' }, age: { min: { one: '{n} min', other: '{n} min' } } };
    const page = { update: { label: 'Territory map' }, age: { min: { one: '{n} minute', other: '{n} minutes' } }, header: { title: 'Page' } };
    const merged = mergeTexts(shell, page);
    assert.deepEqual(merged, { update: { label: 'Territory map', queued: 'Queued' }, age: { min: { one: '{n} minute', other: '{n} minutes' } }, header: { title: 'Page' } });
    assert.equal(translate({ en: merged }, 'en', 'age.min', { n: 2 }), '2 minutes');
    assert.deepEqual(shell.update, { label: 'Map', queued: 'Queued' }); // the shell's own is not touched
});
