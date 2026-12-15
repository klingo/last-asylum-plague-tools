// The home page: one card per page of the site (shell/pages.js), a lock on those that ask for a password: closed where the
// browser doesn't have it yet, open where it does. Which cards show follows the masthead (`listClass`).
import { authAnswer, h, siteConfig } from './shell/dom.js';
import { loadTexts } from './shell/i18n.js';
import { LISTED, allows, listClass } from './shell/pages.js';

const { lang, t } = await loadTexts('/shell/');
const [site, auth] = await Promise.all([siteConfig(), authAnswer()]);
const level = auth.body.level ?? 'public';

/** The lock after a page's name: open where the browser's level opens the page, else closed. */
function lockOf(page) {
    const open = allows(level, page.level);
    const text = t(open ? 'lock.open' : 'lock.needed');
    return h('span', { title: text, 'aria-label': text }, open ? ' 🔓' : ' 🔒');
}

document.documentElement.lang = lang;
document.getElementById('cards').replaceChildren(
    ...LISTED.map((page) =>
        h(
            'a',
            { className: ['card', listClass(page)].filter(Boolean).join(' '), href: page.href },
            h('h2', {}, t(`pages.${page.key}.name`, site), page.level ? lockOf(page) : null),
            h('p', {}, t(`pages.${page.key}.text`)),
        ),
    ),
);
