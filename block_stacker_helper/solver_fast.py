"""The solver compiled with numba: the rules of `rules.py` (merge policy "pure") and the search of `solver.py`.

The Python modules stay the readable model of the game and the reference the tests compare this one with. This module
is what runs: it is about 50 times faster, so the lookahead can look at many boards, and a whole simulated game runs in
compiled code (`play_game`; the kernels release the GIL, so `run_threads` plays one game per processor).

A board is `S` (tile x blocks, bottom to top, colour numbers from 1) with the heights `H`; the layout is its neighbour
table `nb` (-1 padded), the tiles' screen heights `ny` (the merge's last tie-break) and which tiles are `blocked`.

What a board is worth is either the formula of `solver.board_value` or, with a learned network, its estimate of the
points still to come (`P_MODE` 1). The network (`profiles/<name>/value_net.npy`) takes `NF` colour-blind features of the
board (free tiles, top runs, colour changes, heights, how tops lie next to each other and to free tiles, the blocks and
top runs of each colour biggest first, the tiles and locked tiles of the stage) and was fitted on simulated games by `train_value.py`: it lifts the 8-colour
Stage 6 from 14 % won (formula) to about 70 %.
"""

from __future__ import annotations

import os
import sys
from concurrent.futures import ThreadPoolExecutor
from functools import lru_cache
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from numba import njit

import rules as R
import solver as S

MAXH = 64  # blocks a stack can hold (ten of a colour clear, so a taller one needs many colour changes)
GMAX = 8  # blocks of a simulated group (a longer group on the screen, e.g. a misread, widens the arrays)
NB = 6  # neighbours of a tile
P_CLEAR, P_FREE, P_RUN, P_MIX, P_DEAD, P_MODE = range(6)  # the weights of `solver.board_value`, in a float array
NF = 39  # features of a board
HID = 64  # hidden units of the learned network
P_NN = 8  # where its weights start (P_MODE 1): HID x NF input weights, HID biases, HID output weights, one output bias
N_PARAMS = P_NN + HID * NF + 2 * HID + 1
SIZES = np.array([2, 3, 4, 5, 6], np.int64)
SIZE_WEIGHTS = np.array([7, 21, 25, 29, 18], np.float64)
SEGMENTS = np.array([1, 2, 3], np.int64)
SEGMENT_WEIGHTS = np.array([42, 45, 13], np.float64)


FINISH_BEAM = 1000  # boards kept by the search for a turn that reaches the target (it only counts blocks cleared)
FINISH_WITHIN = 60  # it is tried when no more points than this are missing (a turn has cleared up to 35)
NET_FILE = "value_net.npy"  # in the profile's folder


def params(net: np.ndarray | None = None) -> np.ndarray:
    """The array the kernels take: the weights of `solver.py`, or (with a learned `net`) the network's weights, worth one
    point per block cleared now plus its estimate of the points to come."""
    p = np.zeros(N_PARAMS)
    p[P_CLEAR], p[P_FREE], p[P_RUN], p[P_MIX], p[P_DEAD] = S.W_CLEAR, S.W_FREE, S.W_RUN, S.W_MIX, S.DEAD
    if net is not None:
        p[P_MODE], p[P_CLEAR] = 1.0, 1.0
        p[P_NN:] = net
    return p


@lru_cache(maxsize=None)
def load_net(folder: Path) -> np.ndarray | None:
    """The learned network of a profile's folder, None without one (the formula is used then)."""
    path = folder / NET_FILE
    return np.load(path) if path.exists() else None


