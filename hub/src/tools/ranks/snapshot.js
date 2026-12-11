/**
 * What is kept of a server's boards (`GET /api/servers/catalog/{sid}/ranks`, the website's route with no key; fields in
 * `tracker_api/openapi.json`): per board, the rows as `[id, score, name, abbr]` in the tracker's order (the best first), with
 * the score as a number (the tracker sends it as text). Badges are dropped, and so are the avatars, except where they are asked
 * for (the home server's rows, which the page shows: a fifth element, the tracker's `avatar_url` as it is). Pure.
 *
 * The four player boards are what the world rank is counted on; the alliance boards are kept as they are for later use.
 */

/** The player boards, in the order the page shows them (the tracker's `slug`s). */
export const PLAYER_BOARDS = ['power', 'kills', 'heroes', 'castle'];

/** How many rows a board has at most: the game shows the top 100. */
export const TOP = 100;

function rowOf(row, avatars) {
    const score = Number(row?.score);
    if (!Number.isSafeInteger(row?.id) || row.id <= 0 || !Number.isFinite(score) || typeof row.name !== 'string') return null;
    const kept = [row.id, score, row.name, typeof row.abbr === 'string' ? row.abbr : ''];
    return avatars ? [...kept, typeof row.avatar_url === 'string' ? row.avatar_url : ''] : kept;
}

/**
 * `{ pulled_at, boards: { <slug>: [[id, score, name, abbr], ...] } }` of a ranks answer, or null where it has no boards list
 * (not an answer of the tracker). `pulled_at` is the oldest of the boards' reading times (seconds), null where none is given.
 * A row without a usable id or score is left out. `avatars`: keep each row's avatar link as well.
 */
export function compactBoards(body, { avatars = false } = {}) {
    if (!Array.isArray(body?.boards)) return null;
    const boards = {};
    const pulled = [];
    for (const board of body.boards) {
        if (typeof board?.slug !== 'string' || !Array.isArray(board.rows)) continue;
        boards[board.slug] = board.rows.map((row) => rowOf(row, avatars)).filter(Boolean);
        if (Number.isFinite(board.pulled_at)) pulled.push(board.pulled_at);
    }
    return { pulled_at: pulled.length ? Math.min(...pulled) : null, boards };
}
