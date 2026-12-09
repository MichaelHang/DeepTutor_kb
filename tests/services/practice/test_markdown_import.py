"""Markdown papers and ZIP archives of them import into the question bank."""

from __future__ import annotations

import asyncio
import io
import zipfile

import pytest

from deeptutor.services.practice.markdown_import import (
    parse_options,
    parse_paper,
    preview_document,
    read_zip,
    resolve_image,
)
from deeptutor.services.storage.attachment_store import LocalDiskAttachmentStore

TAGGED = """[来源]
2024全国卷Ⅰ

[题型]
选择题

[难度]
3

[题目]
已知二次函数 f(x)=x²-4x+3，求最小值

[选项]
A. -1
B. 0
C. -1
D. 4

[答案]
C

[解析]
f(x)=(x-2)²-1，所以最小值为 -1

[标签]
重点; 常考

[来源]
2024全国卷Ⅰ

[题型]
填空题

[题目]
中国的首都是？

[答案]
北京
"""

PLAIN = """1. 下列关于热力环流的说法正确的是
A. 冷的地方一定在北半球
B. 近地面气流由热流向冷
C. 高空气流由冷流向热
D. 与海拔无关

答案：B
解析：热力环流是大气运动最简单的形式。
"""


MIXED = """[来源]
2024全国卷Ⅰ

[题目]
已知二次函数 f(x)=x²-4x+3，求最小值

[选项]
A. -1
B. 0
C. 1
D. 4

[答案]
C

[标签]
重点; 常考

---

[来源]
2024全国卷Ⅱ

[题目]
中国的首都是？

A. 上海
B. 北京
C. 广州
D. 深圳

答案：B

解析：中国首都是北京。
"""


def test_a_tagged_paper_becomes_questions():
    rows = parse_paper(TAGGED)
    assert len(rows) == 2
    _, first = rows[0]
    assert first["question"].startswith("已知二次函数")
    assert first["correct_answer"] == "C"
    assert first["options"] == {"A": "-1", "B": "0", "C": "-1", "D": "4"}
    assert first["question_type"] == "选择题"
    assert first["source"] == "2024全国卷Ⅰ"
    assert first["tags"] == "重点; 常考"
    _, second = rows[1]
    assert second["question"] == "中国的首都是？"
    assert second["correct_answer"] == "北京"


def test_a_plain_paper_is_read_without_tags():
    rows = parse_paper(PLAIN)
    assert len(rows) == 1
    _, row = rows[0]
    assert row["question"].startswith("1. 下列关于热力环流")
    assert row["options"]["B"] == "近地面气流由热流向冷"
    assert row["correct_answer"] == "B"
    assert "热力环流是大气运动最简单的形式" in row["explanation"]


def test_a_paper_may_mix_tagged_and_plain_questions():
    rows = parse_paper(MIXED)
    assert len(rows) == 2
    _, first = rows[0]
    assert first["tags"] == "重点; 常考"
    assert first["correct_answer"] == "C"
    _, second = rows[1]
    assert second["question"] == "中国的首都是？"
    assert second["options"] == {"A": "上海", "B": "北京", "C": "广州", "D": "深圳"}
    assert second["correct_answer"] == "B"
    assert "中国首都是北京" in second["explanation"]
    assert second["source"] == "2024全国卷Ⅱ"


def test_a_rule_separates_tagged_questions():
    rows = parse_paper("[题目]\nQ1\n[答案]\nA\n\n---\n\n[题目]\nQ2\n[答案]\nB\n")
    assert [row["question"] for _, row in rows] == ["Q1", "Q2"]
    assert [row["correct_answer"] for _, row in rows] == ["A", "B"]


def test_options_accept_the_separators_papers_use():
    assert parse_options("A. 3\nB、4\nC) 5\nD：6") == {
        "A": "3",
        "B": "4",
        "C": "5",
        "D": "6",
    }


def test_a_line_without_an_option_letter_is_reported():
    with pytest.raises(ValueError, match="Unreadable option line"):
        parse_options("A. 3\n没有字母")


def test_zip_paths_cannot_climb_out():
    with pytest.raises(ValueError, match="unusable file name"):
        read_zip(_zip({"../escape.png": b"x"}))


def test_a_zip_that_expands_far_beyond_itself_is_refused():
    with pytest.raises(ValueError, match="expands"):
        read_zip(_zip({"big.bin": b"\0" * (2 * 1024 * 1024)}))


def test_an_image_is_found_next_to_its_document():
    members = {"docs/paper.md": b"", "docs/images/fig.png": b"png"}
    found = resolve_image(members, "docs/paper.md", "images/fig.png")
    assert found == ("docs/images/fig.png", b"png")


def test_an_image_is_found_by_its_bare_name():
    members = {"paper.md": b"", "pictures/fig.png": b"png"}
    found = resolve_image(members, "paper.md", "fig.png")
    assert found == ("pictures/fig.png", b"png")


def test_a_remote_image_is_left_alone():
    members = {"paper.md": b""}
    assert resolve_image(members, "paper.md", "https://example.com/a.png") is None


def test_a_zip_of_a_paper_stores_its_pictures_and_rewrites_them(
    tmp_path, monkeypatch: pytest.MonkeyPatch
):
    store = LocalDiskAttachmentStore(tmp_path / "attachments")
    monkeypatch.setattr("deeptutor.services.storage.get_attachment_store", lambda: store)
    archive = _zip(
        {
            "paper.md": (
                "[来源]\n期中卷\n\n[题目]\n![图](images/fig.png)\n\n看图作答\n\n[答案]\nB\n"
            ).encode(),
            "images/fig.png": b"fake-png-bytes",
        }
    )
    parsed = asyncio.run(preview_document(archive, "paper.zip"))
    assert parsed["errors"] == []
    assert len(parsed["questions"]) == 1
    question = parsed["questions"][0]["question"]
    assert "![图](/files/attachments/" in question
    assert "images/fig.png" not in question
    # The bytes really landed in the store, under the name they had.
    stored = list((tmp_path / "attachments").rglob("*.png"))
    assert stored and stored[0].read_bytes() == b"fake-png-bytes"


def _zip(members: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in members.items():
            archive.writestr(name, data)
    return buffer.getvalue()
