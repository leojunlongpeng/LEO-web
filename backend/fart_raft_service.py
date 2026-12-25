from __future__ import annotations

import random
import secrets
import threading
import time
from typing import Any, Dict, List, Optional

ROOM_IDLE_TTL = 900.0   # 15 minutes
PLAYER_TIMEOUT = 14.0   # 14 seconds heartbeat timeout
MAX_EVENTS = 120

VALID_AVATARS = ("hippo", "capybara", "duck", "panda", "shiba", "pig")
VALID_ACCESSORIES = ("none", "sunglasses", "crown", "pirate", "goggles", "bow")
VALID_FART_COLORS = ("toxic", "pink", "rainbow", "storm", "gold", "ice")
VALID_MODES = ("coop", "versus")

_LOCK = threading.RLock()
_ROOMS: Dict[str, Dict[str, Any]] = {}


def _clean_text(val: Any, fallback: str, max_len: int = 20) -> str:
    s = str(val or "").strip()
    if not s:
        return fallback
    return s[:max_len]


def _clean_choice(val: Any, allowed: tuple, fallback: str) -> str:
    s = str(val or "").strip().lower()
    return s if s in allowed else fallback


def _max_players(mode: str) -> int:
    return 8 if mode == "versus" else 4


def _append_event(room: Dict[str, Any], ev: Dict[str, Any]) -> Dict[str, Any]:
    room["event_seq"] += 1
    entry = dict(ev)
    entry["id"] = room["event_seq"]
    entry["ts"] = round(time.time(), 3)
    room["events"].append(entry)
    if len(room["events"]) > MAX_EVENTS:
        room["events"] = room["events"][-MAX_EVENTS:]
    return entry


def _assign_team_and_seat(room: Dict[str, Any], requested_team: Optional[int] = None) -> tuple:
    mode = room["mode"]
    players = list(room["players"].values())
    if mode != "versus":
        used = {p["seat"] for p in players if p["team"] == 0}
        seat = next((i for i in range(4) if i not in used), 0)
        return 0, seat

    t0 = [p for p in players if p["team"] == 0]
    t1 = [p for p in players if p["team"] == 1]
    if requested_team in (0, 1):
        target = t0 if requested_team == 0 else t1
        if len(target) < 4:
            used = {p["seat"] for p in target}
            seat = next((i for i in range(4) if i not in used), 0)
            return requested_team, seat
    if len(t0) <= len(t1) and len(t0) < 4:
        used = {p["seat"] for p in t0}
        seat = next((i for i in range(4) if i not in used), 0)
        return 0, seat
    used = {p["seat"] for p in t1}
    seat = next((i for i in range(4) if i not in used), 0)
    return 1, seat


def _serialize_room(room: Dict[str, Any]) -> Dict[str, Any]:
    ordered = sorted(
        room["players"].values(),
        key=lambda p: (p["team"], p["seat"], p["joined_at"]),
    )
    players_out = [
        {
            "id": p["id"],
            "name": p["name"],
            "avatar": p["avatar"],
            "accessory": p["accessory"],
            "fart_color": p["fart_color"],
            "team": p["team"],
            "seat": p["seat"],
            "ready": bool(p["ready"]),
            "is_host": p["id"] == room["host_id"],
        }
        for p in ordered
    ]
    return {
        "code": room["code"],
        "mode": room["mode"],
        "is_public": bool(room["is_public"]),
        "status": room["status"],
        "host_id": room["host_id"],
        "max_players": _max_players(room["mode"]),
        "match_seq": room["match_seq"],
        "event_seq": room["event_seq"],
        "players": players_out,
        "created_at": room["created_at"],
    }


def _prune_stale() -> None:
    now = time.time()
    dead_codes: List[str] = []
    for code, room in _ROOMS.items():
        stale_pids = [
            pid for pid, p in room["players"].items()
            if (now - p["last_seen"]) > PLAYER_TIMEOUT
        ]
        for pid in stale_pids:
            room["players"].pop(pid, None)
            room["guest_inputs"].pop(pid, None)
        if stale_pids and room["host_id"] not in room["players"] and room["players"]:
            next_host = min(room["players"].values(), key=lambda p: p["joined_at"])
            room["host_id"] = next_host["id"]
            next_host["ready"] = True
        if not room["players"] or (now - room["updated_at"]) > ROOM_IDLE_TTL:
            dead_codes.append(code)
    for code in dead_codes:
        _ROOMS.pop(code, None)


def _gen_code() -> str:
    for _ in range(500):
        code = str(random.randint(1000, 9999))
        if code not in _ROOMS:
            return code
    return str(int(time.time() * 1000) % 9000 + 1000)


def list_public_rooms() -> List[Dict[str, Any]]:
    with _LOCK:
        _prune_stale()
        out: List[Dict[str, Any]] = []
        for room in _ROOMS.values():
            if not room["is_public"]:
                continue
            host = room["players"].get(room["host_id"])
            out.append({
                "code": room["code"],
                "host_name": host["name"] if host else "房主",
                "mode": room["mode"],
                "player_count": len(room["players"]),
                "max_players": _max_players(room["mode"]),
                "status": room["status"],
                "created_at": room["created_at"],
            })
        out.sort(key=lambda r: r["created_at"], reverse=True)
        return out


