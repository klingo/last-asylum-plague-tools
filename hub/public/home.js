// The home page: one card per page of the site (shell/pages.js), a lock on those that ask for a password. Which cards show
// follows the masthead (`listClass`).
import { h, homeServer } from './shell/dom.js';
import { loadTexts } from './shell/i18n.js';
import { PAGES, listClass } from './shell/pages.js';

const { lang, t } = await loadTexts('/shell/');
const server = await homeServer();
document.documentElement.lang = lang;
document.getElementById('cards').replaceChildren(
    ...PAGES.map((page) =>
        h(
            'a',
            { className: ['card', listClass(page)].filter(Boolean).join(' '), href: page.href },
            h('h2', {}, t(`pages.${page.key}.name`, { server }), page.level ? h('span', { title: t('lock.needed'), 'aria-label': t('lock.needed') }, ' 🔒') : null),
            h('p', {}, t(`pages.${page.key}.text`)),
        ),
    ),
);
