"""Learns what a board is worth: fitted value iteration on simulated games (`python train_value.py`, minutes to an hour).

The solver judges the boards of its search by a number. `solver.board_value` is a hand-made formula; this script fits a
small network (`solver_fast.NF` colour-blind features of the board > `HID` tanh units > one number) to the points that
actually followed, and writes it to the profile's `value_net.npy`, which `solver_fast` then plays with:

1. Play simulated games of every stage in `benchmark.STAGES` with the solver as it is now (the formula in the first round,
   then the latest network) and record the board's features at the start of every turn and the score at that moment.
2. The target of a board is a mix of what really followed (the points the game made from there: right on average, but very
   noisy because the spawns are random) and a one-step estimate (the points of the next turn plus the old network's value
   of the next board: less noisy, but only as good as the old network): `lam` is the share of the first.
3. Fit the network to the targets of the last `window` rounds, play with it, and measure it on games of its own seeds.

The best network of the rounds (by the win rate of its worst stage, then the mean over the stages) is written at the end.
`--focus` plays more games of the hardest stage. The networks are small, the games are compiled and run on every
processor: 16 rounds of 800 games per stage take about forty minutes.
"""

from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

import numpy as np

import benchmark as B
import game_profile as G
import solver as S
import solver_fast as F

MAX_TURNS = 160  # turns recorded of a game
EVAL_SEED = 1_000_000  # the games the rounds are measured on never train


def collect(stage: B.Stage, net: np.ndarray | None, seeds) -> list[tuple[np.ndarray, np.ndarray, int]]:
    """Games of the solver on `stage` (with `net`, or the formula): (features per turn start, score per turn start, final score)."""
    nb, ny, needs, palette = B.stage_arrays(stage)
    params = F.params(net)

    def one(seed: int):
        feats = np.zeros((MAX_TURNS, F.NF))
        scores = np.zeros(MAX_TURNS, np.int64)
        score, turns = F.play_game(seed, nb, ny, needs, stage.target, palette, 2, params, S.BEAM, S.LOOK_BOARDS, S.LOOK_TRAYS,
                                   S.LOOK_BEAM, B.CLEAR, B.MAX_TURNS, feats, scores)
        turns = min(turns, MAX_TURNS)
        return feats[:turns], scores[:turns].astype(float), min(score, stage.target)

    return [g for g in F.run_threads(one, seeds) if len(g[1])]


def value_of(net: np.ndarray, X: np.ndarray) -> np.ndarray:
    """The network's value of the feature rows `X` (the same arithmetic as the compiled one)."""
    n = F.HID * F.NF
    w1, b1, w2, b2 = net[:n].reshape(F.HID, F.NF), net[n:n + F.HID], net[n + F.HID:n + 2 * F.HID], net[-1]
    return np.tanh(X @ w1.T + b1) @ w2 + b2


def targets(games, old: np.ndarray | None, lam: float) -> tuple[np.ndarray, np.ndarray]:
    """(feature rows, target) of the recorded games: `lam` of the points that really followed, the rest the next turn's
    points plus the `old` network's value of the next board (the last turn of a game has only what really followed)."""
    X, y = [], []
    for feats, scores, final in games:
        real = final - scores
        if old is None or lam >= 1.0:
            target = real
        else:
            step = np.empty(len(scores))
            step[:-1] = scores[1:] - scores[:-1] + value_of(old, feats[1:])
            step[-1] = real[-1]
            target = lam * real + (1 - lam) * step
        X.append(feats)
        y.append(target)
    return np.vstack(X), np.concatenate(y)


