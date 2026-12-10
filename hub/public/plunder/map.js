// The map of the Plunder Watch page: the game's world (shell/map.js) with the player's own base and a dot per target, each
// coloured by the resource it is mostly worth plundering for (the largest share, `dominantResource`). Only drawing: what to
// draw is chosen in format.js (`mapTargets`), the texts come in as `t`.
import { createMap, s } from '../shell/map.js';
import { dominantResource, fmtCoords } from './format.js';

const RESOURCES = ['grain', 'herb', 'timber'];

/** The share of a target as text: `Grain 50% · Herb 30% · Timber 20%`, or the text for none. */
function shareText(target, t) {
  if (!target.ratio) return t('map.no_share');
  return RESOURCES.filter((key) => target.ratio[key] > 0)
    .map((key) => `${t(`ratio.${key}`)} ${target.ratio[key]}%`)
    .join(' · ');
}

/** A target: a dot at its place in the colour of its dominant resource (grey for no share or a tie), a red ring where it joined an alliance. */
function drawTarget({ svg, px, py }, target, t, onPick) {
  const resource = dominantResource(target.ratio);
  const tag = target.abbr ? ` [${target.abbr}]` : '';
  const title = [`${target.nick ?? target.uid}${tag}`, fmtCoords(target.x, target.y), shareText(target, t), target.alliance_joined_at ? t('map.joined') : null].filter(Boolean).join('\n');
  const dot = s(
    'g',
    { class: `dot ${resource ?? 'mixed'}${target.alliance_joined_at ? ' joined' : ''}`, tabindex: '0', role: 'button', 'aria-label': title.replaceAll('\n', ', ') },
    s('title', {}, title),
    s('circle', { cx: px(target.x), cy: py(target.y), r: 11 }),
  );
  dot.addEventListener('click', () => onPick(target.uid));
  dot.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      onPick(target.uid);
    }
  });
  svg.append(dot);
}

/** The player's own base: a ring with a dot in it (named in the legend and by its tooltip), drawn on top of the targets. */
function drawMe({ svg, px, py }, me, t) {
  svg.append(
    s(
      'g',
      { class: 'me' },
      s('title', {}, `${t('map.me')}: ${fmtCoords(me.x, me.y)}`),
      s('circle', { class: 'ring', cx: px(me.x), cy: py(me.y), r: 17 }),
      s('circle', { class: 'core', cx: px(me.x), cy: py(me.y), r: 6 }),
    ),
  );
}

/** The legend: a swatch and the name of each resource, then the grey of "no share or a tie" and, with `hasMe`, the base's ring. */
function legend(t, hasMe) {
  const item = (className, text) => {
    const entry = document.createElement('span');
    entry.className = 'legend-item';
    const swatch = document.createElement('i');
    swatch.className = `swatch ${className}`;
    entry.append(swatch, text);
    return entry;
  };
  const box = document.createElement('p');
  box.className = 'legend muted small';
  box.append(...RESOURCES.map((key) => item(key, t(`ratio.${key}`))), item('mixed', t('map.mixed')), ...(hasMe ? [item('base', t('map.me'))] : []));
  return box;
}

/**
 * Draws the map into `box`: `targets` are the ones to show (with a place), `me` the player's base or null, `others` how many targets
 * are left off because they are in another kingdom. `onPick(uid)` is called for a click on a dot. Hides the box when there is nothing to show.
 */
export function renderMap(box, { targets, me, others }, t, onPick) {
  const hasMe = me && Number.isInteger(me.x) && Number.isInteger(me.y);
  box.replaceChildren();
  box.hidden = targets.length === 0 && !hasMe;
  if (box.hidden) return;
  const map = createMap({ role: 'group', 'aria-label': t('map.label') }, t('map.royal_city'));
  for (const target of targets) drawTarget(map, target, t, onPick);
  if (hasMe) drawMe(map, me, t);
  const title = document.createElement('h2');
  title.textContent = t('map.title');
  const hint = document.createElement('p');
  hint.className = 'muted small';
  hint.textContent = t('map.hint');
  box.append(title, map.svg, legend(t, hasMe), hint);
  if (others > 0) {
    const note = document.createElement('p');
    note.className = 'muted small';
    note.textContent = t('map.others', { n: others });
    box.append(note);
  }
}