def prefer_fast_cores() -> None:
    """Windows puts the threads of a background process on the efficiency cores (the processor's "efficiency mode", as it
    does for the advisor's own hidden console): opt this process out, so all cores work at full speed."""
    if sys.platform != "win32":
        return
    import ctypes
    from ctypes import wintypes

    class State(ctypes.Structure):
        _fields_ = [("Version", wintypes.ULONG), ("ControlMask", wintypes.ULONG), ("StateMask", wintypes.ULONG)]

    kernel = ctypes.windll.kernel32
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    kernel.SetProcessInformation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    state = State(1, 1, 0)  # PROCESS_POWER_THROTTLING_EXECUTION_SPEED: controlled by us, off
    kernel.SetProcessInformation(kernel.GetCurrentProcess(), 4, ctypes.addressof(state), ctypes.sizeof(state))


def run_threads(fn, items) -> list:
    """`fn` over `items` on one thread per processor (for the compiled kernels, which release the GIL); the results in order."""
    prefer_fast_cores()
    with ThreadPoolExecutor(os.cpu_count() or 1) as pool:
        return list(pool.map(fn, items))


# --- rules ---------------------------------------------------------------------------------------------------------
@njit(cache=True, nogil=True)
def _top_run(S, H, i):
    h = H[i]
    if h == 0:
        return 0
    c = S[i, h - 1]
    n = 1
    while n < h and S[i, h - 1 - n] == c:
        n += 1
    return n


@njit(cache=True, nogil=True)
def _resolve(S, H, nb, ny, fresh, clear, ws):
    """Merges and clears until the board is still (`rules.resolve`, policy "pure"); the blocks cleared. `ws`: the
    workspace of `_workspace` (no allocation here: with many threads the allocator is what they would wait for)."""
    T = H.shape[0]
    tops, group, todo, ing = ws[0], ws[1], ws[2], ws[3]
    cleared = 0
    while True:
        while True:
            for i in range(T):
                tops[i] = S[i, H[i] - 1] if H[i] > 0 else 0
            first = -1
            for i in range(T):
                c = tops[i]
                if c == 0:
                    continue
                for k in range(NB):
                    j = nb[i, k]
                    if j < 0:
                        break
                    if tops[j] == c:
                        first = i
                        break
                if first >= 0:
                    break
            if first < 0:
                break
            c = tops[first]
            gn = 1
            group[0] = first
            ing[first] = True
            todo[0] = first
            tn = 1
            while tn > 0:
                tn -= 1
                i = todo[tn]
                for k in range(NB):
                    j = nb[i, k]
                    if j < 0:
                        break
                    if not ing[j] and tops[j] == c:
                        group[gn] = j
                        gn += 1
                        ing[j] = True
                        todo[tn] = j
                        tn += 1
            for k in range(gn):
                ing[group[k]] = False
            # the receiver: the purest stack, then a fresh one, then the longest run, then the upper tile
            to = group[0]
            run = _top_run(S, H, to)
            kp, kf, kr, ky = -run / H[to], 0 if fresh[to] else 1, -run, ny[to]
            for k in range(1, gn):
                i = group[k]
                run = _top_run(S, H, i)
                p, f, r, y = -run / H[i], 0 if fresh[i] else 1, -run, ny[i]
                if (p, f, r, y) < (kp, kf, kr, ky):
                    to, kp, kf, kr, ky = i, p, f, r, y
            fresh[to] = True
            for k in range(gn):
                i = group[k]
                if i != to:
                    n = _top_run(S, H, i)
                    for t in range(n):
                        S[to, H[to] + t] = S[i, H[i] - n + t]
                    H[to] += n
                    H[i] -= n
        any_clear = False
        for i in range(T):
            if H[i] >= clear:
                n = _top_run(S, H, i)
                if n >= clear:
                    H[i] -= n
                    cleared += n
                    any_clear = True
        if not any_clear:
            return cleared


@njit(cache=True, nogil=True)
def _workspace(T):
    """The scratch arrays of `_resolve`: tops, the merging group, the search's todo list, membership marks, fresh marks."""
    return (np.zeros(T, np.int8), np.zeros(T, np.int32), np.zeros(T, np.int32), np.zeros(T, np.bool_), np.zeros(T, np.bool_))


