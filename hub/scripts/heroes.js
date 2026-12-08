/**
 * Writes `public/assets/heroes.json`: the heroes' names by id, as the game spells them in each language of the page
 * (`{ "50011": { "en": "Annie", "de": "Annie", "ru": "Анни" }, ... }`), which the squad cards and the arena comparison show.
 *
 *   npm run heroes                  reads ../game_asset_extractor/out/data/GameData/basedb_F
 *   npm run heroes -- --from DIR    the folder with one subfolder per language, each with a HeroInfo.txt
 *
 * The names are the game's own, from its text tables (`HeroInfo.txt`: a Lua table, one row per hero id), which
 * `game_asset_extractor` extracts (`main.py extract`); this script only reads that output and shares no code with it. Run it
 * again, and commit the file, after a game update that adds heroes: a hero without a name shows as "Hero <id>".
 * The languages are the squad page's (the files of `public/squads/i18n/`).
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const FOLDER = fileURLToPath(new URL('..', import.meta.url));
const DEFAULT_SOURCE = join(FOLDER, '..', 'game_asset_extractor', 'out', 'data', 'GameData', 'basedb_F');
const OUTPUT = join(FOLDER, 'public', 'assets', 'heroes.json');

/** The `{ id: name }` of a `HeroInfo.txt`: rows like `\t["50011"] = {\t["id"] = 50011,\t["name"] = "Annie", ...},`. */
export function parseHeroInfo(text) {
    const names = {};
    for (const line of text.split(/\r?\n/)) {
        const row = line.match(/^\s*\["(\d+)"\] = \{.*?\["name"\] = "((?:[^"\\]|\\.)*)"/);
        if (!row) continue;
        let name = row[2];
        try {
            name = JSON.parse(`"${name}"`); // the table escapes quotes and backslashes the way JSON does
        } catch {
            // an escape JSON doesn't know: the text as it is
        }
        if (name.trim()) names[row[1]] = name.trim();
    }
    return names;
}

/** The mapping for the given languages: `{ id: { lang: name } }`, ids in numeric order; a language without a name falls back to English. */
export function heroNames(byLanguage) {
    const english = byLanguage.en ?? {};
    const out = {};
    for (const id of Object.keys(english).sort((a, b) => a - b)) {
        out[id] = Object.fromEntries(Object.keys(byLanguage).map((lang) => [lang, byLanguage[lang][id] ?? english[id]]));
    }
    return out;
}

/** The file's text: one hero per line, so a game update shows in git as the heroes it added or renamed. */
export function formatHeroes(names) {
    const rows = Object.entries(names).map(([id, byLang]) => `  ${JSON.stringify(id)}: ${JSON.stringify(byLang)}`);
    return `{\n${rows.join(',\n')}\n}\n`;
}

function main() {
    const { values } = parseArgs({ options: { from: { type: 'string', default: DEFAULT_SOURCE } } });
    const languages = readdirSync(join(FOLDER, 'public', 'squads', 'i18n'))
        .filter((file) => file.endsWith('.json'))
        .map((file) => file.slice(0, -'.json'.length));
    const byLanguage = {};
    for (const lang of languages) {
        try {
            byLanguage[lang] = parseHeroInfo(readFileSync(join(values.from, lang, 'HeroInfo.txt'), 'utf8'));
        } catch {
            console.error(`No ${join(values.from, lang, 'HeroInfo.txt')}: extract the game's texts first (game_asset_extractor), or give --from.`);
            return 1;
        }
    }
    const names = heroNames(byLanguage);
    writeFileSync(OUTPUT, formatHeroes(names), 'utf8');
    console.log(`${Object.keys(names).length} heroes in ${languages.join(', ')} written to ${OUTPUT}`);
    return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) process.exitCode = main();
