// How old the shown map is, as the prominent box at the top of a map page's result (Pumpkin Caravans, Visitors, Thieves Watch): the age of the tracker's
// last scan in large type, coloured by how far to trust it (`ageTier`), then when this site read it and, if the kept map is not the newest, why. The texts are
// the page's own (its i18n); this only decides the tier and builds the box. The look is map-update.css (`.map-age`).

/** Under this age (seconds) a scan is fresh: a caravan is on the road for about 14 minutes, a thief for about 4 hours. */
export const FRESH_SEC = 600;
/** From this age on a scan is old: what the page lists may be long gone. */
export const OLD_SEC = 3600;

/** `fresh`, `aging` or `old` by the scan's age in seconds; `unknown` where the scan time isn't known. */
export function ageTier(scanAgeSec) {
    if (scanAgeSec === null || scanAgeSec === undefined) return 'unknown';
    return scanAgeSec < FRESH_SEC ? 'fresh' : scanAgeSec < OLD_SEC ? 'aging' : 'old';
}

/**
 * The box: `scan` (the age of the scan, in words) and `read` (when this site read it) with their tooltips, `tier` (from `ageTier`) and an optional
 * `notice` (why the kept map is the one shown, from `stale`).
 */
export function mapAgeBox(h, { scan, scanTitle, read, readTitle, tier, notice = null }) {
    return h(
        'div',
        { className: `map-age tier-${tier}` },
        h('strong', { className: 'map-age-scan', title: scanTitle }, scan),
        h('span', { className: 'map-age-read muted small', title: readTitle }, read),
        notice ? h('p', { className: 'map-age-notice' }, notice) : null,
    );
}