@njit(cache=True, nogil=True)
def _place(S, H, cell, g, gl, nb, ny, clear, ws):
    """Place the group `g` (`gl` blocks) on the empty tile `cell`; the blocks cleared. Changes S and H."""
    for t in range(gl):
        S[cell, t] = g[t]
    H[cell] = gl
    fresh = ws[4]
    fresh[:] = False
    fresh[cell] = True
    return _resolve(S, H, nb, ny, fresh, clear, ws)


@njit(cache=True, nogil=True)
def _copy(dS, dH, sS, sH):
    for i in range(sH.shape[0]):
        dH[i] = sH[i]
        for t in range(sH[i]):
            dS[i, t] = sS[i, t]


@njit(cache=True, nogil=True)
def _features(S, H, blocked, nb, f):
    """The numbers a board is judged by, into `f` (NF of them): free tiles, top runs, colour changes, heights, how the top
    colours lie next to each other and next to the free tiles."""
    T = H.shape[0]
    f[:] = 0.0
    tops = np.zeros(T, np.int8)
    runs = np.zeros(T, np.int32)
    per_color = np.zeros(16)
    free = 0
    seen_tops = 0
    for i in range(T):
        h = H[i]
        if h == 0:
            if not blocked[i]:
                free += 1
            continue
        run = _top_run(S, H, i)
        top = S[i, h - 1]
        tops[i] = top
        runs[i] = run
        seen_tops |= 1 << top
        per_color[top] += run
        changes = 0
        for t in range(h - 1):
            if S[i, t] != S[i, t + 1]:
                changes += 1
        under = 0  # blocks of the top colour deeper in the stack, below a different colour
        for t in range(h - run):
            if S[i, t] == top:
                under += 1
        f[1] += run * run
        f[2] += changes
        f[3] += run
        f[4] += 1
        f[5] += h
        f[6] += h * h
        if run >= 5:
            f[11] += 1
        if run >= 7:
            f[12] += 1
        f[16] += under
    f[0] = free
    for c in range(16):
        if (seen_tops >> c) & 1:
            f[7] += 1
        f[8] += per_color[c] * per_color[c]
    for i in range(T):
        if H[i] == 0 and not blocked[i]:
            colors = 0
            occupied = 0
            for k in range(NB):
                j = nb[i, k]
                if j < 0:
                    break
                if H[j] > 0:
                    occupied += 1
                    colors |= 1 << tops[j]
            if occupied > 0:
                f[9] += 1
            f[19] += occupied
            for c in range(16):
                f[10] += (colors >> c) & 1
        elif H[i] > 0:
            for k in range(NB):
                j = nb[i, k]
                if j < 0:
                    break
                if j > i and H[j] > 0:
                    f[17] += 1
            under_color = 0  # the colour just below the top run: what a neighbour's top would meet once the run is gone
            if H[i] > runs[i]:
                under_color = S[i, H[i] - runs[i] - 1]
            for k in range(NB):
                j = nb[i, k]
                if j < 0:
                    break
                if H[j] > 0 and under_color != 0 and tops[j] == under_color:
                    f[18] += 1
    if free == 0:
        f[13] = 1.0
    if free <= 2:
        f[14] = 1.0
    if free <= 4:
        f[15] = 1.0
    # colour-blind: the blocks of each colour on the board and the top runs of each, biggest first
    counts = np.zeros(16)
    for i in range(T):
        for t in range(H[i]):
            counts[S[i, t]] += 1
    for c in range(16):
        if counts[c] > 0:
            f[38] += 1
    for i in range(T):  # which stage this is: its tiles and how many of them are locked
        if blocked[i]:
            f[37] += 1
    f[36] = T
    counts.sort()
    per_color.sort()
    for k in range(8):
        f[20 + k] = counts[15 - k]
        f[28 + k] = per_color[15 - k]


