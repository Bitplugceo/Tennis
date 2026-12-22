/* Design: What the line recorder has to know about tennis. The market numbers are SportyBet's own (Sportradar's), so a line of either bookmaker stands
   under the same number:
     186 winner    187 handicap in games    188 handicap in sets    189 total games    190, 191 games won by the first and second player    314 total sets
     202.N winner of a set    203.1 handicap and 204.1 total games of the first set */
export const PREFIX = "tennis/v2/lines/", CLOUDBET = "tennis", SPORTRADAR = 5;
const MAIN = ["winner", "total_games", "game_handicap", "set_handicap", "total_games_in_set", "game_handicap_in_set", "winner_of_set"];
export const READS = { next: [0, 3, 15, 5, MAIN], later: [3, 10, 45, 0, MAIN], night: [10, 20, 120, 0, MAIN], tomorrow: [20, 30, 120, 0, MAIN], days: [30, 78, 360, 0, MAIN] };
/* doubles are no game of this engine */
export const BLOCKED = /simulated|\bsrl\b|virtual|esport|cyber|doubles|\//i;
/* SportyBet's markets that are kept, and Cloudbet's names for them. line: the name of the line in its answer; part: the name of the set number */
export const SPORTY = ["186", "187", "188", "189", "190", "191", "202", "203", "204", "314"];
export const CLOUD = {
  winner: { to: "186" }, total_games: { to: "189", line: "total" }, game_handicap: { to: "187", line: "handicap" }, set_handicap: { to: "188", line: "handicap" }, total_sets: { to: "314", line: "total" },
  total_games_in_set: { to: "204.", line: "total", part: "set" }, game_handicap_in_set: { to: "203.", line: "handicap", part: "set" }, winner_of_set: { to: "202.", part: "set" },
};
/* markets seen from the first player's side, the pairs that change places when a bookmaker lists the players the other way round, and the markets that say how early a match was seen.
   MOVE: a line that shifts less than this is no move */
export const SIDED = /^(186|187|188|202\.\d|203\.\d)$/, SWAP = { 190: "191", 191: "190" }, FULL = ["186", "187", "189"], TOTAL = "189", MOVE = 0.1;
/* how a match can end (status in Sportradar's list): played to the end; cancelled, stopped, walkover or retired */
export const ENDED = [100], VOID = [70, 80, 90, 91, 92, 93];
