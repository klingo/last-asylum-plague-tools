import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ageDays, ageHours, fmt, fmtChange, fmtMoment, fmtPower, isHttpsUrl, referenceSeconds } from '../../public/squads/format.js';
import { lookup } from '../../public/shell/i18n.js';

const PUBLIC = fileURLToPath(new URL('../../public/squads/', import.meta.url));
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));

test('numbers are written with apostrophe thousands and short mights', () => {
    assert.equal(fmt(94_150_367), "94'150'367");
    assert.equal(fmt(999), '999');
    assert.equal(fmtPower(34_826_194), '34.8M');
    assert.equal(fmtPower(1_250_000_000), '1.25B');
    assert.equal(fmtPower(12_500), '12.5K');
    assert.equal(fmtPower(null), '—');
    assert.equal(fmtChange(2_100_000), '+2.1M');
    assert.equal(fmtChange(-400_000), '−400.0K');
    assert.equal(fmtChange(0), '±0');
    assert.equal(fmtChange(null), '');
});

test('only https links are loaded as pictures', () => {
    assert.equal(isHttpsUrl('https://phs-image.globallap.com/V1_ASTC6_1_2.jpg'), true);
    for (const bad of [null, undefined, 42, '', 'http://x/a.jpg', 'javascript:alert(1)', 'data:image/png;base64,AA', '//x/a.jpg', 'https://x/a b.jpg', 'https://x/"onerror=1']) {
        assert.equal(isHttpsUrl(bad), false, String(bad));
    }
});

test('the age of a sighting is in whole days, never negative; the reference is the fetch time', () => {
    assert.equal(ageDays(0, 86400 * 3 + 5), 3);
    assert.equal(ageDays(100, 50), 0);
    assert.equal(ageHours(0, 3600 * 22 + 59), 22);
    assert.equal(ageHours(0, 3599), 0);
    assert.equal(ageHours(100, 50), 0);
    assert.equal(referenceSeconds({ fetchedAt: '2026-12-04T03:30:00Z', date: '2026-12-04' }), Date.parse('2026-12-04T03:30:00Z') / 1000);
    assert.equal(referenceSeconds({ fetchedAt: null, date: '2026-12-04' }), Date.parse('2026-12-04T23:59:59Z') / 1000);
});

test('a moment is written as local date and time in the language', () => {
    const text = fmtMoment('2026-12-04T21:21:38Z', 'en');
    assert.match(text, /2026/);
    assert.match(text, /\d{1,2}:\d{2}/);
    assert.notEqual(fmtMoment('2026-12-04T21:21:38Z', 'de'), text);
});

test('every text key the page uses exists', () => {
    const used = new Set([...read('app.js').matchAll(/\bt\('([\w.]+)'/g)].map((match) => match[1]));
    assert.ok(used.size > 30);
    // and the keys that are used only through a computed name
    for (const key of ['change.up', 'change.down', 'col.nth.first', 'col.nth.second', 'col.nth.third', 'detail.strongest.first', 'detail.strongest.second', 'detail.strongest.third', 'world.chip_title', 'world.chip_title_lower', ...['power', 'kills', 'heroes', 'castle'].map((board) => `world.board.${board}`)]) used.add(key);
    for (const key of used) assert.notEqual(lookup(dictionary('en'), key), undefined, `missing text: ${key}`);
});