@njit(cache=True, nogil=True)
def _board_value(S, H, blocked, P, nb):
    """`solver.board_value` (terms added in the same order, so the same sums), or with P_MODE 1 the learned network's
    estimate of the points still to come."""
    if P[P_MODE] > 0.5:
        f = np.empty(NF)
        _features(S, H, blocked, nb, f)
        out = P[P_NN + HID * NF + 2 * HID]
        for u in range(HID):
            a = P[P_NN + HID * NF + u]
            for k in range(NF):
                a += P[P_NN + u * NF + k] * f[k]
            out += P[P_NN + HID * NF + HID + u] * np.tanh(a)
        return out
    free = 0
    for i in range(H.shape[0]):
        if H[i] == 0 and not blocked[i]:
            free += 1
    value = P[P_FREE] * free
    for i in range(H.shape[0]):
        h = H[i]
        if h > 0:
            run = _top_run(S, H, i)
            changes = 0
            for t in range(h - 1):
                if S[i, t] != S[i, t + 1]:
                    changes += 1
            value += P[P_RUN] * run * run
            value -= P[P_MIX] * changes
    if free == 0:
        value += P[P_DEAD]
    return value


# --- the search of one turn ----------------------------------------------------------------------------------------
@njit(cache=True, nogil=True)
def _search_turn(S0, H0, groups, glen, avail, nb, ny, blocked, clear, P, beam):
    """`solver._search`: the boards kept after the last round of the beam search, best first.
    Returns (n, placed, S, H, value, moves (slot, tile), cleared): `n` boards after `placed` groups."""
    T = H0.shape[0]
    cS = np.zeros((beam, T, MAXH), np.int8)
    cH = np.zeros((beam, T), np.int32)
    nS = np.zeros((beam, T, MAXH), np.int8)
    nH = np.zeros((beam, T), np.int32)
    cmoves = np.zeros((beam, 3, 2), np.int32)
    nmoves = np.zeros((beam, 3, 2), np.int32)
    cused = np.zeros(beam, np.int32)
    nused = np.zeros(beam, np.int32)
    ccl = np.zeros(beam, np.int32)
    ncl = np.zeros(beam, np.int32)
    cval = np.zeros(beam)
    nval = np.zeros(beam)
    maxc = beam * 3 * T
    v = np.empty(maxc)
    par = np.empty(maxc, np.int32)
    cslot = np.empty(maxc, np.int32)
    ccell = np.empty(maxc, np.int32)
    clr = np.empty(maxc, np.int32)
    scS = np.zeros((T, MAXH), np.int8)
    scH = np.zeros(T, np.int32)
    free = np.empty(T, np.int32)
    ws = _workspace(T)
    _copy(cS[0], cH[0], S0, H0)
    n = 1
    placed = 0
    navail = 0
    for s in range(3):
        if avail[s]:
            navail += 1
    for rnd in range(navail):
        nc = 0
        for s in range(n):
            nf = 0
            for i in range(T):
                if cH[s, i] == 0 and not blocked[i]:
                    free[nf] = i
                    nf += 1
            for slot in range(3):
                if not avail[slot] or (cused[s] >> slot) & 1:
                    continue
                for f in range(nf):
                    cell = free[f]
                    _copy(scS, scH, cS[s], cH[s])
                    total = ccl[s] + _place(scS, scH, cell, groups[slot], glen[slot], nb, ny, clear, ws)
                    v[nc] = P[P_CLEAR] * total + _board_value(scS, scH, blocked, P, nb)
                    par[nc] = s
                    cslot[nc] = slot
                    ccell[nc] = cell
                    clr[nc] = total
                    nc += 1
        if nc == 0:
            break
        order = np.argsort(-v[:nc], kind="mergesort")
        m = min(beam, nc)
        for r in range(m):
            c = order[r]
            s = par[c]
            _copy(nS[r], nH[r], cS[s], cH[s])
            _place(nS[r], nH[r], ccell[c], groups[cslot[c]], glen[cslot[c]], nb, ny, clear, ws)
            nval[r] = v[c]
            for a in range(3):
                nmoves[r, a, 0] = cmoves[s, a, 0]
                nmoves[r, a, 1] = cmoves[s, a, 1]
            nmoves[r, rnd, 0] = cslot[c]
            nmoves[r, rnd, 1] = ccell[c]
            nused[r] = cused[s] | (1 << cslot[c])
            ncl[r] = clr[c]
        cS, nS = nS, cS
        cH, nH = nH, cH
        cmoves, nmoves = nmoves, cmoves
        cused, nused = nused, cused
        ccl, ncl = ncl, ccl
        cval, nval = nval, cval
        n = m
        placed = rnd + 1
    if placed == 0:
        return 0, 0, cS, cH, cval, cmoves, ccl
    return n, placed, cS, cH, cval, cmoves, ccl


