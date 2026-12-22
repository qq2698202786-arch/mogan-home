"""骗子酒馆 · Liar's Bar 服务端权威规则引擎与多人联机房间中心。

设计原则：
  · 与上游 huhu2008/liars-bar (MIT) packages/engine 规则 100% 对齐：
    20 张牌（Q×6 + K×6 + A×6 + JOKER×2）、2–4 人入座、6 格递进左轮、
    赖子可充当目标点数、手牌打完路径 A/B 结算与 AI 概率推理；
  · 强绑定莫干地球之家账号（user.id / display_name），刷新/重连自动回到原座位；
  · 防作弊投影：下发给每个客户端的牌局状态均按该玩家视角旋转（自己在 0 号位），
    且对手手牌、未揭开 pendingPlay、牌堆与弃牌堆全部替换为等长占位符，绝不泄露真实牌面；
  · 空位由 AI 机器人按所选角色性格补齐，断线/超时自动托管，确保不卡桌。
"""

from __future__ import annotations

import asyncio
import copy
import random
import secrets
import time
from dataclasses import dataclass, field
from typing import Any

from fastapi import WebSocket

# ── 牌组与角色常量（与上游保持一致） ────────────────────────────────────

TABLE_RANKS = ("Q", "K", "A")
JOKER_RANK = "JOKER"
SUITS = ("S", "H", "D", "C")
COPIES_PER_RANK = 6
JOKER_COPIES = 2
DECK_SIZE = COPIES_PER_RANK * 3 + JOKER_COPIES  # 20
HAND_SIZE = 5
CHAMBERS = 6
MIN_PLAY = 1
MAX_PLAY = 3
MIN_SEATS = 2
MAX_SEATS = 4

RANK_ORDER = ("A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K")

CHARACTER_PROFILES: dict[str, dict[str, Any]] = {
    "fox": {"name": "狡狐·维克斯", "aggression": 0.62, "lieBias": 0.45, "tactic": "reserveTruth"},
    "raven": {"name": "鸦先生", "aggression": 0.48, "lieBias": 0.52, "tactic": "doubtTriple"},
    "boar": {"name": "屠夫·大壮", "aggression": 0.24, "lieBias": 0.06, "tactic": None},
    "cat": {"name": "小猫·米拉", "aggression": 0.58, "lieBias": 0.40, "tactic": None},
    "mage": {"name": "老法师·奥登", "aggression": 0.44, "lieBias": 0.38, "tactic": None},
    "rogue": {"name": "浪人·希拉", "aggression": 0.68, "lieBias": 0.52, "tactic": None},
}
CHARACTER_IDS = tuple(CHARACTER_PROFILES.keys())
ROOM_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"


# ── Mulberry32 可复现随机数 ────────────────────────────────────────────

def _u32(v: int) -> int:
    return v & 0xFFFFFFFF


def _imul(a: int, b: int) -> int:
    res = (a * b) & 0xFFFFFFFF
    return res - 0x100000000 if res & 0x80000000 else res


class Mulberry32:
    def __init__(self, seed: int) -> None:
        self.s = _u32(seed)

    def next(self) -> float:
        self.s = _u32(self.s + 0x6D2B79F5)
        t = self.s
        t = _u32(_imul(t ^ (t >> 15), 1 | t))
        t = _u32(t + _u32(_imul(t ^ (t >> 7), 61 | t))) ^ t
        return _u32(t ^ (t >> 14)) / 4294967296.0

    def int(self, n: int) -> int:
        return int(self.next() * n)

    def shuffle(self, items: list[Any]) -> list[Any]:
        arr = list(items)
        for i in range(len(arr) - 1, 0, -1):
            j = self.int(i + 1)
            arr[i], arr[j] = arr[j], arr[i]
        return arr


# ── 纯规则引擎（与 packages/engine/src/reducer.ts 一一对应） ──────────

def create_deck() -> list[dict[str, str]]:
    deck: list[dict[str, str]] = []
    for rank in TABLE_RANKS:
        for i in range(COPIES_PER_RANK):
            suit = SUITS[i % 4]
            cid = f"{rank}{suit}" if i < 4 else f"{rank}{suit}_{i}"
            deck.append({"id": cid, "rank": rank, "suit": suit})
    deck.append({"id": "JOKER_1", "rank": JOKER_RANK, "suit": "S"})
    deck.append({"id": "JOKER_2", "rank": JOKER_RANK, "suit": "H"})
    return deck


def _log(state: dict[str, Any], kind: str, text: str, **extra: Any) -> None:
    state["seq"] += 1
    entry: dict[str, Any] = {
        "seq": state["seq"],
        "round": state["round"],
        "kind": kind,
        "text": text,
    }
    entry.update(extra)
    state["log"].append(entry)


def _alive_players(state: dict[str, Any]) -> list[dict[str, Any]]:
    return [p for p in state["players"] if p["alive"]]


def _next_alive_seat(state: dict[str, Any], from_seat: int) -> int:
    n = len(state["players"])
    for i in range(1, n + 1):
        seat = (from_seat + i) % n
        if state["players"][seat]["alive"]:
            return seat
    return from_seat


def _draw(state: dict[str, Any], rng: Mulberry32) -> dict[str, str] | None:
    if not state["deck"]:
        if not state["discard"]:
            return None
        state["deck"] = rng.shuffle(state["discard"])
        state["discard"] = []
    return state["deck"].pop() if state["deck"] else None


