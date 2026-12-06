"""A conversation moves into a workspace that already uses the same row ids.

Message ids, notebook entry ids and category ids are per-workspace surrogate
counters: the destination numbers its own rows, so a moved conversation
regularly meets ids that are already taken. The transfer renumbers those
surrogates and rewrites every reference instead of refusing the move. Identity
keys — session ids, turn ids — still refuse.
"""

from __future__ import annotations

from contextlib import closing
import json
import sqlite3

import pytest

from deeptutor.services.path_service import get_path_service
from deeptutor.services.session import get_sqlite_session_store
from deeptutor.services.workspace.context import workspace_context
from deeptutor.services.workspace.data_migration import preview
from deeptutor.services.workspace.models import WorkspaceError
from tests.services.workspace.test_data_scope import account as account


def _rows(workspace_id: str, query: str, params: tuple = ()) -> list[dict]:
    """Read one workspace's chat store directly."""
    with closing(sqlite3.connect(_chat_db(workspace_id))) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(row) for row in conn.execute(query, params)]


def _chat_db(workspace_id: str):
    with workspace_context(workspace_id):
        return get_path_service().get_chat_history_db()


def _write(workspace_id: str, query: str, params: tuple = ()) -> None:
    """Run one statement against a workspace's chat store."""
    with closing(sqlite3.connect(_chat_db(workspace_id))) as conn, conn:
        conn.execute(query, params)


async def _exchange(store, title: str):
    """One completed exchange: a user message and the assistant reply."""
    session = await store.create_session(title)
    turn = await store.create_turn(session["id"])
    await store.update_turn_status(turn["id"], "completed")
    user = await store.add_message(session["id"], "user", "question", parent_message_id=None)
    assistant = await store.add_message(
        session["id"], "assistant", "answer", parent_message_id=user
    )
    await store.link_turn_message(turn["id"], assistant)
    return session, turn, user, assistant


@pytest.mark.asyncio
async def test_move_renumbers_message_ids_the_destination_already_uses(account):
    from deeptutor.services.workspace.session_move import move_chat

    target = account.create_workspace("Target")["workspace_id"]
    store = get_sqlite_session_store()
    session, turn, user, assistant = await _exchange(store, "Moving")

    with workspace_context(target):
        other = get_sqlite_session_store()
        existing = await other.create_session("Existing")
        await other.add_message(existing["id"], "user", "already here", parent_message_id=None)
    taken = {row["id"] for row in _rows(target, "SELECT id FROM messages")}

    plan = preview("", target, ["chat"], session_ids={session["id"]})
    assert plan["blockers"] == []

    with workspace_context():
        move_chat(session["id"], target)

    moved = _rows(
        target,
        "SELECT id, role, parent_message_id FROM messages WHERE session_id=? ORDER BY id",
        (session["id"],),
    )
    assert [row["role"] for row in moved] == ["user", "assistant"]
    # The destination numbered its own messages first, so the moved ones get
    # fresh ids instead of colliding with them.
    assert taken and not taken & {row["id"] for row in moved}
    # The branch chain still points at the copied rows.
    assert moved[0]["parent_message_id"] is None
    assert moved[1]["parent_message_id"] == moved[0]["id"]
    # The turn still points at the copied assistant message.
    turns = _rows(
        target,
        "SELECT assistant_message_id FROM turns WHERE session_id=?",
        (session["id"],),
    )
    assert [row["assistant_message_id"] for row in turns] == [moved[1]["id"]]
    # The destination's own conversation is untouched, and the source is empty.
    assert len(_rows(target, "SELECT id FROM messages")) == len(taken) + 2
    assert _rows("", "SELECT id FROM sessions WHERE id=?", (session["id"],)) == []
    assert _rows("", "SELECT id FROM messages WHERE session_id=?", (session["id"],)) == []
    with workspace_context(target):
        assert await get_sqlite_session_store().get_session(session["id"]) is not None


