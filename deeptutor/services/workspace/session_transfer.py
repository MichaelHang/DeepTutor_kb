"""Lossless SQLite conversation transfer; all numeric references are preserved.

Surrogate integer keys — message ids, notebook entry ids and category ids —
are renumbered when the destination already uses them, so one conversation can
move into a workspace that is not empty. Identity keys (session ids, turn ids)
and natural keys still refuse instead of silently rewriting records that books
or mastery sources may refer to. Source/target updates share one SQLite
transaction. A verified backup is retained by the migration caller.
"""

from __future__ import annotations

from dataclasses import dataclass, field
import json
from pathlib import Path
import sqlite3
from typing import Iterable

from deeptutor.services.workspace.models import WorkspaceError
from deeptutor.services.workspace.references import rebind_local_urls

#: JSON keys whose integer value can point at a chat message.
_MESSAGE_JSON_KEYS = frozenset(
    {
        "assistant_message_id",
        "message_id",
        "parent_message_id",
        "regenerated_from_message_id",
        "tutor_source_message_id",
        "user_message_id",
    }
)

#: Probe batch size; keeps the parameter list below SQLite's variable limit.
_PROBE_CHUNK = 400


@dataclass(frozen=True)
class _TransferPlan:
    """Destination-safe ids for the surrogate keys one transfer moves."""

    message_ids: dict[int, int] = field(default_factory=dict)
    entry_ids: dict[int, int] = field(default_factory=dict)
    category_ids: dict[int, int] = field(default_factory=dict)
    #: Source categories the destination already stores under the same name.
    reused_categories: frozenset[int] = frozenset()

    def apply(self, table: str, values: dict) -> dict:
        """Rewrite one copied row so every reference points at the copy."""
        if table == "messages":
            values["id"] = self.message_ids.get(values["id"], values["id"])
            parent = values.get("parent_message_id")
            if parent is not None:
                values["parent_message_id"] = self.message_ids.get(parent, parent)
            for column in ("metadata_json", "events_json", "attachments_json"):
                values[column] = _remap_json(values.get(column), self.message_ids)
        elif table == "turns":
            assistant = values.get("assistant_message_id")
            if assistant is not None:
                values["assistant_message_id"] = self.message_ids.get(assistant, assistant)
        elif table == "turn_events":
            values["metadata_json"] = _remap_json(values.get("metadata_json"), self.message_ids)
        elif table == "sessions":
            summary = values.get("summary_up_to_msg_id")
            if summary:
                values["summary_up_to_msg_id"] = self.message_ids.get(summary, summary)
            values["preferences_json"] = _remap_json(
                values.get("preferences_json"), self.message_ids
            )
        elif table == "notebook_categories":
            values["id"] = self.category_ids.get(values["id"], values["id"])
        elif table == "notebook_entries":
            values["id"] = self.entry_ids.get(values["id"], values["id"])
        elif table == "notebook_entry_categories":
            values["entry_id"] = self.entry_ids.get(values["entry_id"], values["entry_id"])
            values["category_id"] = self.category_ids.get(
                values["category_id"], values["category_id"]
            )
        elif table == "assessment_attempts":
            entry = values.get("notebook_entry_id")
            if entry is not None:
                values["notebook_entry_id"] = self.entry_ids.get(entry, entry)
        return values


def _remap_json(text, mapping: dict[int, int]):
    """Rewrite message ids inside one JSON payload."""
    if not text or not mapping:
        return text
    try:
        payload = json.loads(text)
    except (TypeError, ValueError):
        return text
    if not _remap_json_values(payload, mapping):
        return text
    return json.dumps(payload, ensure_ascii=False)


def _remap_json_values(payload, mapping: dict[int, int]) -> bool:
    changed = False
    if isinstance(payload, dict):
        for key, value in payload.items():
            if (
                key in _MESSAGE_JSON_KEYS
                and isinstance(value, int)
                and not isinstance(value, bool)
                and value in mapping
            ):
                payload[key] = mapping[value]
                changed = True
            elif _remap_json_values(value, mapping):
                changed = True
    elif isinstance(payload, list):
        for value in payload:
            if _remap_json_values(value, mapping):
                changed = True
    return changed


def _plan(conn, selected: str) -> _TransferPlan:
    """Allocate destination-safe ids for the surrogate keys being moved.

    The destination numbers its own rows, so a moved conversation regularly
    meets ids that are already taken. Every such key is given a fresh number
    here, before a single row is written, which keeps the copy a plain
    row-for-row insert with a known reference rewrite.
    """
    where = {table: predicate for table, predicate in _transfer_tables(selected)}
    categories, reused = _plan_categories(conn, where["notebook_categories"])
    return _TransferPlan(
        message_ids=_renumber(conn, "messages", where["messages"], _destination_message_ids(conn)),
        entry_ids=_renumber(
            conn,
            "notebook_entries",
            where["notebook_entries"],
            _destination_ids(conn, "notebook_entries", "id"),
        ),
        category_ids=categories,
        reused_categories=frozenset(reused),
    )


