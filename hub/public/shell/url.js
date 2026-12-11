// The player whose details are open, in the page's address: `?player=118101311615`, so a reload or a shared link opens the
// same details (the squad ranking and the world ranks). Only one player is open at a time (pure, no DOM: test/shell.test.js imports it in Node).

/** The player id (a digit string) of the `player` parameter of a query string, or null. With several (an older link) the first counts. */
export function openPlayer(search) {
  const value = new URLSearchParams(search).get('player') ?? '';
  return value.split(',').find((id) => /^\d{1,20}$/.test(id)) ?? null;
}

/** The address with this player as its `player` parameter (the parameter is dropped for null); the rest of the address stays. */
export function withOpenPlayer(href, uid) {
  const url = new URL(href);
  const others = [...url.searchParams].filter(([key]) => key !== 'player');
  const parts = others.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  if (uid) parts.push(`player=${uid}`);
  url.search = parts.length ? `?${parts.join('&')}` : '';
  return url.href;
}