# --- random spawns -------------------------------------------------------------------------------------------------
@njit(cache=True, nogil=True)
def _rand(rng):
    """A float in [0, 1) from the generator state `rng` (splitmix64, one uint64)."""
    rng[0] += np.uint64(0x9E3779B97F4A7C15)
    z = rng[0]
    z = (z ^ (z >> np.uint64(30))) * np.uint64(0xBF58476D1CE4E5B9)
    z = (z ^ (z >> np.uint64(27))) * np.uint64(0x94D049BB133111EB)
    z = z ^ (z >> np.uint64(31))
    return (z >> np.uint64(11)) * (1.0 / 9007199254740992.0)


@njit(cache=True, nogil=True)
def _pick(rng, weights):
    total = 0.0
    for w in weights:
        total += w
    x = _rand(rng) * total
    for i in range(weights.shape[0]):
        x -= weights[i]
        if x < 0:
            return i
    return weights.shape[0] - 1


@njit(cache=True, nogil=True)
def _sample_group(rng, palette, out):
    """A random group like the game's spawns (`solver.sample_group`) into `out`; its length."""
    n = SIZES[_pick(rng, SIZE_WEIGHTS)]
    k = min(n, SEGMENTS[_pick(rng, SEGMENT_WEIGHTS)])
    pool = np.arange(1, n)
    cuts = np.empty(k + 1, np.int64)
    cuts[0] = 0
    cuts[k] = n
    for a in range(k - 1):  # k-1 distinct cut points, sorted
        b = a + int(_rand(rng) * (n - 1 - a))
        pool[a], pool[b] = pool[b], pool[a]
    cuts[1:k] = np.sort(pool[:k - 1])
    prev = -1
    pos = 0
    for seg in range(k):
        ok = 0
        for c in palette:
            if c != prev:
                ok += 1
        pick = int(_rand(rng) * ok)
        color = palette[0]
        for c in palette:
            if c != prev:
                if pick == 0:
                    color = c
                    break
                pick -= 1
        for _ in range(cuts[seg + 1] - cuts[seg]):
            out[pos] = color
            pos += 1
        prev = color
    return n


@njit(cache=True, nogil=True)
def _sample_tray(rng, palette, groups, glen):
    for s in range(3):
        glen[s] = _sample_group(rng, palette, groups[s])


# --- the plan: this turn's search and the lookahead over random next trays ----------------------------------------
@njit(cache=True, nogil=True)
def _seen(S, H, groups, glen, avail):
    """The colours in play: those on the board and in the tray's groups (the lookahead's next trays use them)."""
    present = np.zeros(128, np.bool_)
    for i in range(H.shape[0]):
        for t in range(H[i]):
            present[S[i, t]] = True
    for s in range(3):
        if avail[s]:
            for t in range(glen[s]):
                present[groups[s, t]] = True
    count = 0
    for c in range(1, 128):
        if present[c]:
            count += 1
    out = np.empty(count, np.int8)
    k = 0
    for c in range(1, 128):
        if present[c]:
            out[k] = c
            k += 1
    return out


