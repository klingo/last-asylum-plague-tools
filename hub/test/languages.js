// Languages that are rolled out page by page. A language in `LANGUAGES` (public/shell/i18n.js) normally has an `i18n/<code>.json` in every page folder and its
// names in the data files; one listed here has them only where it says, and everywhere else the site falls back to English (a page without the file loads in
// English; the masthead has its own). Remove the entry when the language is complete.
import { LANGUAGES } from '../public/shell/i18n.js';

/** `{ code: { folders, data } }`: the page folders that have the language, and whether the game's names in the data files (heroes, skills) do. */
export const ROLLOUT = {
    es: { folders: ['shell', 'territory', 'furnace'], data: false },
};

/** Whether page folder `folder` is expected to have language `code`. */
export const hasLanguage = (folder, code) => !ROLLOUT[code] || ROLLOUT[code].folders.includes(folder);

/** The languages every data file names its heroes and skills in. */
export const DATA_LANGUAGES = LANGUAGES.map(([code]) => code).filter((code) => !ROLLOUT[code] || ROLLOUT[code].data);