def create_room(
    name: Any = "",
    avatar: Any = "hippo",
    accessory: Any = "none",
    fart_color: Any = "toxic",
    mode: Any = "coop",
    is_public: bool = True,
) -> Dict[str, Any]:
    with _LOCK:
        _prune_stale()
        now = time.time()
        clean_mode = _clean_choice(mode, VALID_MODES, "coop")
        code = _gen_code()
        player_id = "p_" + secrets.token_hex(6)
        player = {
            "id": player_id,
            "name": _clean_text(name, "呆萌隊長", 16),
            "avatar": _clean_choice(avatar, VALID_AVATARS, "hippo"),
            "accessory": _clean_choice(accessory, VALID_ACCESSORIES, "none"),
            "fart_color": _clean_choice(fart_color, VALID_FART_COLORS, "toxic"),
            "team": 0,
            "seat": 0,
            "ready": True,
            "joined_at": now,
            "last_seen": now,
            "last_chat_seq": 0,
            "last_slap_seq": 0,
        }
        room = {
            "code": code,
            "mode": clean_mode,
            "is_public": bool(is_public),
            "status": "lobby",
            "host_id": player_id,
            "match_seq": 1,
            "event_seq": 0,
            "players": {player_id: player},
            "guest_inputs": {},
            "events": [],
            "world": None,
            "created_at": now,
            "updated_at": now,
        }
        _ROOMS[code] = room
        return {
            "ok": True,
            "player_id": player_id,
            "room": _serialize_room(room),
        }


def join_room(
    code: str,
    name: Any = "",
    avatar: Any = "capybara",
    accessory: Any = "none",
    fart_color: Any = "pink",
    team: Optional[int] = None,
) -> Dict[str, Any]:
    clean_code = str(code or "").strip()
    with _LOCK:
        _prune_stale()
        room = _ROOMS.get(clean_code)
        if not room:
            return {"ok": False, "error": "搵唔到呢個房間號，請確認 4 位數字是否正確"}
        max_p = _max_players(room["mode"])
        if len(room["players"]) >= max_p:
            return {"ok": False, "error": f"房間已滿（上限 {max_p} 人）"}
        req_team = int(team) if team in (0, 1, "0", "1") else None
        assigned_team, assigned_seat = _assign_team_and_seat(room, req_team)
        now = time.time()
        player_id = "p_" + secrets.token_hex(6)
        player = {
            "id": player_id,
            "name": _clean_text(name, f"隊友{len(room['players']) + 1}", 16),
            "avatar": _clean_choice(avatar, VALID_AVATARS, "capybara"),
            "accessory": _clean_choice(accessory, VALID_ACCESSORIES, "none"),
            "fart_color": _clean_choice(fart_color, VALID_FART_COLORS, "pink"),
            "team": assigned_team,
            "seat": assigned_seat,
            "ready": True,
            "joined_at": now,
            "last_seen": now,
            "last_chat_seq": 0,
            "last_slap_seq": 0,
        }
        room["players"][player_id] = player
        room["updated_at"] = now
        _append_event(room, {"type": "join", "player_id": player_id, "name": player["name"]})
        return {
            "ok": True,
            "player_id": player_id,
            "room": _serialize_room(room),
        }