@njit(cache=True, nogil=True)
def _plan(S0, H0, groups, glen, avail, nb, ny, blocked, clear, P, beam, look, boards, trays, look_beam, left):
    """`solver.plan`: (n, placed, best, S, H, value, moves, cleared) of the search with the lookahead choosing among
    its `boards` best boards by how they cope with `trays` random next trays (made of the colours in play). `left` is the
    points the stage still needs (0: not known): when this turn can clear that many, the turn that does is the plan."""
    if 0 < left <= FINISH_WITHIN:
        PF = P.copy()
        PF[P_CLEAR] = 1e6  # (blocks cleared decide, the board's value only breaks ties)
        fn, fplaced, fS, fH, fval, fmoves, fcl = _search_turn(S0, H0, groups, glen, avail, nb, ny, blocked, clear, PF, FINISH_BEAM)
        if fn > 0 and fcl[0] >= left:
            return fn, fplaced, 0, fS, fH, fval, fmoves, fcl
    palette = _seen(S0, H0, groups, glen, avail)
    n, placed, rS, rH, rval, rmoves, rcl = _search_turn(S0, H0, groups, glen, avail, nb, ny, blocked, clear, P, beam)
    best = 0
    if look and n > 1 and palette.shape[0] >= 2:
        rng = np.zeros(1, np.uint64)
        tg = np.zeros((trays, 3, GMAX), np.int8)
        tl = np.zeros((trays, 3), np.int32)
        for t in range(trays):
            _sample_tray(rng, palette, tg[t], tl[t])
        all_avail = np.ones(3, np.bool_)
        best_total = -1e18
        for idx in range(min(n, boards)):
            total = 0.0
            for t in range(trays):
                m, _, _, _, nval, _, _ = _search_turn(rS[idx], rH[idx], tg[t], tl[t], all_avail, nb, ny, blocked, clear, P, look_beam)
                total += nval[0] if m > 0 else P[P_DEAD]
            score = rval[idx] + total / trays
            if score > best_total:
                best_total, best = score, idx
    return n, placed, best, rS, rH, rval, rmoves, rcl


@njit(cache=True, nogil=True)
def play_game(seed, nb, ny, need, target, palette, player, P, beam, boards, trays, look_beam, clear, max_turns, feats, turn_scores):
    """One simulated stage against random spawns: (score, turns). `need[i]` is the score that opens tile i (0: open from
    the start); `player` 0 puts every group on a random free tile, 1 plays the search of this turn only, 2 the plan
    with the lookahead (`benchmark.play`). With `feats` (turns x NF) given, the features of the board at the start of every
    turn go there and the score at that moment into `turn_scores` (the data the weights are learned from)."""
    T = ny.shape[0]
    ws = _workspace(T)
    rng = np.zeros(1, np.uint64)
    rng[0] = np.uint64(seed) * np.uint64(0x2545F4914F6CDD1D)
    S = np.zeros((T, MAXH), np.int8)
    H = np.zeros(T, np.int32)
    groups = np.zeros((3, GMAX), np.int8)
    glen = np.zeros(3, np.int32)
    avail = np.ones(3, np.bool_)
    blocked = np.zeros(T, np.bool_)
    score = 0
    for turn in range(max_turns):
        for i in range(T):
            blocked[i] = need[i] > score
        if turn < feats.shape[0]:
            _features(S, H, blocked, nb, feats[turn])
            turn_scores[turn] = score
        _sample_tray(rng, palette, groups, glen)
        if player == 0:
            for k in range(3):
                nf = 0
                for i in range(T):
                    if H[i] == 0 and need[i] <= score:
                        nf += 1
                if nf == 0:
                    return score, turn
                pick = int(_rand(rng) * nf)
                cell = 0
                for i in range(T):
                    if H[i] == 0 and need[i] <= score:
                        if pick == 0:
                            cell = i
                            break
                        pick -= 1
                score += _place(S, H, cell, groups[k], glen[k], nb, ny, clear, ws)
                if score >= target:
                    return score, turn + 1
        else:
            n, placed, best, rS, rH, rval, rmoves, rcl = _plan(S, H, groups, glen, avail, nb, ny, blocked, clear, P, beam,
                                                                player == 2, boards, trays, look_beam,
                                                                target - score if player == 2 else 0)
            if placed < 3:
                return score, turn
            for k in range(3):
                score += _place(S, H, rmoves[best, k, 1], groups[rmoves[best, k, 0]], glen[rmoves[best, k, 0]], nb, ny, clear, ws)
                if score >= target:
                    return score, turn + 1
    return score, max_turns


