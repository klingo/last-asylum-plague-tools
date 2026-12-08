// The masthead of every page, and its gate. A page loads this script and shell.css; the bar is put above whatever the
// page has: the pages (pages.js), the language (one choice for the whole site; changing it reloads the page) and the lock
// button, which asks for a password (`/api/auth` keeps it as a cookie) or forgets it.
//
// A page that needs a password says so with `<body data-requires="view">` (or `"action"`): its content stays hidden until the browser has
// that level. What only the action password may use carries the class `needs-action` and shows only with it
// (`<html data-level>`), as do the entries of the pages that need it (`listClass`). The Worker checks every request itself; this is only what the page shows.
import { h, api, homeServer } from './dom.js';
import { LANGUAGES, LANG_KEY, loadTexts } from './i18n.js';
import { NAV, allows, currentPage, listClass } from './pages.js';

const { lang, t } = await loadTexts('/shell/');
const here = currentPage(location.pathname);
const required = document.body.dataset.requires;

const [answer, server] = await Promise.all([api('GET', '/api/auth'), homeServer()]);
const level = answer.body.level ?? 'public';
document.documentElement.dataset.level = level;
const tooMany = answer.status === 429;

function link(page) {
    const locked = page.level && !allows(level, page.level);
    return h(
        'a',
        { href: page.href, className: listClass(page), 'aria-current': page.key === here?.key ? 'page' : undefined, title: t(`pages.${page.key}.text`) },
        t(`pages.${page.key}.name`, { server }),
        page.level ? h('span', { className: 'hub-lock', title: t('lock.needed'), 'aria-label': t('lock.needed') }, locked ? '🔒' : '🔓') : null,
    );
}

function entry(item) {
    if (!item.pages) return link(item);
    const active = item.pages.some((page) => page.key === here?.key);
    const menu = h(
        'details',
        { className: active ? 'hub-group active' : 'hub-group' },
        h('summary', {}, t(`groups.${item.group}`)),
        h('div', { className: 'hub-menu' }, ...item.pages.map(link)),
    );
    // one menu open at a time
    menu.addEventListener('toggle', () => {
        if (menu.open) for (const other of document.querySelectorAll('.hub-group[open]')) if (other !== menu) other.open = false;
    });
    return menu;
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

const lockButton = h(
    'button',
    { type: 'button', className: 'hub-lock-button', title: t(level === 'public' ? 'lock.unlock' : 'lock.forget') },
    level === 'public' ? `🔒 ${t('lock.unlock')}` : `🔓 ${t(`lock.level.${level}`)}`,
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

const bar = h(
    'div',
    { className: 'hub-bar', role: 'navigation' },
    h('a', { className: 'hub-brand', href: '/' }, t('brand')),
    h('div', { className: 'hub-links' }, ...NAV.map(entry)),
    h('div', { className: 'hub-tools' }, lockButton, language),
);

document.body.prepend(bar);
document.body.append(dialog);
document.addEventListener('click', (event) => {
    for (const menu of document.querySelectorAll('.hub-group[open]')) if (!menu.contains(event.target)) menu.open = false;
});

if (required && !allows(level, required)) {
    const unlock = h('button', { type: 'button' }, t('lock.unlock'));
    unlock.addEventListener('click', ask);
    const why = tooMany ? 'lock.too_many' : required === 'action' ? 'lock.private_action' : 'lock.private';
    bar.after(h('div', { className: 'hub-gate' }, h('p', {}, t(why)), unlock));
} else {
    document.body.classList.add('hub-open');
}