def _start_round(state: dict[str, Any], events: list[dict[str, Any]]) -> None:
    rng = Mulberry32(state["rng"])

    for p in state["players"]:
        state["discard"].extend(p["hand"])
        p["hand"] = []
    if state["pendingPlay"]:
        state["discard"].extend(state["pendingPlay"]["cards"])
        state["pendingPlay"] = None
    state["tableCard"] = None

    state["round"] += 1
    state["phase"] = "turn"
    state["lastReveal"] = None
    state["roundWinnerSeat"] = None
    state["publicCards"] = []

    alive = _alive_players(state)
    needed = len(alive) * HAND_SIZE
    if len(state["deck"]) < needed and state["discard"]:
        state["deck"] = rng.shuffle(state["deck"] + state["discard"])
        state["discard"] = []

    available = len(state["deck"]) + len(state["discard"])
    hand_size = min(HAND_SIZE, max(0, available // max(1, len(alive))))
    if hand_size < HAND_SIZE:
        _log(state, "deal", f"这一轮牌不够，每人只发 {hand_size} 张")

    table_rank = TABLE_RANKS[rng.int(len(TABLE_RANKS))]
    table_suit = SUITS[rng.int(len(SUITS))]
    state["tableCard"] = {"id": f"TABLE_{table_rank}", "rank": table_rank, "suit": table_suit}
    state["targetRank"] = table_rank

    for p in alive:
        for _ in range(hand_size):
            card = _draw(state, rng)
            if card:
                p["hand"].append(card)
        events.append({"t": "DEALT", "seat": p["seat"], "count": len(p["hand"])})

    starter = alive[(state["round"] - 1) % len(alive)]
    state["turnSeat"] = starter["seat"]
    state["rng"] = rng.s

    _log(state, "round", f"第 {state['round']} 轮开始 · 目标点数 {state['targetRank']}")
    events.append(
        {
            "t": "ROUND_START",
            "round": state["round"],
            "targetRank": state["targetRank"],
            "turnSeat": state["turnSeat"],
        }
    )


def create_game(names: list[str], *, seed: int | None = None, bot_seats: set[int] | None = None) -> dict[str, Any]:
    if len(names) < MIN_SEATS or len(names) > MAX_SEATS:
        raise ValueError(f"座位数必须在 {MIN_SEATS}..{MAX_SEATS} 之间")
    seed_u = _u32(seed if seed is not None else int(time.time() * 1000) ^ secrets.randbits(32)) or 1
    bots = bot_seats or set()
    players = [
        {"id": f"p{seat}", "name": name, "seat": seat, "hand": [], "alive": True, "isBot": seat in bots}
        for seat, name in enumerate(names)
    ]
    rng = Mulberry32(seed_u)
    deck = rng.shuffle(create_deck())
    state: dict[str, Any] = {
        "seed": seed_u,
        "rng": rng.s,
        "round": 0,
        "phase": "turn",
        "deck": deck,
        "discard": [],
        "targetRank": None,
        "tableCard": None,
        "players": players,
        "turnSeat": 0,
        "pendingPlay": None,
        "bullets": 1,
        "lastReveal": None,
        "winnerSeat": None,
        "roundWinnerSeat": None,
        "liesBySeat": [0] * len(names),
        "correctChallenges": [0] * len(names),
        "publicCards": [],
        "log": [],
        "seq": 0,
    }
    events: list[dict[str, Any]] = []
    _start_round(state, events)
    return state


def apply_command(previous: dict[str, Any], command: dict[str, Any]) -> tuple[dict[str, Any], list[dict[str, Any]], str | None]:
    state = copy.deepcopy(previous)
    events: list[dict[str, Any]] = []
    cmd_t = command.get("t")

    if state["phase"] == "game_end" and cmd_t != "NEXT_ROUND":
        return previous, [], "GAME_OVER"

    if cmd_t == "PLAY":
        if state["phase"] != "turn":
            return previous, [], "BAD_PHASE"
        seat = int(command.get("seat", -1))
        if seat < 0 or seat >= len(state["players"]):
            return previous, [], "NOT_A_PLAYER"
        player = state["players"][seat]
        if not player["alive"]:
            return previous, [], "NOT_A_PLAYER"
        if state["turnSeat"] != seat:
            return previous, [], "NOT_YOUR_TURN"

        # 路径 A：上一手有人打完手牌，下家不质疑则直接结束本轮
        if state["roundWinnerSeat"] is not None:
            winner = state["roundWinnerSeat"]
            state["phase"] = "round_end"
            if state["pendingPlay"]:
                state["discard"].extend(state["pendingPlay"]["cards"])
                state["pendingPlay"] = None
            _log(
                state,
                "end",
                f"{state['players'][winner]['name']} 打完了手牌，没人质疑，赢下这一轮",
                seat=winner,
            )
            events.append({"t": "ROUND_END", "winnerSeat": winner})
            return state, events, None

        ids = list(command.get("cardIds") or [])
        if len(ids) < MIN_PLAY or len(ids) > MAX_PLAY:
            return previous, [], "BAD_CARD_COUNT"
        if len(set(ids)) != len(ids):
            return previous, [], "DUPLICATE_CARD"

        by_id = {c["id"]: c for c in player["hand"]}
        if any(cid not in by_id for cid in ids):
            return previous, [], "CARD_NOT_IN_HAND"
        cards = [by_id[cid] for cid in ids]
        id_set = set(ids)
        player["hand"] = [c for c in player["hand"] if c["id"] not in id_set]

        claim = state["targetRank"]
        if state["pendingPlay"]:
            state["discard"].extend(state["pendingPlay"]["cards"])
        state["pendingPlay"] = {"seat": seat, "cards": cards, "claimCount": len(cards)}
        state["turnSeat"] = _next_alive_seat(state, seat)

        _log(state, "play", f"{player['name']} 打出 {len(cards)} 张，声明全是 {claim}", seat=seat)
        events.append({"t": "PLAYED", "seat": seat, "count": len(cards), "claim": claim})

        if not player["hand"]:
            state["roundWinnerSeat"] = seat
            _log(state, "end", f"{player['name']} 打完了手牌", seat=seat)

        return state, events, None

    if cmd_t == "PASS":
        if state["phase"] != "turn":
            return previous, [], "BAD_PHASE"
        seat = int(command.get("seat", -1))
        if state["turnSeat"] != seat:
            return previous, [], "NOT_YOUR_TURN"
        me = state["players"][seat]
        if not me["alive"]:
            return previous, [], "NOT_A_PLAYER"
        if me["hand"]:
            return previous, [], "HAS_CARDS"
        if state["pendingPlay"] and state["pendingPlay"]["seat"] != seat:
            return previous, [], "CAN_CHALLENGE"

        anyone = any(
            p["alive"] and (p["hand"] or (state["pendingPlay"] and state["pendingPlay"]["seat"] != p["seat"]))
            for p in state["players"]
        )
        if not anyone:
            state["phase"] = "round_end"
            if state["pendingPlay"]:
                state["discard"].extend(state["pendingPlay"]["cards"])
                state["pendingPlay"] = None
            state["roundWinnerSeat"] = None
            _log(state, "end", "所有人都打空了手牌，这一轮作废")
            events.append({"t": "ROUND_END", "winnerSeat": None})
            return state, events, None

        state["turnSeat"] = _next_alive_seat(state, seat)
        _log(state, "pass", f"{me['name']} 手里没牌，过", seat=seat)
        return state, events, None

    if cmd_t == "CHALLENGE":
        if state["phase"] != "turn":
            return previous, [], "BAD_PHASE"
        pending = state["pendingPlay"]
        if not pending:
            return previous, [], "NOTHING_TO_CHALLENGE"
        seat = int(command.get("seat", -1))
        if state["turnSeat"] != seat:
            return previous, [], "NOT_YOUR_TURN"
        if pending["seat"] == seat:
            return previous, [], "SELF_CHALLENGE"

        challenger = state["players"][seat]
        player = state["players"][pending["seat"]]
        truthful = all(c["rank"] == state["targetRank"] or c["rank"] == JOKER_RANK for c in pending["cards"])

        if not truthful:
            state["liesBySeat"][pending["seat"]] += 1
            state["correctChallenges"][seat] += 1

        punished_seat = seat if truthful else pending["seat"]
        punished = state["players"][punished_seat]

        state["discard"].extend(pending["cards"])
        state["publicCards"].extend(pending["cards"])
        state["pendingPlay"] = None

        _log(state, "challenge", f"{challenger['name']} 质疑 {player['name']}", seat=seat)
        events.append({"t": "CHALLENGED", "seat": seat, "targetSeat": pending["seat"]})
        events.append(
            {
                "t": "REVEALED",
                "playSeat": pending["seat"],
                "challengerSeat": seat,
                "cards": pending["cards"],
                "truthful": truthful,
            }
        )
        _log(
            state,
            "reveal",
            f"{player['name']} 说的是真的" if truthful else f"{player['name']} 撒谎了",
            cards=pending["cards"],
            seat=pending["seat"],
        )

        rng = Mulberry32(state["rng"])
        chamber = rng.int(CHAMBERS)
        state["rng"] = rng.s
        bullets_before = state["bullets"]
        died = chamber < bullets_before

        if died:
            punished["alive"] = False
            state["discard"].extend(punished["hand"])
            punished["hand"] = []
        else:
            state["bullets"] = min(CHAMBERS, state["bullets"] + 1)

        state["lastReveal"] = {
            "playSeat": pending["seat"],
            "challengerSeat": seat,
            "cards": pending["cards"],
            "truthful": truthful,
            "punishedSeat": punished_seat,
            "chamber": chamber,
            "died": died,
            "bullets": bullets_before,
        }

        _log(
            state,
            "shot",
            f"{punished['name']} 扣下扳机 —— 第 {chamber + 1} 号弹仓有子弹，出局"
            if died
            else f"{punished['name']} 扣下扳机 —— 空枪，弹仓加到 {state['bullets']}/6",
            seat=punished_seat,
        )
        events.append(
            {
                "t": "SHOT",
                "seat": punished_seat,
                "died": died,
                "chamber": chamber,
                "bullets": bullets_before,
            }
        )
        if died:
            events.append({"t": "ELIMINATED", "seat": punished_seat})
            _log(state, "eliminate", f"{punished['name']} 被抬出酒馆", seat=punished_seat)

        if state["roundWinnerSeat"] == pending["seat"]:
            finisher_alive = (not died) if punished_seat == pending["seat"] else True
            if truthful and finisher_alive:
                _log(state, "end", f"{player['name']} 说的是真的，赢下这一轮", seat=pending["seat"])
            else:
                state["roundWinnerSeat"] = None
                _log(
                    state,
                    "end",
                    f"{player['name']} 的手牌已经打完，但这一轮作废"
                    if truthful
                    else f"{player['name']} 撒谎被抓住，本轮赢面作废",
                    seat=pending["seat"],
                )

        state["phase"] = "round_end"
        alive = _alive_players(state)
        winner = alive[0]["seat"] if len(alive) == 1 else (punished_seat if len(alive) == 0 else None)
        if winner is not None:
            state["winnerSeat"] = winner
            state["roundWinnerSeat"] = None
            state["phase"] = "game_end"
            _log(state, "end", f"{state['players'][winner]['name']} 是活到最后的人", seat=winner)
            events.append({"t": "ROUND_END", "winnerSeat": winner})
            events.append({"t": "GAME_END", "winnerSeat": winner})
        else:
            events.append({"t": "ROUND_END", "winnerSeat": state["roundWinnerSeat"]})
        return state, events, None

    if cmd_t == "NEXT_ROUND":
        if state["phase"] != "round_end":
            return previous, [], "BAD_PHASE"
        if len(_alive_players(state)) <= 1:
            return previous, [], "GAME_OVER"
        _start_round(state, events)
        return state, events, None

    return previous, [], "UNKNOWN_COMMAND"


# ── AI 机器人决策（与 packages/engine/src/ai.ts 对齐） ─────────────────

def _clamp01(v: float) -> float:
    return max(0.0, min(1.0, v))


def _hypergeom_all(k: int, pool: int, n: int) -> float:
    if n <= 0:
        return 1.0
    if n > pool or n > k:
        return 0.0
    p = 1.0
    for i in range(n):
        p *= (k - i) / (pool - i)
    return _clamp01(p)


def choose_ai_action(state: dict[str, Any], seat: int, char_id: str) -> dict[str, Any]:
    prof = CHARACTER_PROFILES.get(char_id, CHARACTER_PROFILES["fox"])
    base_aggr = float(prof["aggression"])
    base_lie = float(prof["lieBias"])
    tactic = prof.get("tactic")

    my_caught = state["liesBySeat"][seat] if seat < len(state["liesBySeat"]) else 0
    shrink = max(0.35, 1.0 - my_caught * 0.22)
    confidence = 1.0 + min(state["correctChallenges"][seat], 3) * 0.15
    lie_bias = base_lie * shrink
    aggression = min(0.95, base_aggr * confidence)

    me = state["players"][seat]
    target = state["targetRank"]
    if not me["alive"] or not target or state["turnSeat"] != seat:
        return {"t": "PASS", "seat": seat}

    pending = state["pendingPlay"]
    can_challenge = bool(pending and pending["seat"] != seat)

    if not me["hand"]:
        return {"t": "CHALLENGE", "seat": seat} if can_challenge else {"t": "PASS", "seat": seat}

    if pending and can_challenge:
        pub = state["publicCards"]
        mine_rank = sum(1 for c in me["hand"] if c["rank"] == target)
        pub_rank = sum(1 for c in pub if c["rank"] == target)
        rem_rank = max(0, COPIES_PER_RANK - mine_rank - pub_rank)
        unseen = max(1, DECK_SIZE - len(me["hand"]) - len(pub))
        claim_count = pending["claimCount"]
        hist = state["liesBySeat"][pending["seat"]]
        aggr = min(1.0, aggression + 0.32) if (tactic == "doubtTriple" and claim_count == 3) else aggression

        if claim_count > rem_rank:
            return {"t": "CHALLENGE", "seat": seat}

        prior = _hypergeom_all(rem_rank, unseen, claim_count)
        lie_prior = _clamp01(0.1 + max(0, hist) * 0.16 + max(0, claim_count - 1) * 0.09)
        truth = _clamp01(prior * (1.0 - lie_prior))
        chance = (1.0 - truth) * 0.55 * max(0.0, aggr) * (1.0 + min(max(0, hist), 3) * 0.25)
        if state["roundWinnerSeat"] == pending["seat"]:
            chance *= 1.4
        if random.random() < min(0.95, chance):
            return {"t": "CHALLENGE", "seat": seat}

    truthful = [c for c in me["hand"] if c["rank"] == target or c["rank"] == JOKER_RANK]
    reserve_truth = tactic == "reserveTruth" and len(me["hand"]) == 2 and len(truthful) == 1
    bluff_only = (len(truthful) == 0) or (
        random.random() <= (min(0.9, lie_bias * 1.45) if reserve_truth else lie_bias)
    )
    hand_size = len(me["hand"])
    cap = min(MAX_PLAY, hand_size)
    t_cnt = 0 if bluff_only else len(truthful)
    aggr_p = aggression * 0.6 if bluff_only else aggression

    if reserve_truth and bluff_only:
        count = 1
    elif t_cnt >= hand_size:
        count = cap
    elif hand_size <= cap:
        count = cap if random.random() < (0.25 + 0.5 * aggr_p) else max(1, min(t_cnt, cap))
    elif t_cnt >= 2 and random.random() < (0.3 + 0.35 * aggr_p):
        count = 2
    elif t_cnt == 0 and hand_size >= 4 and random.random() < 0.1:
        count = 2
    else:
        count = 1

    real = [c for c in me["hand"] if c["rank"] == target]
    jokers = [c for c in me["hand"] if c["rank"] == JOKER_RANK]
    lies = sorted(
        [c for c in me["hand"] if c["rank"] != target and c["rank"] != JOKER_RANK],
        key=lambda c: (RANK_ORDER.index(c["rank"]) if c["rank"] in RANK_ORDER else 99, c["id"]),
    )
    primary = (real + jokers) if not bluff_only else lies
    secondary = lies if not bluff_only else (real + jokers)
    picked: list[dict[str, str]] = []
    seen_ids: set[str] = set()
    for c in primary + secondary:
        if len(picked) >= count:
            break
        if c["id"] not in seen_ids:
            seen_ids.add(c["id"])
            picked.append(c)

    if picked:
        return {"t": "PLAY", "seat": seat, "cardIds": [c["id"] for c in picked]}
    return {"t": "PLAY", "seat": seat, "cardIds": [me["hand"][0]["id"]]}


# ── 防作弊旋转投影：每个客户端永远以 0 号位看自己，绝不泄露他家手牌 ────

def _rot(seat: int | None, viewer: int, n: int) -> int | None:
    if seat is None:
        return None
    return (seat - viewer) % n


def _dummy_cards(prefix: str, count: int) -> list[dict[str, str]]:
    return [{"id": f"__h_{prefix}_{i}", "rank": "Q", "suit": "S"} for i in range(count)]


def project_state_for_viewer(state: dict[str, Any], viewer_seat: int) -> dict[str, Any]:
    n = len(state["players"])
    rot_players: list[dict[str, Any]] = []
    for rel in range(n):
        orig_seat = (viewer_seat + rel) % n
        p = state["players"][orig_seat]
        hand = copy.deepcopy(p["hand"]) if rel == 0 else _dummy_cards(f"s{rel}", len(p["hand"]))
        rot_players.append(
            {
                "id": p["id"],
                "name": p["name"],
                "seat": rel,
                "hand": hand,
                "alive": p["alive"],
                "isBot": p["isBot"],
            }
        )

    pending = state["pendingPlay"]
    rot_pending = (
        {
            "seat": _rot(pending["seat"], viewer_seat, n),
            "cards": _dummy_cards("pend", pending["claimCount"]),
            "claimCount": pending["claimCount"],
        }
        if pending
        else None
    )

    lr = state["lastReveal"]
    rot_lr = (
        {
            "playSeat": _rot(lr["playSeat"], viewer_seat, n),
            "challengerSeat": _rot(lr["challengerSeat"], viewer_seat, n),
            "cards": copy.deepcopy(lr["cards"]),
            "truthful": lr["truthful"],
            "punishedSeat": _rot(lr["punishedSeat"], viewer_seat, n),
            "chamber": lr["chamber"],
            "died": lr["died"],
            "bullets": lr["bullets"],
        }
        if lr
        else None
    )

    rot_log = []
    for entry in state["log"]:
        e = dict(entry)
        if "seat" in e and e["seat"] is not None:
            e["seat"] = _rot(e["seat"], viewer_seat, n)
        rot_log.append(e)

    lies = [0] * n
    lies[0] = state["liesBySeat"][viewer_seat] if viewer_seat < len(state["liesBySeat"]) else 0

    return {
        "seed": state["seed"],
        "rng": 0,  # 不泄露服务端 RNG 游标，防止客户端推算弹仓与牌堆
        "round": state["round"],
        "phase": state["phase"],
        "deck": _dummy_cards("deck", len(state["deck"])),
        "discard": _dummy_cards("disc", len(state["discard"])),
        "targetRank": state["targetRank"],
        "tableCard": copy.deepcopy(state["tableCard"]),
        "players": rot_players,
        "turnSeat": _rot(state["turnSeat"], viewer_seat, n),
        "pendingPlay": rot_pending,
        "bullets": state["bullets"],
        "lastReveal": rot_lr,
        "winnerSeat": _rot(state["winnerSeat"], viewer_seat, n),
        "roundWinnerSeat": _rot(state["roundWinnerSeat"], viewer_seat, n),
        "liesBySeat": lies,
        "correctChallenges": [0] * n,
        "publicCards": copy.deepcopy(state["publicCards"]),
        "log": rot_log,
        "seq": state["seq"],
    }


def rotate_events_for_viewer(events: list[dict[str, Any]], viewer_seat: int, n: int) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for ev in events:
        e = copy.deepcopy(ev)
        for key in ("seat", "targetSeat", "playSeat", "challengerSeat", "winnerSeat"):
            if key in e and e[key] is not None:
                e[key] = _rot(int(e[key]), viewer_seat, n)
        out.append(e)
    return out


# ── 房间与 WebSocket 会话管理 ──────────────────────────────────────────

@dataclass
class SeatSlot:
    seat: int
    character_id: str
    is_bot: bool = True
    user_id: int | None = None
    username: str = ""
    display_name: str = ""
    connected: bool = False


@dataclass
class RoomPeer:
    conn_id: str
    ws: WebSocket
    user_id: int
    username: str
    display_name: str
    room_id: str


@dataclass
class LiarsRoom:
    room_id: str
    host_user_id: int
    max_players: int = 4
    status: str = "lobby"  # "lobby" | "playing"
    # lobby 中的真人玩家列表（按加入顺序）: user_id -> {user_id, username, display_name, character_id, connected}
    members: list[dict[str, Any]] = field(default_factory=list)
    seats: list[SeatSlot] = field(default_factory=list)
    game: dict[str, Any] | None = None
    match_id: str = ""
    peers: dict[str, RoomPeer] = field(default_factory=dict)  # conn_id -> RoomPeer
    turn_task: asyncio.Task[None] | None = None
    cleanup_task: asyncio.Task[None] | None = None
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    last_round_seen: int = 0

    def cancel_timers(self) -> None:
        if self.turn_task and not self.turn_task.done():
            self.turn_task.cancel()
        self.turn_task = None

    def cancel_cleanup(self) -> None:
        if self.cleanup_task and not self.cleanup_task.done():
            self.cleanup_task.cancel()
        self.cleanup_task = None

    def seat_of_user(self, user_id: int) -> int | None:
        for slot in self.seats:
            if not slot.is_bot and slot.user_id == user_id:
                return slot.seat
        return None

    def lobby_payload(self) -> dict[str, Any]:
        return {
            "roomId": self.room_id,
            "hostUserId": self.host_user_id,
            "maxPlayers": self.max_players,
            "status": self.status,
            "members": [
                {
                    "userId": m["user_id"],
                    "username": m["username"],
                    "displayName": m["display_name"],
                    "characterId": m["character_id"],
                    "connected": m["connected"],
                    "isHost": m["user_id"] == self.host_user_id,
                }
                for m in self.members
            ],
        }


class LiarsBarHub:
    def __init__(self) -> None:
        self._rooms: dict[str, LiarsRoom] = {}
        self._lock = asyncio.Lock()

    def _new_room_id(self) -> str:
        for _ in range(20):
            code = "".join(secrets.choice(ROOM_ALPHABET) for _ in range(6))
            if code not in self._rooms:
                return code
        return secrets.token_hex(4).upper()

    def _pick_unused_char(self, used: set[str], preferred: str | None = None) -> str:
        if preferred in CHARACTER_PROFILES and preferred not in used:
            return preferred
        for cid in CHARACTER_IDS:
            if cid not in used:
                return cid
        return CHARACTER_IDS[0]

    def online_count(self) -> int:
        users: set[int] = set()
        for r in self._rooms.values():
            for p in r.peers.values():
                users.add(p.user_id)
        return len(users)

    def list_rooms(self) -> list[dict[str, Any]]:
        out = []
        for r in sorted(self._rooms.values(), key=lambda x: -x.updated_at):
            connected_users = {p.user_id for p in r.peers.values()}
            if not connected_users and r.status == "lobby":
                continue
            host = next((m for m in r.members if m["user_id"] == r.host_user_id), None)
            out.append(
                {
                    "roomId": r.room_id,
                    "status": r.status,
                    "hostName": host["display_name"] if host else "房主",
                    "humanCount": len(r.members),
                    "onlineCount": len(connected_users),
                    "maxPlayers": r.max_players,
                    "round": r.game["round"] if r.game else 0,
                }
            )
        return out

    async def create_room(self, user: dict[str, Any], *, max_players: int = 4, character_id: str = "fox") -> dict[str, Any]:
        max_p = max(MIN_SEATS, min(MAX_SEATS, int(max_players)))
        char = character_id if character_id in CHARACTER_PROFILES else "fox"
        async with self._lock:
            rid = self._new_room_id()
            room = LiarsRoom(
                room_id=rid,
                host_user_id=int(user["id"]),
                max_players=max_p,
                members=[
                    {
                        "user_id": int(user["id"]),
                        "username": str(user["username"]),
                        "display_name": str(user["display_name"]),
                        "character_id": char,
                        "connected": False,
                    }
                ],
            )
            self._rooms[rid] = room
            self._schedule_cleanup(room, delay=300.0)
            return room.lobby_payload()

    def _schedule_cleanup(self, room: LiarsRoom, delay: float = 300.0) -> None:
        room.cancel_cleanup()

        async def _clean() -> None:
            await asyncio.sleep(delay)
            async with self._lock:
                cur = self._rooms.get(room.room_id)
                if cur is room and not cur.peers:
                    cur.cancel_timers()
                    self._rooms.pop(room.room_id, None)

        room.cleanup_task = asyncio.create_task(_clean())

    async def _send_safe(self, ws: WebSocket, payload: dict[str, Any]) -> bool:
        try:
            await ws.send_json(payload)
            return True
        except Exception:
            return False

    async def _broadcast_room(
        self,
        room: LiarsRoom,
        events: list[dict[str, Any]] | None = None,
        *,
        is_command_result: bool = False,
        last_cmd: str | None = None,
    ) -> None:
        room.updated_at = time.time()
        peers = list(room.peers.values())
        if not peers:
            return
        lobby_info = room.lobby_payload()
        for peer in peers:
            if room.status == "playing" and room.game is not None:
                vseat = room.seat_of_user(peer.user_id)
                is_spectator = vseat is None
                actual_vseat = 0 if vseat is None else vseat
                n = len(room.seats)
                rot_chars = [room.seats[(actual_vseat + rel) % n].character_id for rel in range(n)]
                rot_meta = [
                    {
                        "seat": rel,
                        "characterId": room.seats[(actual_vseat + rel) % n].character_id,
                        "displayName": room.seats[(actual_vseat + rel) % n].display_name,
                        "userId": room.seats[(actual_vseat + rel) % n].user_id,
                        "isBot": room.seats[(actual_vseat + rel) % n].is_bot,
                        "connected": room.seats[(actual_vseat + rel) % n].connected,
                    }
                    for rel in range(n)
                ]
                msg: dict[str, Any] = {
                    "t": "STATE",
                    "room": lobby_info,
                    "matchId": room.match_id,
                    "viewerSeat": actual_vseat,
                    "spectator": is_spectator,
                    "characters": rot_chars,
                    "seatMeta": rot_meta,
                    "game": project_state_for_viewer(room.game, actual_vseat),
                    "events": rotate_events_for_viewer(events or [], actual_vseat, n),
                    "isUpdate": is_command_result,
                    "lastCmd": last_cmd,
                }
            else:
                msg = {"t": "LOBBY", "room": lobby_info}
            await self._send_safe(peer.ws, msg)

    async def join(self, room_id: str, ws: WebSocket, user: dict[str, Any], preferred_char: str | None = None) -> RoomPeer | None:
        rid = room_id.strip().upper()
        uid = int(user["id"])
        uname = str(user["username"])
        dname = str(user["display_name"])
        conn_id = secrets.token_urlsafe(10)

        async with self._lock:
            room = self._rooms.get(rid)
            if room is None:
                return None
            room.cancel_cleanup()

            peer = RoomPeer(conn_id=conn_id, ws=ws, user_id=uid, username=uname, display_name=dname, room_id=rid)
            room.peers[conn_id] = peer

            # 更新已有成员或加入大厅
            existing = next((m for m in room.members if m["user_id"] == uid), None)
            if existing is not None:
                existing["connected"] = True
                existing["display_name"] = dname
                if room.status == "playing":
                    seat = room.seat_of_user(uid)
                    if seat is not None:
                        room.seats[seat].connected = True
            elif room.status == "lobby" and len(room.members) < room.max_players:
                used = {m["character_id"] for m in room.members}
                char = self._pick_unused_char(used, preferred_char)
                room.members.append(
                    {
                        "user_id": uid,
                        "username": uname,
                        "display_name": dname,
                        "character_id": char,
                        "connected": True,
                    }
                )
            # 若已开局且不在座位上，则以观战者身份接入（不破坏正在进行的牌局）
            await self._broadcast_room(room)
            return peer

    async def leave(self, peer: RoomPeer, *, explicit: bool = False) -> None:
        async with self._lock:
            room = self._rooms.get(peer.room_id)
            if room is None:
                return
            room.peers.pop(peer.conn_id, None)
            still_here = any(p.user_id == peer.user_id for p in room.peers.values())
            if not still_here:
                m = next((x for x in room.members if x["user_id"] == peer.user_id), None)
                if explicit and room.status == "lobby":
                    room.members = [x for x in room.members if x["user_id"] != peer.user_id]
                    if room.host_user_id == peer.user_id and room.members:
                        room.host_user_id = room.members[0]["user_id"]
                elif m is not None:
                    m["connected"] = False

                if room.status == "playing":
                    seat = room.seat_of_user(peer.user_id)
                    if seat is not None:
                        room.seats[seat].connected = False
                        if explicit and room.game is not None:
                            # 主动退出对局：座位交由 AI 托管，不卡死牌桌
                            room.seats[seat].is_bot = True
                            room.game["players"][seat]["isBot"] = True
                            self._schedule_turn(room)

            if not room.peers:
                self._schedule_cleanup(room, delay=60.0 if room.status == "lobby" else 300.0)
            else:
                await self._broadcast_room(room)

    def _start_match_locked(self, room: LiarsRoom) -> list[dict[str, Any]]:
        room.cancel_timers()
        humans = [m for m in room.members if m["connected"]] or list(room.members)
        humans = humans[: room.max_players]
        total = max(MIN_SEATS, min(MAX_SEATS, max(room.max_players, len(humans))))
        used_chars: set[str] = set()
        slots: list[SeatSlot] = []

        for idx, m in enumerate(humans):
            cid = self._pick_unused_char(used_chars, m["character_id"])
            used_chars.add(cid)
            m["character_id"] = cid
            slots.append(
                SeatSlot(
                    seat=idx,
                    character_id=cid,
                    is_bot=False,
                    user_id=m["user_id"],
                    username=m["username"],
                    display_name=m["display_name"],
                    connected=m["connected"],
                )
            )

        remaining_chars = [c for c in CHARACTER_IDS if c not in used_chars]
        random.shuffle(remaining_chars)
        for idx in range(len(slots), total):
            cid = remaining_chars.pop(0) if remaining_chars else CHARACTER_IDS[idx % len(CHARACTER_IDS)]
            slots.append(
                SeatSlot(
                    seat=idx,
                    character_id=cid,
                    is_bot=True,
                    user_id=None,
                    username=f"bot_{cid}",
                    display_name=CHARACTER_PROFILES[cid]["name"],
                    connected=True,
                )
            )

        bot_seats = {s.seat for s in slots if s.is_bot}
        room.seats = slots
        room.game = create_game([s.display_name for s in slots], bot_seats=bot_seats)
        room.status = "playing"
        room.match_id = f"mp-{room.room_id}-{secrets.token_hex(4)}"
        room.last_round_seen = 0
        return [
            {
                "t": "ROUND_START",
                "round": room.game["round"],
                "targetRank": room.game["targetRank"],
                "turnSeat": room.game["turnSeat"],
            }
        ]

    def _schedule_turn(self, room: LiarsRoom) -> None:
        room.cancel_timers()
        game = room.game
        if game is None or room.status != "playing":
            return
        if game["phase"] == "game_end":
            return

        if game["phase"] == "round_end":
            # 留出翻牌 + 举枪 + 结算面板演出时间（约 7.5 秒）后自动进入下一轮
            delay = 7.5 if game.get("lastReveal") else 3.2

            async def _auto_next() -> None:
                await asyncio.sleep(delay)
                async with self._lock:
                    if room.game is None or room.game["phase"] != "round_end":
                        return
                    new_state, evs, err = apply_command(room.game, {"t": "NEXT_ROUND"})
                    if err is None:
                        room.game = new_state
                        await self._broadcast_room(room, evs, is_command_result=True, last_cmd="NEXT_ROUND")
                        self._schedule_turn(room)

            room.turn_task = asyncio.create_task(_auto_next())
            return

        seat = int(game["turnSeat"])
        slot = room.seats[seat]
        is_new_round = game["round"] != room.last_round_seen
        room.last_round_seen = game["round"]
        lead = 3.8 if is_new_round else 1.2

        if slot.is_bot or not slot.connected:
            think = 1.1 + random.random() * 0.7 if slot.is_bot else 6.0

            async def _bot_move() -> None:
                await asyncio.sleep(lead + think)
                async with self._lock:
                    if room.game is None or room.game["phase"] != "turn" or room.game["turnSeat"] != seat:
                        return
                    # 若原本是断线人类，但刚刚重连回来了，把回合还给他
                    if not room.seats[seat].is_bot and room.seats[seat].connected:
                        self._schedule_turn(room)
                        return
                    cmd = choose_ai_action(room.game, seat, room.seats[seat].character_id)
                    new_state, evs, err = apply_command(room.game, cmd)
                    if err is None:
                        room.game = new_state
                        await self._broadcast_room(room, evs, is_command_result=True, last_cmd=cmd["t"])
                        self._schedule_turn(room)

            room.turn_task = asyncio.create_task(_bot_move())
            return

        # 在线真人回合：32 秒超时自动托管
        async def _human_timeout() -> None:
            await asyncio.sleep(lead + 32.0)
            async with self._lock:
                if room.game is None or room.game["phase"] != "turn" or room.game["turnSeat"] != seat:
                    return
                me = room.game["players"][seat]
                if room.game["pendingPlay"]:
                    cmd = {"t": "CHALLENGE", "seat": seat}
                elif not me["hand"]:
                    cmd = {"t": "PASS", "seat": seat}
                else:
                    cmd = {"t": "PLAY", "seat": seat, "cardIds": [me["hand"][0]["id"]]}
                new_state, evs, err = apply_command(room.game, cmd)
                if err is None:
                    room.game = new_state
                    await self._broadcast_room(room, evs, is_command_result=True, last_cmd=cmd["t"])
                    self._schedule_turn(room)

        room.turn_task = asyncio.create_task(_human_timeout())

    async def handle_message(self, peer: RoomPeer, msg: dict[str, Any]) -> None:
        t = str(msg.get("t") or "")
        async with self._lock:
            room = self._rooms.get(peer.room_id)
            if room is None:
                return

            if t == "PICK_CHAR" and room.status == "lobby":
                cid = str(msg.get("characterId") or "")
                if cid not in CHARACTER_PROFILES:
                    return
                # 允许自由选角；若别人已选同一角色，仍以自己所选优先（开局时若重复再自动分配不冲突角色）
                m = next((x for x in room.members if x["user_id"] == peer.user_id), None)
                if m is not None:
                    m["character_id"] = cid
                    await self._broadcast_room(room)
                return

            if t == "SET_MAX_PLAYERS" and room.status == "lobby":
                if peer.user_id != room.host_user_id:
                    return
                n = max(MIN_SEATS, min(MAX_SEATS, int(msg.get("maxPlayers") or 4)))
                room.max_players = max(n, len(room.members))
                await self._broadcast_room(room)
                return

            if t == "START_GAME" and room.status == "lobby":
                if peer.user_id != room.host_user_id:
                    await self._send_safe(peer.ws, {"t": "ERROR", "error": "只有房主可以开桌"})
                    return
                evs = self._start_match_locked(room)
                await self._broadcast_room(room, evs, is_command_result=False, last_cmd="START_GAME")
                self._schedule_turn(room)
                return

            if t == "REMATCH" and room.status == "playing":
                if peer.user_id != room.host_user_id:
                    await self._send_safe(peer.ws, {"t": "ERROR", "error": "只有房主可以重开一局"})
                    return
                evs = self._start_match_locked(room)
                await self._broadcast_room(room, evs, is_command_result=False, last_cmd="START_GAME")
                self._schedule_turn(room)
                return

            if t == "BACK_TO_LOBBY" and room.status == "playing":
                if peer.user_id != room.host_user_id:
                    return
                room.cancel_timers()
                room.status = "lobby"
                room.game = None
                room.seats = []
                await self._broadcast_room(room)
                return

            if t == "LEAVE":
                # 离开由外层调用 leave(explicit=True)
                return

            if room.status != "playing" or room.game is None:
                return

            seat = room.seat_of_user(peer.user_id)
            if seat is None:
                await self._send_safe(peer.ws, {"t": "ERROR", "error": "观战席不能操作"})
                return

            if t == "PLAY":
                cmd = {"t": "PLAY", "seat": seat, "cardIds": list(msg.get("cardIds") or [])}
            elif t == "CHALLENGE":
                cmd = {"t": "CHALLENGE", "seat": seat}
            elif t == "PASS":
                cmd = {"t": "PASS", "seat": seat}
            elif t == "NEXT_ROUND":
                cmd = {"t": "NEXT_ROUND"}
            else:
                return

            new_state, evs, err = apply_command(room.game, cmd)
            if err:
                await self._send_safe(peer.ws, {"t": "ERROR", "error": err})
                return
            room.game = new_state
            await self._broadcast_room(room, evs, is_command_result=True, last_cmd=cmd["t"])
            self._schedule_turn(room)


hub = LiarsBarHub()
