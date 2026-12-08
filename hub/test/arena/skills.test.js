import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildSkills, formatSkills, parseSkillBase, pictureIds } from '../../scripts/skills.js';

const TABLE = [
    'local data = {',
    '\t["1000710"] = {\t["id"] = 1000710,\t["skillName"] = "Battle Shield",\t["typeDesc"] = "[c]Auto Attack[-][/c]",},',
    '\t["1000711"] = {\t["id"] = 1000711,\t["skillName"] = "Battle Shield",\t["effectDesc"] = "More damage.",},',
    '\t["1000720"] = {\t["id"] = 1000720,\t["skillName"] = "Earth \\"Shatter\\"",},',
    '\t["1000750"] = {\t["id"] = 1000750,\t["skillName"] = "Tenacity",},',
    '\t["1000790"] = {\t["id"] = 1000790,\t["skillName"] = "Not a slot",},',
    '\t["11001"] = {\t["id"] = 11001,\t["skillName"] = "Slash",},',
    '}',
].join('\n');

test('the skill table: names by hero and slot from the id (hero * 100 + slot * 10 + level), the first row of a slot wins', () => {
    assert.deepEqual(parseSkillBase(TABLE), { 10007: { 1: 'Battle Shield', 2: 'Earth "Shatter"', 5: 'Tenacity' } });
});

test('the webapp pictures by the game\'s hero id, found by the hero\'s English name', () => {
    const webapp = { heroes: { redlady: { skills: { auto_attack: { id: 'a' }, ultimate: { id: 'u' }, active: { id: 'v' }, passive: { id: 'p' } } } } };
    const names = { 50007: { en: 'Red Lady' }, 10006: { en: 'Celia' } };
    assert.deepEqual(pictureIds(webapp, names), { 50007: { 1: 'a', 2: 'u', 3: 'v', 4: 'p' } });
});

test('the skills file: a name per language (English where a language lacks it), a picture or null, one hero per line', () => {
    const byLanguage = { en: { 10007: { 1: 'Battle Shield', 2: 'Quake' } }, de: { 10007: { 1: 'Kampfschild' } } };
    const skills = buildSkills(byLanguage, { 10007: { 1: 'battle_shield' } });
    assert.deepEqual(skills[10007][1], { name: { en: 'Battle Shield', de: 'Kampfschild' }, icon: 'battle_shield' });
    assert.deepEqual(skills[10007][2], { name: { en: 'Quake', de: 'Quake' }, icon: null });
    const text = formatSkills(skills);
    assert.equal(text.split('\n').length, 4); // { / one hero / } / the empty end
    assert.deepEqual(JSON.parse(text), JSON.parse(JSON.stringify(skills)));
});