def _renumber(conn, table: str, where: str, taken: set[int]) -> dict[int, int]:
    """Give every moved surrogate key an id the destination is not using.

    The whole moved batch is renumbered as one contiguous block, in the
    source's own order: conversations are read back ordered by id, so handing
    out the numbers one by one would turn the rows around.
    """
    source_ids = [row[0] for row in conn.execute(f'SELECT id FROM main."{table}" WHERE {where}')]
    if not source_ids or not taken & set(source_ids):
        return {}
    blocked = set(source_ids) | set(taken)
    next_id = max(blocked) + 1
    mapping: dict[int, int] = {}
    for old in sorted(source_ids):
        mapping[old] = next_id
        blocked.add(next_id)
        next_id += 1
    return mapping


def _plan_categories(conn, where: str) -> tuple[dict[int, int], set[int]]:
    """Reuse a same-named destination category, else renumber the id."""
    source = {
        row[0]: row[1]
        for row in conn.execute(f'SELECT id, name FROM main."notebook_categories" WHERE {where}')
    }
    if not source:
        return {}, set()
    by_name = {
        row[1]: row[0] for row in conn.execute("SELECT id, name FROM target.notebook_categories")
    }
    taken = set(by_name.values())
    mapping: dict[int, int] = {}
    reused: set[int] = set()
    pending: list[int] = []
    for old in sorted(source):
        existing = by_name.get(source[old])
        if existing is not None:
            # The destination already stores this label; point at that row
            # instead of copying a second one under the same name.
            mapping[old] = existing
            reused.add(old)
        else:
            pending.append(old)
    if pending and taken & set(pending):
        blocked = set(source) | taken | set(mapping.values())
        next_id = max(blocked) + 1
        for old in pending:
            mapping[old] = next_id
            blocked.add(next_id)
            next_id += 1
    return mapping, reused


def _destination_ids(conn, table: str, column: str) -> set[int]:
    return {row[0] for row in conn.execute(f'SELECT "{column}" FROM target."{table}"')}


def _destination_message_ids(conn) -> set[int]:
    """Message ids the destination already uses, directly or through a turn."""
    ids = _destination_ids(conn, "messages", "id")
    ids.update(
        row[0]
        for row in conn.execute(
            "SELECT assistant_message_id FROM target.turns WHERE assistant_message_id IS NOT NULL"
        )
    )
    return ids