def update_room_or_player(code: str, player_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    clean_code = str(code or "").strip()
    with _LOCK:
        _prune_stale()
        room = _ROOMS.get(clean_code)
        if not room:
            return {"ok": False, "error": "房間已結束或唔存在"}
        player = room["players"].get(player_id)
        if not player:
            return {"ok": False, "error": "你已唔在呢個房間"}

        now = time.time()
        player["last_seen"] = now
        room["updated_at"] = now

        if "name" in payload:
            player["name"] = _clean_text(payload["name"], player["name"], 16)
        if "avatar" in payload:
            player["avatar"] = _clean_choice(payload["avatar"], VALID_AVATARS, player["avatar"])
        if "accessory" in payload:
            player["accessory"] = _clean_choice(payload["accessory"], VALID_ACCESSORIES, player["accessory"])
        if "fart_color" in payload:
            player["fart_color"] = _clean_choice(payload["fart_color"], VALID_FART_COLORS, player["fart_color"])
        if "ready" in payload:
            player["ready"] = bool(payload["ready"])
        if "team" in payload and room["mode"] == "versus":
            req_t = 1 if int(payload["team"]) == 1 else 0
            if req_t != player["team"]:
                others = [p for p in room["players"].values() if p["team"] == req_t]
                if len(others) < 4:
                    used = {p["seat"] for p in others}
                    player["team"] = req_t
                    player["seat"] = next((i for i in range(4) if i not in used), 0)

        # Host-only room actions
        if player_id == room["host_id"]:
            if "mode" in payload:
                new_mode = _clean_choice(payload["mode"], VALID_MODES, room["mode"])
                if new_mode != room["mode"]:
                    room["mode"] = new_mode
                    # Re-seat cleanly when switching modes
                    ordered = sorted(room["players"].values(), key=lambda p: p["joined_at"])
                    if new_mode == "coop":
                        for idx, p in enumerate(ordered):
                            p["team"] = 0
                            p["seat"] = idx % 4
                    else:
                        for idx, p in enumerate(ordered):
                            p["team"] = idx % 2
                            p["seat"] = (idx // 2) % 4
            if "is_public" in payload:
                room["is_public"] = bool(payload["is_public"])

            action = str(payload.get("action") or "").strip().lower()
            if action in ("start", "restart"):
                room["status"] = "playing"
                room["match_seq"] += 1
                room["world"] = None
                room["events"] = []
                room["guest_inputs"] = {}
                _append_event(room, {"type": "match_start", "match_seq": room["match_seq"]})
            elif action == "back_to_lobby":
                room["status"] = "lobby"
                room["world"] = None
                room["guest_inputs"] = {}
                _append_event(room, {"type": "back_to_lobby"})

        return {"ok": True, "room": _serialize_room(room)}


def sync_room(code: str, player_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    clean_code = str(code or "").strip()
    since_event = int(payload.get("since_event") or 0)
    with _LOCK:
        _prune_stale()
        room = _ROOMS.get(clean_code)
        if not room:
            return {"ok": False, "error": "房間已關閉", "room_gone": True}
        player = room["players"].get(player_id)
        if not player:
            return {"ok": False, "error": "已離開房間", "room_gone": True}

        now = time.time()
        player["last_seen"] = now
        room["updated_at"] = now

        is_host = player_id == room["host_id"]
        if is_host:
            world = payload.get("world")
            if isinstance(world, dict):
                room["world"] = world
                if world.get("status") in ("playing", "finished"):
                    room["status"] = world["status"]
            host_events = payload.get("events")
            if isinstance(host_events, list):
                for ev in host_events[:20]:
                    if isinstance(ev, dict):
                        _append_event(room, ev)
            pending_inputs = dict(room["guest_inputs"])
            events_out = [e for e in room["events"] if e["id"] > since_event]
            return {
                "ok": True,
                "is_host": True,
                "room": _serialize_room(room),
                "guest_inputs": pending_inputs,
                "events": events_out,
                "event_seq": room["event_seq"],
            }

        # Guest heartbeat & input submission
        inp = payload.get("input")
        if isinstance(inp, dict):
            prev = room["guest_inputs"].get(player_id) or {}
            merged = {
                "player_id": player_id,
                "aim": float(inp.get("aim", prev.get("aim", 3.14159))),
                "charging": bool(inp.get("charging", False)),
                "charge": max(0.0, min(1.0, float(inp.get("charge", 0.0)))),
                "blast_seq": int(inp.get("blast_seq", prev.get("blast_seq", 0))),
                "blast_power": max(0.0, min(1.0, float(inp.get("blast_power", prev.get("blast_power", 0.0))))),
                "blast_aim": float(inp.get("blast_aim", prev.get("blast_aim", 3.14159))),
                "slap_seq": int(inp.get("slap_seq", prev.get("slap_seq", 0))),
                "chat_seq": int(inp.get("chat_seq", prev.get("chat_seq", 0))),
                "chat_text": _clean_text(inp.get("chat_text", ""), "", 24),
                "ts": round(now, 3),
            }
            room["guest_inputs"][player_id] = merged

            if merged["chat_seq"] > player.get("last_chat_seq", 0) and merged["chat_text"]:
                player["last_chat_seq"] = merged["chat_seq"]
                _append_event(room, {
                    "type": "chat",
                    "player_id": player_id,
                    "text": merged["chat_text"],
                })
            if merged["slap_seq"] > player.get("last_slap_seq", 0):
                player["last_slap_seq"] = merged["slap_seq"]
                _append_event(room, {
                    "type": "slap_req",
                    "player_id": player_id,
                })

        events_out = [e for e in room["events"] if e["id"] > since_event]
        return {
            "ok": True,
            "is_host": False,
            "room": _serialize_room(room),
            "world": room["world"],
            "events": events_out,
            "event_seq": room["event_seq"],
        }


def leave_room(code: str, player_id: str) -> Dict[str, Any]:
    clean_code = str(code or "").strip()
    with _LOCK:
        room = _ROOMS.get(clean_code)
        if not room:
            return {"ok": True}
        removed = room["players"].pop(player_id, None)
        room["guest_inputs"].pop(player_id, None)
        if removed:
            _append_event(room, {"type": "leave", "player_id": player_id, "name": removed["name"]})
        if not room["players"]:
            _ROOMS.pop(clean_code, None)
        elif room["host_id"] == player_id:
            next_host = min(room["players"].values(), key=lambda p: p["joined_at"])
            room["host_id"] = next_host["id"]
            next_host["ready"] = True
            _append_event(room, {"type": "host_changed", "host_id": next_host["id"], "name": next_host["name"]})
        return {"ok": True}
