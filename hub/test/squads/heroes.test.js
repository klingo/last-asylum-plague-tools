import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { formatHeroes, heroNames, parseHeroInfo } from '../../scripts/heroes.js';
import { LANGUAGES } from '../../public/shell/i18n.js';

const TABLE = [
    'local data = {',
    '\t["40001"] = {\t["id"] = 40001,\t["name"] = "Durant",\t["heroStory"] = "Hero. Once treated at the clinic.",\t["characterDes"] = "Steady",},',
    '\t["50011"] = {\t["id"] = 50011,\t["name"] = "Annie",\t["ueName"] = "Candy Wand",\t["heroStory"] = "x",},',
    '\t["50007"] = {\t["id"] = 50007,\t["name"] = "Red \\"Lady\\"",\t["heroStory"] = "y",},',
    '\t["99999"] = {\t["id"] = 99999,\t["name"] = "  ",\t["heroStory"] = "blank name",},',
    '\t["12345"] = {\t["id"] = 12345,\t["heroStory"] = "no name field",},',
    '}',
    'return data',
].join('\r\n');

test('a HeroInfo table gives the name of each hero id; other lines, blank names and rows without a name are skipped', () => {
    assert.deepEqual(parseHeroInfo(TABLE), { 40001: 'Durant', 50011: 'Annie', 50007: 'Red "Lady"' });
    assert.deepEqual(parseHeroInfo(''), {});
});

test('the names come in numeric id order, one per language, with English where a language lacks the hero', () => {
    const names = heroNames({
        en: { 50011: 'Annie', 9: 'Nine', 40001: 'Durant' },
        de: { 50011: 'Annie', 40001: 'Durant' },
        ru: { 50011: 'Анни' },
    });
    assert.deepEqual(Object.keys(names), ['9', '40001', '50011']);
    assert.deepEqual(names[50011], { en: 'Annie', de: 'Annie', ru: 'Анни' });
    assert.deepEqual(names[40001], { en: 'Durant', de: 'Durant', ru: 'Durant' }, 'a missing translation is the English name');
});

test('the file has one hero per line and reads back as the same mapping', () => {
    const names = heroNames({ en: { 40001: 'Durant', 50011: 'Annie' }, de: { 40001: 'Durant', 50011: 'Annie' }, ru: { 40001: 'Дюран', 50011: 'Анни' } });
    const text = formatHeroes(names);
    assert.deepEqual(JSON.parse(text), names);
    assert.equal(text.split('\n').filter((line) => line.startsWith('  "')).length, 2);
});

test('the shipped assets/heroes.json names every hero in every language of the page', () => {
    const heroes = JSON.parse(readFileSync(fileURLToPath(new URL('../../public/assets/heroes.json', import.meta.url)), 'utf8'));
    const ids = Object.keys(heroes);
    assert.ok(ids.length > 30, 'a real list');
    for (const id of ids) {
        assert.match(id, /^\d+$/);
        for (const [code] of LANGUAGES) assert.ok(typeof heroes[id][code] === 'string' && heroes[id][code].length > 0, `${id} lacks ${code}`);
    }
    assert.equal(heroes[50011].en, 'Annie');
});