def transfer_sessions(
    source: Path, destination: Path, session_ids: Iterable[str], workspace_id: str
) -> int:
    ids = sorted(set(session_ids))
    if not ids or source.resolve() == destination.resolve():
        return 0
    from deeptutor.services.session.sqlite_store import SQLiteSessionStore

    SQLiteSessionStore(source)
    SQLiteSessionStore(destination)
    conn = sqlite3.connect(source, timeout=30)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("ATTACH DATABASE ? AS target", (str(destination),))
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("CREATE TEMP TABLE selected_sessions (id TEXT PRIMARY KEY)")
        conn.executemany("INSERT INTO selected_sessions VALUES (?)", [(sid,) for sid in ids])
        selected = "SELECT id FROM selected_sessions"
        live = conn.execute(
            f"SELECT id FROM turns WHERE session_id IN ({selected}) AND status IN ('queued','running','waiting_input') LIMIT 1"  # nosec B608 - fixed tables and local schema; values bound
        ).fetchone()
        if live:
            raise WorkspaceError("Wait for active conversations before migrating data.")
        tables = _transfer_tables(selected)
        plan = _plan(conn, selected)
        conflicts = _conflicts(conn, selected, plan)
        if conflicts:
            raise WorkspaceError(
                "The destination workspace already holds records for this conversation: "
                f"{'; '.join(conflicts)}. Move the complete workspace from "
                "Settings → Data migration instead."
            )
        current_table = "conversation"
        for table, where in tables:
            current_table = table
            rows = conn.execute(f'SELECT * FROM main."{table}" WHERE {where}').fetchall()  # nosec B608 - fixed tables and local schema; values bound
            if not rows:
                continue
            columns = rows[0].keys()
            # ``turn_events.id`` is an AUTOINCREMENT surrogate that nothing
            # references. Copying it verbatim collides with unrelated events
            # already in the destination; let the destination allocate a new
            # id while preserving the event's (turn_id, seq) identity.
            insert_columns = [
                name for name in columns if not (table == "turn_events" and name == "id")
            ]
            # Preserve extension/legacy fields instead of silently discarding
            # them when the target was created by a newer schema version.
            target_columns = {
                row[1] for row in conn.execute(f'PRAGMA target.table_info("{table}")')
            }
            for info in conn.execute(f'PRAGMA main.table_info("{table}")').fetchall():
                if info[1] not in target_columns:
                    name = info[1].replace('"', '""')
                    kind = (
                        info[2]
                        if info[2] in {"TEXT", "INTEGER", "REAL", "BLOB", "NUMERIC"}
                        else "TEXT"
                    )
                    conn.execute(f'ALTER TABLE target."{table}" ADD COLUMN "{name}" {kind}')
            column_sql = ",".join(f'"{name}"' for name in insert_columns)
            placeholders = ",".join("?" for _ in insert_columns)
            for row in rows:
                values = dict(row)
                values = plan.apply(table, values)
                if table == "notebook_categories" and row["id"] in plan.reused_categories:
                    # The destination already stores this label under another
                    # id; the entries now point at that row.
                    continue
                values = {
                    key: rebind_local_urls(value, workspace_id) if isinstance(value, str) else value
                    for key, value in values.items()
                }
                if table == "sessions":
                    prefs = json.loads(values.get("preferences_json") or "{}")
                    values["preferences_json"] = json.dumps(
                        {**prefs, "workspace_id": workspace_id}, ensure_ascii=False
                    )
                if table == "notebook_categories":
                    existing = conn.execute(
                        "SELECT * FROM target.notebook_categories WHERE id = ?", (values["id"],)
                    ).fetchone()
                    if existing and dict(existing) == dict(values):
                        continue
                conn.execute(
                    f'INSERT INTO target."{table}" ({column_sql}) VALUES ({placeholders})',  # nosec B608 - fixed tables and local schema; values bound
                    tuple(values[name] for name in insert_columns),
                )
                if table == "turn_events":
                    predicate = '"turn_id"=? AND "seq"=?'
                    keys = ("turn_id", "seq")
                else:
                    info = conn.execute(f'PRAGMA main.table_info("{table}")').fetchall()
                    keys = tuple(column[1] for column in info if column[5])
                    predicate = " AND ".join(f'"{name}"=?' for name in keys)
                saved = conn.execute(
                    f'SELECT {column_sql} FROM target."{table}" WHERE {predicate}',  # nosec B608 - fixed tables and local schema; values bound
                    tuple(values[key] for key in keys),
                ).fetchone()
                expected = {name: values[name] for name in insert_columns}
                if saved is None or dict(saved) != expected:
                    raise WorkspaceError("The conversation copy could not be verified.")
        copied = conn.execute(
            f"SELECT count(*) FROM target.sessions WHERE id IN ({selected})"  # nosec B608 - fixed tables and local schema; values bound
        ).fetchone()[0]
        if copied != len(ids):
            raise WorkspaceError("The conversation copy could not be verified.")
        # Notebook and assessment evidence normally survives a conversation
        # deletion by detaching from it. A workspace transfer is different:
        # verified copies now belong to the destination, so remove the source
        # copies explicitly before deleting their conversations.
        conn.execute(
            f"DELETE FROM main.notebook_entries WHERE session_id IN ({selected})"  # nosec B608 - fixed tables and local schema; values bound
        )
        conn.execute(
            f"DELETE FROM main.assessment_attempts WHERE session_id IN ({selected})"  # nosec B608 - fixed tables and local schema; values bound
        )
        conn.execute(f"DELETE FROM main.sessions WHERE id IN ({selected})")  # nosec B608 - fixed tables and local schema; values bound
        conn.commit()
        return copied
    except sqlite3.IntegrityError as exc:
        conn.rollback()
        raise WorkspaceError(
            f"The destination already contains {current_table} rows with conflicting IDs. Choose an empty workspace."
        ) from exc
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def _transfer_tables(selected: str):
    return [
        ("sessions", f"id IN ({selected})"),
        ("messages", f"session_id IN ({selected})"),
        ("turns", f"session_id IN ({selected})"),
        (
            "turn_events",
            f"turn_id IN (SELECT id FROM main.turns WHERE session_id IN ({selected}))",  # nosec B608 - fixed tables and local schema; values bound
        ),
        (
            "notebook_categories",
            f"id IN (SELECT category_id FROM main.notebook_entry_categories WHERE entry_id IN (SELECT id FROM main.notebook_entries WHERE session_id IN ({selected})))",  # nosec B608 - fixed tables and local schema; values bound
        ),
        ("notebook_entries", f"session_id IN ({selected})"),
        (
            "notebook_entry_categories",
            f"entry_id IN (SELECT id FROM main.notebook_entries WHERE session_id IN ({selected}))",  # nosec B608 - fixed tables and local schema; values bound
        ),
        ("assessment_attempts", f"session_id IN ({selected})"),
    ]