@pytest.mark.asyncio
async def test_move_rewrites_the_tutor_source_message_reference(account):
    from deeptutor.services.workspace.session_move import move_chat

    target = account.create_workspace("Target")["workspace_id"]
    store = get_sqlite_session_store()
    session, _turn, user, assistant = await _exchange(store, "Parent")
    tutor = await store.create_session("Tutor")
    await store.update_session_preferences(
        tutor["id"], {"parent_session_id": session["id"], "tutor_source_message_id": assistant}
    )

    with workspace_context(target):
        other = get_sqlite_session_store()
        existing = await other.create_session("Existing")
        await other.add_message(existing["id"], "user", "already here", parent_message_id=None)

    with workspace_context():
        move_chat(session["id"], target)

    moved = _rows(
        target,
        "SELECT id, role FROM messages WHERE session_id=? ORDER BY id",
        (session["id"],),
    )
    assistant_copy = next(row["id"] for row in moved if row["role"] == "assistant")
    prefs = json.loads(
        _rows(target, "SELECT preferences_json FROM sessions WHERE id=?", (tutor["id"],))[0][
            "preferences_json"
        ]
    )
    assert prefs["tutor_source_message_id"] == assistant_copy
    assert prefs["tutor_source_message_id"] != assistant
    assert prefs["workspace_id"] == target


@pytest.mark.asyncio
async def test_move_reuses_a_same_named_notebook_category(account):
    from deeptutor.services.workspace.session_move import move_chat

    target = account.create_workspace("Target")["workspace_id"]
    store = get_sqlite_session_store()
    session, _turn, _user, _assistant = await _exchange(store, "Questions")

    # The source files an entry under a category of its own; the destination
    # already stores a category with the same name under a different id.
    _write(
        "",
        "INSERT INTO notebook_categories (id, name, created_at) VALUES (1, 'Math', 1.0)",
    )
    _write(
        "",
        "INSERT INTO notebook_entries (id, session_id, origin_type, origin_ref, turn_id,"
        " question_id, question, created_at, updated_at) VALUES (1, ?, 'conversation',"
        " 'origin-1', 'turn-1', 'q-1', 'Why?', 1.0, 1.0)",
        (session["id"],),
    )
    _write("", "INSERT INTO notebook_entry_categories (entry_id, category_id) VALUES (1, 1)")
    with workspace_context(target):
        other = get_sqlite_session_store()
        existing = await other.create_session("Existing")
        await other.add_message(existing["id"], "user", "already here", parent_message_id=None)
    _write(target, "INSERT INTO notebook_categories (id, name, created_at) VALUES (7, 'Math', 2.0)")

    plan = preview("", target, ["chat"], session_ids={session["id"]})
    assert plan["blockers"] == []

    with workspace_context():
        move_chat(session["id"], target)

    categories = _rows(target, "SELECT id, name FROM notebook_categories")
    assert [row["name"] for row in categories] == ["Math"]
    entries = _rows(target, "SELECT id, session_id FROM notebook_entries")
    assert len(entries) == 1
    links = _rows(target, "SELECT entry_id, category_id FROM notebook_entry_categories")
    assert links == [{"entry_id": entries[0]["id"], "category_id": 7}]


@pytest.mark.asyncio
async def test_move_still_refuses_when_a_turn_identity_collides(account):
    """Surrogate ids may be renumbered; a turn id may not."""
    from deeptutor.services.workspace.session_move import move_chat

    target = account.create_workspace("Target")["workspace_id"]
    store = get_sqlite_session_store()
    session, turn, _user, _assistant = await _exchange(store, "Moving")
    with workspace_context(target):
        other = get_sqlite_session_store()
        existing = await other.create_session("Existing")
        await other.add_message(existing["id"], "user", "already here", parent_message_id=None)
        # The destination already stores a turn under the source's turn id.
        other_turn = await other.create_turn(existing["id"])
        await other.update_turn_status(other_turn["id"], "completed")
        _write(target, "UPDATE turns SET id=? WHERE id=?", (turn["id"], other_turn["id"]))

    plan = preview("", target, ["chat"], session_ids={session["id"]})
    assert any("turns" in item for item in plan["blockers"])
    with workspace_context():
        with pytest.raises(WorkspaceError, match="turns"):
            move_chat(session["id"], target)
    assert await store.get_session(session["id"]) is not None
