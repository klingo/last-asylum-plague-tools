/** The Blazing Furnace page only asks for texts that exist: the parity test of the dictionaries can't see a key that is missing from all of them. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { lookup } from '../../public/shell/i18n.js';

const FOLDER = fileURLToPath(new URL('../../public/furnace/', import.meta.url));
const read = (file) => readFileSync(`${FOLDER}${file}`, 'utf8');
const english = JSON.parse(read('i18n/en.json'));
const groups = Object.keys(english).filter((key) => typeof english[key] === 'object').join('|');

test('every text key the page scripts and the HTML use is in the English dictionary', () => {
    const used = new Set();
    for (const file of ['app.js', 'sim-view.js']) {
        for (const [, key] of read(file).matchAll(new RegExp(`'((?:${groups})\\.[\\w.]+|calculate|clear)'`, 'g'))) used.add(key);
    }
    for (const [, key] of read('index.html').matchAll(/data-text="([\w.]+)"/g)) used.add(key);
    assert.ok(used.size > 40);
    for (const key of used) assert.notEqual(lookup(english, key), undefined, key);
});
