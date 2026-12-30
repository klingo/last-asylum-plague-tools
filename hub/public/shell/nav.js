// The masthead of every page, and its gate. A page loads this script and shell.css; the bar is put above whatever the
// page has: the title (home), the pages (pages.js; a group is a menu that opens on hover or click), and at the right the
// lock button, which asks for a password (`/api/auth` keeps it as a cookie) or forgets it, and the language (one choice
// for the whole site; changing it reloads the page). On narrow screens ☰ shows the pages stacked, every group open, with
// the language below them.
//
// A page that needs a password says so with `<body data-requires="view">` (or `"action"`, `"admin"`): its content stays hidden until
// the browser has that level. What only a level and the ones above it may use carries the class `needs-action` or `needs-admin` and shows
// only with it (`<html data-level>`), as do the entries of the pages that need it (`listClass`). The Worker checks every request
// itself; this is only what the page shows.
//
// `--hub-top` (on `<html>`) is the height the bar takes at the top while it stays there (wide screens), 0 otherwise: what
// a page's own sticky heads stick below.
import { h, api, authAnswer } from './dom.js';
import { LANGUAGES, LANG_KEY, loadTexts } from './i18n.js';
import { MENU, allows, currentPage, listClass } from './pages.js';

const { lang, t } = await loadTexts('/shell/');
const here = currentPage(location.pathname);
const required = document.body.dataset.requires;

const answer = await authAnswer();
const site = { alliance: answer.body.alliance ?? '?' };
const level = answer.body.level ?? 'public';
document.documentElement.dataset.level = level;
const tooMany = answer.status === 429;

function link(page) {
    const locked = page.level && !allows(level, page.level);
    const current = page.key === here?.key;
    return h(
        'a',
        { href: page.href, className: listClass(page), 'aria-current': current ? 'page' : undefined, title: t(`pages.${page.key}.text`) },
        t(`pages.${page.key}.name`, site),
        locked ? h('span', { className: 'hub-lock', title: t('lock.needed'), 'aria-label': t('lock.needed') }, '🔒') : null,
    );
}

function setOpen(group, open) {
    group.classList.toggle('open', open);
    group.firstChild.setAttribute('aria-expanded', String(open));
}

/** Closes every open menu. */
const closeMenus = () => document.querySelectorAll('.hub-group.open').forEach((group) => setOpen(group, false));

function entry(item) {
    if (!item.pages) return link(item);
    const active = item.pages.some((page) => page.key === here?.key);
    const button = h(
        'button',
        { type: 'button', className: 'hub-group-button', 'aria-expanded': 'false', 'aria-haspopup': 'true' },
        t(`groups.${item.group}`),
        h('span', { className: 'hub-caret', 'aria-hidden': 'true' }, '▾'),
    );
    const group = h('div', { className: active ? 'hub-group active' : 'hub-group' }, button, h('div', { className: 'hub-menu' }, ...item.pages.map(link)));
    button.addEventListener('click', () => {
        const open = !group.classList.contains('open');
        closeMenus();
        setOpen(group, open);
    });
    // a menu opened by click closes once the mouse leaves it (hover opens it anyway)
    group.addEventListener('mouseleave', closeMenus);
    return group;
}

// ---- the password -----------------------------------------------------------------------------------------------

const password = h('input', { type: 'password', autocomplete: 'current-password', required: true, 'aria-label': t('lock.label') });
const message = h('p', { className: 'hub-message', hidden: true });
const cancel = h('button', { type: 'button' }, t('lock.cancel'));
const form = h(
    'form',
    {},
    h('label', {}, t('lock.label'), password),
    message,
    h('div', { className: 'hub-actions' }, cancel, h('button', { type: 'submit' }, t('lock.unlock'))),
);
const dialog = h('dialog', { className: 'hub-dialog' }, form);

function ask() {
    message.hidden = true;
    password.value = '';
    dialog.showModal();
}

cancel.addEventListener('click', () => dialog.close());
form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const { status, body } = await api('POST', '/api/auth', { password: password.value });
    if (status === 200) return location.reload();
    message.textContent = t(body.error === 'too_many' ? 'lock.too_many' : status === 0 ? 'lock.offline' : 'lock.wrong');
    message.hidden = false;
});

async function lock() {
    await api('DELETE', '/api/auth');
    location.reload();
}

const lockText = level === 'public' ? t('lock.unlock') : t(`lock.level.${level}`);
const lockTitle = level === 'public' ? lockText : `${lockText}: ${t('lock.forget')}`;
const lockButton = h(
    'button',
    { type: 'button', className: 'hub-lock-button', title: lockTitle, 'aria-label': lockTitle },
    h('span', { 'aria-hidden': 'true' }, level === 'public' ? '🔒' : '🔓'),
    h('span', { className: 'hub-lock-text' }, lockText),
);
lockButton.addEventListener('click', level === 'public' ? ask : lock);

// ---- the bar ----------------------------------------------------------------------------------------------------

const language = h('select', { className: 'hub-language', title: t('language'), 'aria-label': t('language') });
for (const [code, name] of LANGUAGES) language.add(new Option(name, code));
language.value = lang;
language.addEventListener('change', () => {
    localStorage.setItem(LANG_KEY, language.value);
    location.reload();
});

const toggle = h('button', { type: 'button', className: 'hub-toggle', 'aria-expanded': 'false', 'aria-controls': 'hub-nav', 'aria-label': t('menu') }, '☰');
const nav = h('nav', { className: 'hub-nav', id: 'hub-nav' }, ...MENU.map(entry));
const tools = h('div', { className: 'hub-tools' }, lockButton, language);
const bar = h('div', { className: 'hub-bar' }, h('a', { className: 'hub-brand', href: '/' }, t('brand')), nav, tools, toggle);

toggle.addEventListener('click', () => toggle.setAttribute('aria-expanded', String(bar.classList.toggle('nav-open'))));

document.body.prepend(bar);
document.body.append(dialog);
document.addEventListener('click', (event) => {
    if (!event.target.closest('.hub-group')) closeMenus();
});
document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeMenus();
});

/** What depends on the width: shell.css alone says where a screen is narrow (☰ shows) and where the bar stays on top. */
function fit() {
    const place = getComputedStyle(toggle).display === 'none' ? tools : nav;
    if (language.parentElement !== place) place.append(language);
    const top = getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
    document.documentElement.style.setProperty('--hub-top', `${top}px`);
}
window.addEventListener('resize', fit);
new ResizeObserver(fit).observe(bar);
fit();

if (required && !allows(level, required)) {
    const unlock = h('button', { type: 'button' }, t('lock.unlock'));
    unlock.addEventListener('click', ask);
    const why = tooMany ? 'lock.too_many' : required === 'view' ? 'lock.private' : `lock.private_${required}`;
    bar.after(h('div', { className: 'hub-gate' }, h('p', {}, t(why)), unlock));
} else {
    document.body.classList.add('hub-open');
}
