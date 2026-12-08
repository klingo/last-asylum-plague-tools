/**
 * Writes `public/arena/skills.json` and copies the skill pictures into `public/arena/assets/skills/`: what a hero's five skill slots are called
 * and look like, which the hero cards show instead of "Skill 3".
 *
 *   npm run skills                         reads ../game_asset_extractor/out/data/GameData/basedb_F and the webapp's data and pictures
 *   npm run skills -- --from DIR --webapp DIR
 *
 * The slots are the game's own: its text table `HeroSkillBase.txt` numbers a hero's skills `<hero id> * 100 + <slot> * 10 + <level>`, and
 * slot 1 is the Auto Attack, 2 the Ultimate, 3 the Active, 4 the Passive and 5 Tenacity (the arena's `skills` are `[slot, level]` pairs
 * of the same slots). The names are the game's texts in each language of the page (`public/arena/i18n/`), from that table: only the heroes
 * whose skills it numbers this way have names (the UR heroes), the others show the slot's generic name. The pictures are the webapp's
 * (`data/hero_skills.json` says which picture a hero's skill has, `webapp/public/assets/heroes/skills/<id>.png`), so only those heroes
 * have pictures; the Tenacity picture is the same for everybody. This script only reads those two sources and shares no code with them.
 * Run it again, and commit the files, after a game update that adds heroes.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const FOLDER = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_SOURCE = join(FOLDER, '..', 'game_asset_extractor', 'out', 'data', 'GameData', 'basedb_F');
const DEFAULT_WEBAPP = process.env.LAST_ASYLUM_WEBAPP ?? join(FOLDER, '..', '..', 'last-asylum-pack-solver');
const OUTPUT = join(FOLDER, 'public', 'arena', 'skills.json');
const PICTURES = join(FOLDER, 'public', 'arena', 'assets', 'skills');

/** The webapp's key of a hero from the game's English name: `Red Lady` > `redlady`. */
const keyOf = (name) => String(name).toLowerCase().replace(/[^a-z0-9]/g, '');

/** The skills of a `HeroSkillBase.txt`: `{ heroId: { slot: name } }`, the name of the first row (level 0 if there is one) of each slot. */
export function parseSkillBase(text) {
    const heroes = {};
    for (const line of text.split(/\r?\n/)) {
        const row = line.match(/^\s*\["(\d{7})"\] = \{.*?\["skillName"\] = "((?:[^"\\]|\\.)*)"/);
        if (!row) continue;
        const id = Number(row[1]);
        const [hero, slot] = [Math.floor(id / 100), Math.floor(id / 10) % 10];
        let name = row[2];
        try {
            name = JSON.parse(`"${name}"`); // the table escapes quotes and backslashes the way JSON does
        } catch {
            // an escape JSON doesn't know: the text as it is
        }
        if (slot < 1 || slot > 5 || !name.trim()) continue;
        ((heroes[hero] ??= {})[slot] ??= name.trim());
    }
    return heroes;
}

/**
 * The picture ids of the webapp's heroes by the game's hero id: `{ heroId: { 1: 'battle_shield', 2: ..., 3: ..., 4: ... } }` (Auto Attack,
 * Ultimate, Active, Passive). `heroNames` is `public/assets/heroes.json` (`{ id: { en, ... } }`), whose English name is the webapp's hero key.
 */
export function pictureIds(webappSkills, heroNames) {
    const out = {};
    for (const [id, names] of Object.entries(heroNames)) {
        const skills = webappSkills.heroes?.[keyOf(names.en)]?.skills;
        if (!skills) continue;
        out[id] = { 1: skills.auto_attack?.id, 2: skills.ultimate?.id, 3: skills.active?.id, 4: skills.passive?.id };
    }
    return out;
}

/** `{ heroId: { slot: { name: { lang: text }, icon: id | null } } }` for the heroes the English table has, ids in numeric order. */
export function buildSkills(byLanguage, pictures) {
    const english = byLanguage.en ?? {};
    const out = {};
    for (const hero of Object.keys(english).sort((a, b) => a - b)) {
        out[hero] = {};
        for (const slot of Object.keys(english[hero]).sort()) {
            out[hero][slot] = {
                name: Object.fromEntries(Object.keys(byLanguage).map((lang) => [lang, byLanguage[lang][hero]?.[slot] ?? english[hero][slot]])),
                icon: pictures[hero]?.[slot] ?? null,
            };
        }
    }
    return out;
}

/** The file's text: one hero per line, so a game update shows in git as the heroes it added or renamed. */
export function formatSkills(skills) {
    const rows = Object.entries(skills).map(([id, bySlot]) => `  ${JSON.stringify(id)}: ${JSON.stringify(bySlot)}`);
    return `{\n${rows.join(',\n')}\n}\n`;
}

function main() {
    const { values } = parseArgs({ options: { from: { type: 'string', default: DEFAULT_SOURCE }, webapp: { type: 'string', default: DEFAULT_WEBAPP } } });
    const languages = readdirSync(join(FOLDER, 'public', 'arena', 'i18n'))
        .filter((file) => file.endsWith('.json'))
        .map((file) => file.slice(0, -'.json'.length));
    const byLanguage = {};
    for (const lang of languages) {
        const file = join(values.from, lang, 'HeroSkillBase.txt');
        if (!existsSync(file)) {
            console.error(`No ${file}: extract the game's texts first (game_asset_extractor), or give --from.`);
            return 1;
        }
        byLanguage[lang] = parseSkillBase(readFileSync(file, 'utf8'));
    }
    const webappData = join(values.webapp, 'data', 'hero_skills.json');
    if (!existsSync(webappData)) {
        console.error(`No ${webappData}: the webapp's repository is expected at ${values.webapp} (or give --webapp).`);
        return 1;
    }
    const webappSkills = JSON.parse(readFileSync(webappData, 'utf8'));
    const heroNames = JSON.parse(readFileSync(join(FOLDER, 'public', 'assets', 'heroes.json'), 'utf8'));
    const skills = buildSkills(byLanguage, pictureIds(webappSkills, heroNames));
    writeFileSync(OUTPUT, formatSkills(skills), 'utf8');

    mkdirSync(PICTURES, { recursive: true });
    const wanted = new Set([webappSkills.tenacity?.id ?? 'tenacity']);
    for (const bySlot of Object.values(skills)) for (const { icon } of Object.values(bySlot)) if (icon) wanted.add(icon);
    let copied = 0;
    for (const id of wanted) {
        const from = join(values.webapp, 'webapp', 'public', 'assets', 'heroes', 'skills', `${id}.png`);
        if (!existsSync(from)) {
            console.warn(`no picture ${from}`);
            continue;
        }
        copyFileSync(from, join(PICTURES, `${id}.png`));
        copied++;
    }
    console.log(`${Object.keys(skills).length} heroes' skills in ${languages.join(', ')} written to ${OUTPUT}, ${copied} pictures copied`);
    return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
