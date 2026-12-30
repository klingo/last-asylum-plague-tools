// The site's pages as the masthead and the home page list them (pure, no DOM). `level`: the password a page needs
// (`view`, `action` or `admin`), absent for a public one. A page not yet in a group is a plain link of its own. `key`: its texts in
// shell/i18n (`pages.<key>.name` / `.text`). `hidden`: the page still works at its address, but the masthead and the home page don't list it.
export const NAV = [
    {
        group: 'alliance',
        pages: [
            { key: 'duel', href: '/duel/', level: 'view' },
            { key: 'squads', href: '/squads/' },
            { key: 'caravanRides', href: '/caravan-rides/', level: 'view' },
            { key: 'ranks', href: '/ranks/', hidden: true },
            { key: 'leadership', href: '/leadership/', level: 'admin' },
        ],
    },
    {
        group: 'map',
        pages: [
            { key: 'caravans', href: '/caravans/' },
            { key: 'visitors', href: '/caravans/visitors' },
            { key: 'raid', href: '/raid/', level: 'view' },
            { key: 'thieves', href: '/thieves/', level: 'view' },
            { key: 'playerwatch', href: '/playerwatch/', level: 'view' },
            { key: 'plunder', href: '/plunder/', level: 'admin' },
        ],
    },
    {
        group: 'frozen',
        pages: [
            { key: 'furnace', href: '/furnace/' },
            { key: 'territory', href: '/territory/' },
        ],
    },
    { key: 'arena', href: '/arena/', level: 'admin' },
    { key: 'admin', href: '/admin/', level: 'admin' },
];

export const PAGES = NAV.flatMap((entry) => entry.pages ?? [entry]);

/** What the masthead and the home page list: `NAV` and `PAGES` without the hidden pages (and a group left empty). */
export const MENU = NAV.map((entry) => (entry.pages ? { ...entry, pages: entry.pages.filter((page) => !page.hidden) } : entry)).filter((entry) => !entry.hidden && (entry.pages?.length ?? 1) > 0);
export const LISTED = MENU.flatMap((entry) => entry.pages ?? [entry]);

export const LEVELS = ['public', 'view', 'action', 'admin'];

/** Whether the level a browser has is enough for what a page needs. */
export const allows = (level, needed = 'public') => LEVELS.indexOf(level) >= LEVELS.indexOf(needed);

/**
 * The class of a page's entry in the masthead and on the home page: a page the view password can't open is only listed
 * once the browser has what it needs (`needs-action` / `needs-admin`, shell.css).
 */
export const listClass = (page) => (page.level === 'action' || page.level === 'admin' ? `needs-${page.level}` : undefined);

/** The page an address is on (`/caravans/visitors.html` is the visitors page), or null (the home page). */
export function currentPage(pathname) {
    const path = pathname.replace(/\.html$/, '').replace(/\/index$/, '/');
    const matches = PAGES.filter((page) => path === page.href || (page.href.endsWith('/') && path.startsWith(page.href)));
    return matches.sort((a, b) => b.href.length - a.href.length)[0] ?? null;
}
