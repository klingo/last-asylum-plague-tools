// How old the shown map is, as the prominent box at the top of a map page's result (Pumpkin Caravans, Visitors, Thief Hunt): the age of the tracker's
// last scan in large type, coloured by how far to trust it (`ageTier`), then when this site read it and, if the kept map is not the newest, why. The texts are
// shell i18n's (`summary.*`, `stale.*`, `age.*`, `duration.*`, `error.*`); this only decides the tier and builds the box. The look is map-update.css (`.map-age`).
// The small helpers that every map page needs with it are here too: ages and durations in words, the text of an error, the tracker's pause between scans.
import { KINGDOM_GAP_MS } from './game-time.js';
import { ageParts, durationParts } from './format.js';

/** An age in seconds in words, `t` being the page's: 5 min, 2 h, 3 d. */
export const ageText = (t, seconds) => {
    const { unit, n } = ageParts(seconds);
    return t(`age.${unit}`, { n });
};

/** A time in seconds in words: 2 min 50 s. */
export const durationText = (t, seconds) => durationParts(seconds).map(([unit, n]) => t(`duration.${unit}`, { n })).join(' ');

/** The text for an error answer of the Worker (`{ error }`), in the page's language; the generic one for a code without a text. */
export function errorText(t, body) {
    const code = body?.error ?? 'generic';
    const text = t(`error.${code}`);
    return text === `error.${code}` ? t('error.generic', { error: code }) : text;
}

/** Seconds until the tracker takes a new scan of a server whose map was scanned at `scanAt` (ms; null where unknown), `now` being the tracker's clock (ms): it refuses one for `KINGDOM_GAP_MS`, by anybody. */
export const scanGapLeft = (scanAt, now) => (scanAt == null ? 0 : Math.max(0, (scanAt + KINGDOM_GAP_MS - now) / 1000));

/** Under this age (seconds) a scan is fresh: a caravan is on the road for about 14 minutes, a thief for about 4 hours. */
const FRESH_SEC = 600;
/** From this age on a scan is old: what the page lists may be long gone. */
const OLD_SEC = 3600;

/** `fresh`, `aging` or `old` by the scan's age in seconds; `unknown` where the scan time isn't known. */
export function ageTier(scanAgeSec) {
    if (scanAgeSec === null || scanAgeSec === undefined) return 'unknown';
    return scanAgeSec < FRESH_SEC ? 'fresh' : scanAgeSec < OLD_SEC ? 'aging' : 'old';
}

/**
 * The box of a view the Worker answered (`scanAt`, `readAgoSec`, `stale`) at the tracker's clock `now` (ms), the page having loaded it at `loadedAt` (ms here): the age of the scan,
 * when this site read it, the tier and why the map is a kept one.
 */
export function viewAgeBox(h, t, view, now, loadedAt) {
    const ago = view.readAgoSec + (Date.now() - loadedAt) / 1000;
    const scanSec = view.scanAt === null ? null : (now - view.scanAt) / 1000;
    return mapAgeBox(h, {
        scan: scanSec === null ? t('summary.scan_unknown') : t('summary.scan', { age: ageText(t, scanSec) }),
        scanTitle: t('summary.scan_title'),
        read: ago < 60 ? t('summary.read_now') : t('summary.read', { age: ageText(t, ago) }),
        readTitle: t('summary.read_title'),
        tier: ageTier(scanSec),
        notice: view.stale ? t(`stale.${view.stale}`) : null,
    });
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