# --- the Python side -----------------------------------------------------------------------------------------------
def layout_arrays(layout: R.Layout) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """(nb, ny, blocked) of a `rules.Layout`."""
    nb = np.full((layout.size, NB), -1, np.int32)
    for i, near in enumerate(layout.neighbors):
        nb[i, :len(near)] = near
    ny = np.array([xy[1] for xy in layout.xy], np.int32)
    blocked = np.zeros(layout.size, np.bool_)
    blocked[list(layout.locked)] = True
    return nb, ny, blocked


def plan(layout: R.Layout, stacks, groups, clear_size: int, net: np.ndarray | None = None, beam: int | None = None,
         lookahead: bool = True, left: int = 0) -> S.Plan:
    """`solver.plan` on the compiled search (the merge policy is "pure"), with the learned `net` if given. `left` is the
    points the stage still needs (0: not known); a turn that clears that many is the plan when there is one."""
    names = sorted({c for stack in stacks for c in stack} | {c for g in groups if g is not None for c in g.colors})
    ids = {name: i + 1 for i, name in enumerate(names)}
    T = layout.size
    S0 = np.zeros((T, MAXH), np.int8)
    H0 = np.zeros(T, np.int32)
    for i, stack in enumerate(stacks):
        H0[i] = len(stack)
        S0[i, :len(stack)] = [ids[c] for c in stack]
    longest = max([len(group.colors) for group in list(groups)[:3] if group is not None] + [GMAX])
    g = np.zeros((3, longest), np.int8)  # (as wide as the longest group: a misread one may exceed GMAX)
    gl = np.zeros(3, np.int32)
    avail = np.zeros(3, np.bool_)
    for slot, group in enumerate(list(groups)[:3]):
        if group is not None and not group.locked and group.colors:
            avail[slot] = True
            gl[slot] = len(group.colors)
            g[slot, :gl[slot]] = [ids[c] for c in group.colors]
    nb, ny, blocked = layout_arrays(layout)
    n, placed, best, rS, rH, rval, rmoves, rcl = _plan(
        S0, H0, g, gl, avail, nb, ny, blocked, clear_size, params(net), beam or S.BEAM, lookahead,
        S.LOOK_BOARDS, S.LOOK_TRAYS, S.LOOK_BEAM, left)
    if n == 0:
        return S.Plan(value=S.board_value(layout, stacks, clear_size), board=list(stacks))
    board, moves = list(stacks), []
    for k in range(placed):  # (the reference rules give each move's own cleared count)
        slot, cell = int(rmoves[best, k, 0]), int(rmoves[best, k, 1])
        board, cleared = R.place(layout, board, cell, groups[slot].colors, clear_size)
        moves.append(S.Move(slot, cell, cleared))
    return S.Plan(moves, float(rval[best]), board, sum(m.cleared for m in moves))


def warm_up() -> None:
    """Compile (or load the cached compilation of) the kernels: the first plan would take seconds otherwise."""
    cells = [SimpleNamespace(x=240 + 150 * c, y=569 + 150 * r, kind="empty") for c, r in ((0, 0), (0, 1), (1, 0))]
    group = SimpleNamespace(colors=("a", "b"), locked=False)
    plan(R.make_layout(cells), [(), (), ()], [group, group, None], 10)
