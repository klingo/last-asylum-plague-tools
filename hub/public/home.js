// The home page: one card per page of the site (shell/pages.js), a lock on those that ask for a password.
import { h } from './shell/dom.js';
import { loadTexts } from './shell/i18n.js';
import { PAGES } from './shell/pages.js';

const { lang, t } = await loadTexts('/shell/');
document.documentElement.lang = lang;
document.getElementById('cards').replaceChildren(
    ...PAGES.map((page) =>
        h(
            'a',
            { className: 'card', href: page.href },
            h('h2', {}, t(`pages.${page.key}.name`), page.level ? h('span', { title: t('lock.needed'), 'aria-label': t('lock.needed') }, ' 🔒') : null),
            h('p', {}, t(`pages.${page.key}.text`)),
        ),
    ),
);
