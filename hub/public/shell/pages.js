// The site's pages as the masthead and the home page list them (pure, no DOM). `level`: the password a page needs
// (`view`, `exclusive` or `action`), absent for a public one. A page not yet in a group is a plain link of its own. `key`: its texts in
// shell/i18n (`pages.<key>.name` / `.text`).
export const NAV = [
    {
        group: 'alliance',
        pages: [
            { key: 'duel', href: '/duel/', level: 'view' },
            { key: 'squads', href: '/squads/' },
            { key: 'ranks', href: '/ranks/' },
            { key: 'leadership', href: '/leadership/', level: 'exclusive' },
        ],
    },
    {
        group: 'map',
        pages: [
            { key: 'caravans', href: '/caravans/' },
            { key: 'visitors', href: '/caravans/visitors' },
            { key: 'thieves', href: '/thieves/', level: 'action' },
            { key: 'plunder', href: '/plunder/', level: 'action' },
        ],
    },
    { key: 'arena', href: '/arena/', level: 'action' },
    { key: 'admin', href: '/admin/', level: 'action' },
];

export const PAGES = NAV.flatMap((entry) => entry.pages ?? [entry]);

export const LEVELS = ['public', 'view', 'exclusive', 'action'];

/** Whether the level a browser has is enough for what a page needs. */
export const allows = (level, needed = 'public') => LEVELS.indexOf(level) >= LEVELS.indexOf(needed);

/**
 * The class of a page's entry in the masthead and on the home page: a page the view password can't open is only listed
 * once the browser has what it needs (`needs-exclusive` / `needs-action`, shell.css).
 */
export const listClass = (page) => (page.level === 'exclusive' || page.level === 'action' ? `needs-${page.level}` : undefined);

/** The page an address is on (`/caravans/visitors.html` is the visitors page), or null (the home page). */
export function currentPage(pathname) {
    const path = pathname.replace(/\.html$/, '').replace(/\/index$/, '/');
    const matches = PAGES.filter((page) => path === page.href || (page.href.endsWith('/') && path.startsWith(page.href)));
    return matches.sort((a, b) => b.href.length - a.href.length)[0] ?? null;
}
