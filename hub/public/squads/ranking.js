// What the ranking page gets from the Worker's data (pure, no DOM): the table of table.js from the players' files, with what
// the page tells the reader about the rules, and every player's details by uid.
import { playerFromFile, snapshotsFromPlayers } from './players.js';
import { buildTable } from './table.js';

/** `data`: the answer of /api/squads/data, `{ alliance, staleDays, historyDays, meta, players: [file] }`. */
export function rankingFrom({ alliance, staleDays, historyDays, meta, players: files }) {
    const players = new Map(files.map((file) => [file.uid, playerFromFile(file, `player ${file.uid}`)]));
    const { players: details, ...ranking } = buildTable(snapshotsFromPlayers(players, meta));
    return {
        ranking: { ...ranking, alliance, staleDays, historyDays },
        players: new Map(details.map((player) => [String(player.uid), player])),
    };
}
