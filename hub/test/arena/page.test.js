import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { METRICS } from '../../public/arena/compare.js';
import { GEAR_PIECES, decodeGear, gearPicture, gearSlotPicture, openPlayerFrom, playerUrl, rarityName, signed, stars } from '../../public/arena/format.js';
import { lookup } from '../../public/shell/i18n.js';
import { DATA_LANGUAGES } from '../languages.js';

const PUBLIC = fileURLToPath(new URL('../../public/arena/', import.meta.url));
const read = (file) => readFileSync(join(PUBLIC, file), 'utf8');
const dictionary = (code) => JSON.parse(read(`i18n/${code}.json`));

/** Every leaf of a dictionary as `[path, text]`. */
function leaves(node, path = []) {
    if (typeof node === 'string') return [[path.join('.'), node]];
    return Object.entries(node).flatMap(([key, value]) => leaves(value, [...path, key]));
}

test('every dictionary key is used by the page (no dead texts)', () => {
    const app = read('app.js');
    const dynamic = [/^col\./, /^tip\./, /^gear\.(sword|armor|gauntlets|boots)$/, /^skill\./, /^raven\.(piece|set)$/, /^error\./];
    for (const [path] of leaves(dictionary('en'))) {
        const key = path.replace(/\.(one|other)$/, '');
        if (dynamic.some((pattern) => pattern.test(key))) continue;
        assert.ok(app.includes(`'${key}'`) || app.includes(`'${key}',`), `en.json ${key} is not used by app.js`);
    }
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

test('skills.json: every picture it names, and the Tenacity one, is in assets/skills/; every hero has names in every language', () => {
    const skills = JSON.parse(read('skills.json'));
    const languages = DATA_LANGUAGES;
    assert.ok(Object.keys(skills).length >= 15);
    for (const [hero, bySlot] of Object.entries(skills)) {
        for (const [slot, { name, icon }] of Object.entries(bySlot)) {
            assert.deepEqual(Object.keys(name).sort(), [...languages].sort(), `${hero} slot ${slot}`);
            if (icon) assert.ok(existsSync(join(PUBLIC, 'assets', 'skills', `${icon}.png`)), `${icon}.png`);
        }
    }
    assert.ok(existsSync(join(PUBLIC, 'assets', 'skills', 'tenacity.png')));
});

test('every text key the page script uses exists', () => {
    const english = dictionary('en');
    const used = new Set([...read('app.js').matchAll(/\bt\('([\w.]+)'/g)].map((m) => m[1]));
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

test('signed changes, stars, gear scores and the player of the address', () => {
    assert.deepEqual([signed(1234), signed(-5), signed(0), signed(2_500_000, true)], ["+1'234", '−5', '0', '+2.5M']);
    assert.deepEqual([stars(50), stars(37)], ['10', '7.4']);
    assert.deepEqual(decodeGear(5042), { tier: 5, lv: 42 });
    assert.equal(playerUrl('114509414527'), 'https://lastasylumtracker.com/player/114509414527');
    assert.equal(playerUrl('1/../x'), null);
    assert.equal(openPlayerFrom('?player=123&lang=de'), '123');
    assert.equal(openPlayerFrom('?player=12a'), null);
    assert.equal(openPlayerFrom(''), null);
});

test('every error the Worker answers with has a text', () => {
    const source = readFileSync(join(PUBLIC, '..', '..', 'src', 'tools', 'arena', 'index.js'), 'utf8');
    const names = new Set([...source.matchAll(/fail\('(\w+)'/g)].map((m) => m[1]));
    for (const name of ['unauthorized', 'forbidden', 'too_many']) if ('arena' !== 'caravans') names.add(name);
    for (const name of names) {
        if (name === 'not_found' && 'arena' === 'caravans') continue; // an unknown route: no page asks one
        assert.notEqual(lookup(dictionary('en'), `error.${name}`), undefined, `error.${name}`);
    }
});