def fit(X: np.ndarray, y: np.ndarray, epochs: int = 60, lr: float = 2e-3, batch: int = 1024, seed: int = 0, decay: float = 1e-5):
    """A network (as the flat array of `solver_fast`: input weights, biases, output weights, output bias, the inputs'
    standardisation folded into the first layer) fitted to the targets by Adam, the best epoch on a tenth held back.
    Returns (net, R^2 on the held-back tenth)."""
    rng = np.random.default_rng(seed)
    mean, std = X.mean(0), X.std(0)
    std[std < 1e-9] = 1.0
    Z, t = (X - mean) / std, y / 100.0
    order = rng.permutation(len(Z))
    held, train = order[:len(Z) // 10], order[len(Z) // 10:]
    w1 = rng.normal(0, 1 / np.sqrt(F.NF), (F.HID, F.NF))
    b1 = np.zeros(F.HID)
    w2 = rng.normal(0, 1 / np.sqrt(F.HID), F.HID)
    b2 = np.array([t.mean()])
    params = [w1, b1, w2, b2]
    m1, m2, steps, best = [np.zeros_like(p) for p in params], [np.zeros_like(p) for p in params], 0, (np.inf, None)
    for _ in range(epochs):
        for start in range(0, len(train), batch):
            rows = train[start:start + batch]
            z, target = Z[rows], t[rows]
            h = np.tanh(z @ w1.T + b1)
            err = (h @ w2 + b2[0] - target) / len(rows)
            dh = np.outer(err, w2) * (1 - h * h)
            grads = [dh.T @ z + decay * w1, dh.sum(0), h.T @ err + decay * w2, np.array([err.sum()])]
            steps += 1
            for k, (p, g) in enumerate(zip(params, grads)):
                m1[k] = 0.9 * m1[k] + 0.1 * g
                m2[k] = 0.999 * m2[k] + 0.001 * g * g
                p -= lr * (m1[k] / (1 - 0.9 ** steps)) / (np.sqrt(m2[k] / (1 - 0.999 ** steps)) + 1e-8)
        loss = ((np.tanh(Z[held] @ w1.T + b1) @ w2 + b2[0] - t[held]) ** 2).mean()
        if loss < best[0]:
            best = (loss, [p.copy() for p in params])
        train = rng.permutation(train)
    w1, b1, w2, b2 = best[1]
    w1f = w1 / std
    net = np.concatenate([w1f.ravel(), b1 - w1f @ mean, w2 * 100.0, b2 * 100.0])
    return net, 1 - best[0] / t[held].var()


def win_rates(net: np.ndarray | None, games: int) -> dict[str, float]:
    """The solver's win rate with `net` per stage on games of the evaluation seeds."""
    rates = {}
    for name, stage in B.STAGES.items():
        results = F.run_threads(lambda seed: B.play(stage, "solver", seed, net), range(EVAL_SEED, EVAL_SEED + games))
        rates[name] = sum(score >= stage.target for score, _ in results) / games
    return rates


def _better(rates: dict[str, float], than: dict[str, float]) -> bool:
    """Is this network better: a higher worst stage, then a higher mean?"""
    return (min(rates.values()), sum(rates.values())) > (min(than.values()), sum(than.values()))


def train(rounds: int, games: int, lam: float, window: int, eval_games: int, start: np.ndarray | None,
          focus: str | None = None, focus_factor: int = 3) -> tuple[np.ndarray, dict]:
    """The rounds; the best network and its win rates per stage. The games of the `focus` stage are `focus_factor` times as many."""
    store: list[list] = []
    net = start
    best_net, best_rates = start, win_rates(start, eval_games) if start is not None else {"-": -1.0}
    print(f"start: {_show(best_rates)}", flush=True)
    first = 1
    for r in range(rounds):
        began = time.monotonic()
        data = []
        for name, stage in B.STAGES.items():
            count = games * (focus_factor if name == focus else 1)
            data += collect(stage, net, range(first, first + count))
            first += count
        store = (store + [data])[-window:]
        X, y = targets([g for round_ in store for g in round_], net, lam)
        net, r2 = fit(X, y)
        rates = win_rates(net, eval_games)
        if _better(rates, best_rates):
            best_net, best_rates = net, rates
        print(f"round {r + 1}/{rounds}: {len(X)} boards, R2 {r2:.2f}, {_show(rates)}, mean {sum(rates.values()) / len(rates):.0%}"
              f" ({time.monotonic() - began:.0f} s)", flush=True)
    return best_net, best_rates


def _show(rates: dict[str, float]) -> str:
    return ", ".join(f"{name} {rate:.0%}" for name, rate in rates.items())


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--profile", default=G.DEFAULT_NAME)
    p.add_argument("--rounds", type=int, default=12)
    p.add_argument("--games", type=int, default=600, help="games per stage and round")
    p.add_argument("--lam", type=float, default=0.2, help="share of the points that really followed in the target (the rest: one-step estimate)")
    p.add_argument("--window", type=int, default=4, help="rounds of games the fit looks at")
    p.add_argument("--eval-games", type=int, default=300, help="games per stage a round is measured on")
    p.add_argument("--focus", choices=list(B.STAGES), help="a stage to play more games of (the hardest one)")
    p.add_argument("--focus-factor", type=int, default=3, help="how many times as many games the focus stage gets")
    p.add_argument("--fresh", action="store_true", help="start from the formula, not from the profile's network")
    p.add_argument("--out", help="where to write the network (default: the profile's value_net.npy)")
    args = p.parse_args()
    folder = G.load(args.profile).dir
    out = Path(args.out) if args.out else folder / F.NET_FILE
    start = None if args.fresh else F.load_net(folder)
    net, rates = train(args.rounds, args.games, args.lam, args.window, args.eval_games, start, args.focus, args.focus_factor)
    np.save(out, net)
    print(f"wrote {out} ({_show(rates)})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
