// The languages and texts of every page. A language is a file i18n/<code>.json next to the page; English is the one every
// other falls back to. The choice is one for the whole site, made in the masthead (nav.js). Only `currentLanguage` and
// `loadTexts` need a browser.
export const LANGUAGES = [
    ['en', 'English'],
    ['de', 'Deutsch'],
    ['ru', 'Русский'],
    ['es', 'Español'],
];

/** Where the choice is kept (the Alliance Duel viewer uses the same name). */
export const LANG_KEY = 'lat_lang';

/** The language to start in: a saved choice, else the first browser language that is supported, else English. */
export function pickLanguage(saved, preferred) {
    const codes = LANGUAGES.map(([code]) => code);
    if (codes.includes(saved)) return saved;
    for (const tag of preferred || []) {
        const base = String(tag).toLowerCase().split('-')[0]; // "de-CH" -> "de"
        if (codes.includes(base)) return base;
    }
    return 'en';
}

/** The language of this visit. */
const currentLanguage = () => pickLanguage(localStorage.getItem(LANG_KEY), navigator.languages || [navigator.language]);

/** dict.card.vip for "card.vip" (undefined where there is none). */
export function lookup(dict, key) {
    return key.split('.').reduce((node, part) => (node !== null && typeof node === 'object' ? node[part] : undefined), dict);
}

/**
 * The text for a key in a language: English where the language lacks it, the key itself where English does too (so a
 * missing text is seen). A text that is an object has plural forms (one / few / many / other), chosen by vars.n. The
 * {name} placeholders are filled from vars.
 */
export function translate(dicts, lang, key, vars = {}) {
    let text = lookup(dicts[lang], key);
    if (text === undefined) text = lookup(dicts.en, key);
    if (text !== null && typeof text === 'object') {
        const form = new Intl.PluralRules(lang).select(vars.n);
        text = text[form] !== undefined ? text[form] : text.other;
    }
    if (typeof text !== 'string') return key;
    return text.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match));
}

const PLURAL_FORMS = new Set(['zero', 'one', 'two', 'few', 'many', 'other']);
const isTree = (node) => node !== null && typeof node === 'object' && !Object.keys(node).every((key) => PLURAL_FORMS.has(key));

/** Two dictionaries as one: the texts of `own` over those of `base` (a text with plural forms is replaced whole). */
export function mergeTexts(base, own) {
    if (!isTree(base) || !isTree(own)) return own ?? base;
    const merged = { ...base };
    for (const [key, value] of Object.entries(own)) merged[key] = key in base ? mergeTexts(base[key], value) : value;
    return merged;
}

const SHELL = '/shell/';
const fetched = new Map();
/** A dictionary file, fetched once per page load (the masthead and the page both ask for the shell's). */
function readFile(url) {
    if (!fetched.has(url)) fetched.set(url, fetch(url).then((response) => (response.ok ? response.json() : Promise.reject(new Error(url)))));
    return fetched.get(url);
}

/**
 * Loads a page's texts: English first, as the others fall back to it, then the language of this visit. `folder` is where
 * the i18n folder is, relative to the page. The shell's texts (what every page of a kind shares: the map pages' update line, errors and ages) are
 * the base of the page's own, which win. Returns `{ lang, dicts, t }`.
 */
export async function loadTexts(folder = '') {
    const read = async (code) => {
        const own = await readFile(`${folder}i18n/${code}.json`);
        if (folder === SHELL) return own;
        return mergeTexts(await readFile(`${SHELL}i18n/${code}.json`).catch(() => ({})), own);
    };
    const dicts = { en: await read('en') };
    let lang = currentLanguage();
    if (lang !== 'en') {
        try {
            dicts[lang] = await read(lang);
        } catch {
            lang = 'en';
        }
    }
    return { lang, dicts, t: (key, vars) => translate(dicts, lang, key, vars) };
}