def _conflicts(conn, selected: str, plan: _TransferPlan | None = None) -> list[str]:
    conflicts = []
    for table, where in _transfer_tables(selected):
        target_info = conn.execute(f'PRAGMA target.table_info("{table}")').fetchall()
        if not target_info:
            continue
        keys = (
            [("turn_id", "seq")]
            if table == "turn_events"
            else [tuple(row[1] for row in sorted(target_info, key=lambda r: r[5]) if row[5])]
        )
        for index in conn.execute(f'PRAGMA target.index_list("{table}")').fetchall():
            if index[2]:
                name = index[1].replace('"', '""')
                key = tuple(row[2] for row in conn.execute(f'PRAGMA target.index_info("{name}")'))
                if key and all(key) and key not in keys:
                    keys.append(key)
        rows = conn.execute(f'SELECT * FROM main."{table}" WHERE {where}').fetchall()  # nosec B608 - fixed tables and local schema; values bound
        if plan is not None:
            rows = [plan.apply(table, dict(row)) for row in rows]
        for key in keys:
            if not key or (table == "turn_events" and key == ("id",)):
                continue
            candidates: dict[tuple, dict] = {}
            for row in rows:
                values = tuple(row[name] for name in key)
                candidates.setdefault(values, dict(row))
            if not candidates:
                continue
            existing = _destination_keys(conn, table, key, list(candidates))
            reported = 0
            for values, row in candidates.items():
                if values not in existing:
                    continue
                if table == "notebook_categories":
                    if plan is not None:
                        # The destination already stores this label; the copy
                        # points at that row instead of adding a second one.
                        stored = conn.execute(
                            "SELECT 1 FROM target.notebook_categories WHERE name=?",
                            (row["name"],),
                        ).fetchone()
                        if stored:
                            continue
                    else:
                        other = conn.execute(
                            "SELECT * FROM target.notebook_categories WHERE id=?", (values[0],)
                        ).fetchone()
                        if other is not None and dict(row) == dict(other):
                            continue
                identity = ", ".join(f"{name}={value!r}" for name, value in zip(key, values))
                conflicts.append(f"Destination conflict in {table}: {identity}.")
                reported += 1
                if reported >= 5:
                    break
    return list(dict.fromkeys(conflicts))


def _destination_keys(conn, table: str, key: tuple[str, ...], tuples: list[tuple]) -> set[tuple]:
    """Which of the given key tuples the destination already stores."""
    quoted = [name.replace('"', '""') for name in key]
    placeholders = ",".join("?" for _ in quoted)
    join = " AND ".join(f'b."{name}"=p.k{index}' for index, name in enumerate(quoted))
    select = ",".join(f"p.k{index}" for index in range(len(quoted)))
    found: set[tuple] = set()
    for start in range(0, len(tuples), _PROBE_CHUNK):
        chunk = tuples[start : start + _PROBE_CHUNK]
        conn.execute("DROP TABLE IF EXISTS temp.dt_conflict_probe")
        conn.execute(
            "CREATE TEMP TABLE dt_conflict_probe ("
            + ",".join(f"k{index}" for index in range(len(quoted)))
            + ")"
        )
        conn.executemany(f"INSERT INTO temp.dt_conflict_probe VALUES ({placeholders})", chunk)
        rows = conn.execute(
            f'SELECT {select} FROM temp.dt_conflict_probe p JOIN target."{table}" b ON {join}'
        ).fetchall()
        found.update(tuple(row) for row in rows)
    return found


def session_conflicts(source: Path, destination: Path, session_ids: Iterable[str]) -> list[str]:
    """Inspect exactly the transfer's table predicates and unique identities."""
    from contextlib import closing

    with closing(sqlite3.connect(source)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute("ATTACH DATABASE ? AS target", (str(destination),))
        conn.execute("CREATE TEMP TABLE selected_sessions (id TEXT PRIMARY KEY)")
        conn.executemany(
            "INSERT INTO selected_sessions VALUES (?)", [(sid,) for sid in set(session_ids)]
        )
        selected = "SELECT id FROM selected_sessions"
        return _conflicts(conn, selected, _plan(conn, selected))
