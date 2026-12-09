"""Markdown and ZIP imports for the question bank.

A paper arrives as Markdown. Two shapes are understood:

**Tagged blocks** — the explicit form, one question per block::

    [来源]
    2024全国卷Ⅰ

    [题型]
    选择题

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
    f(x)=(x-2)²-1...

    [标签]
    重点; 常考

``[来源]`` starts a new question. Every other tag is optional; the question
text and the answer are not.

**A plain paper** — a document that was never written for this importer:
options on their own lines, an ``答案：`` line, a ``解析：`` line. The
relaxed reader below picks those apart.

Images are Markdown images. In a ZIP they live next to the document, and
they are stored in the AttachmentStore so the browser can fetch them; the
references in the question text are rewritten to point at them.
"""

from __future__ import annotations

from hashlib import sha256
import io
import logging
import mimetypes
from pathlib import PurePosixPath
import re
from typing import Any
from urllib.parse import unquote
import zipfile

from .importing import normalize_question

logger = logging.getLogger(__name__)

MAX_ZIP_ENTRIES = 2000
MAX_ZIP_BYTES = 50 * 1024 * 1024
# A paper with its pictures arrives as a ZIP; it may be larger than a
# spreadsheet of questions.
MAX_DOCUMENT_BYTES = 25 * 1024 * 1024
# A ZIP that expands far beyond its own size is a bomb, not a paper.
MAX_ZIP_RATIO = 100
IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".bmp"}
MAX_IMAGE_BYTES = 8 * 1024 * 1024

# ``![alt](path)`` and ``![alt](<path> "title")``.
_IMAGE_REF = re.compile(
    r"!\[(?P<alt>[^\]]*)\]\(\s*<?(?P<src>[^)>]+?)>?(?:\s+[\"'][^\"']*[\"'])?\s*\)"
)
# A tag line: ``[题目]`` on a line of its own.
_TAG_LINE = re.compile(r"^\[(?P<name>[^\]]{1,20})\]\s*$")
# A horizontal rule between two questions.
_RULE = re.compile(r"^\s*---+\s*$")
# ``A. text`` / ``A、text`` / ``A) text`` / ``A：text``.
_OPTION_LINE = re.compile(r"^(?P<letter>[A-Ja-j])\s*[.、)）:：]\s*(?P<text>.+)$")
# The same, anywhere in a line — a paper may put two options on one line.
_OPTION_MARK = re.compile(r"(?P<letter>[A-Ja-j])\s*[.、)）:：]\s*")
_ANSWER_LINE = re.compile(
    r"^(?:\[?答案\]?|【答案】|正确答案|参考答案|answer)\s*[:：]?\s*(?P<text>.+)$",
    re.IGNORECASE,
)
_EXPLAIN_LINE = re.compile(
    r"^(?:\[?解析\]?|【解析】|解答|详解|explanation)\s*[:：]?\s*(?P<text>.*)$",
    re.IGNORECASE,
)

# Tag name → the field it fills. Both Chinese and English names are read.
_TAG_FIELDS = {
    "来源": "source",
    "出处": "source",
    "source": "source",
    "题型": "question_type",
    "类型": "question_type",
    "type": "question_type",
    "难度": "difficulty",
    "difficulty": "difficulty",
    "题目": "question",
    "题干": "question",
    "question": "question",
    "选项": "options",
    "options": "options",
    "答案": "correct_answer",
    "正确答案": "correct_answer",
    "answer": "correct_answer",
    "解析": "explanation",
    "解答": "explanation",
    "explanation": "explanation",
    "标签": "tags",
    "分类": "tags",
    "tags": "tags",
    "排版": "option_layout",
    "选项排版": "option_layout",
    "option_layout": "option_layout",
}


# ── Markdown structure ───────────────────────────────────────────


def _tag_name(line: str) -> str | None:
    match = _TAG_LINE.match(line)
    if not match:
        return None
    return match.group("name").strip().lower()


def split_blocks(text: str) -> list[str]:
    """Split a paper into question blocks.

    ``[来源]`` starts a block, and so does a horizontal rule — a paper may
    use either, or both.
    """
    blocks: list[str] = []
    current: list[str] = []
    for line in text.splitlines():
        if _RULE.match(line):
            if current:
                blocks.append("\n".join(current))
                current = []
            continue
        if _tag_name(line) in {"来源", "source"} and current:
            blocks.append("\n".join(current))
            current = []
        current.append(line)
    if current:
        blocks.append("\n".join(current))
    return [block for block in blocks if block.strip()]


def _sections(block: str) -> list[tuple[str | None, str]]:
    """Split a block into ``(field, text)`` sections.

    A tag line opens a section; a horizontal rule closes the one that is
    open, so a rule never lands inside a tag.
    """
    sections: list[tuple[str | None, str]] = []
    name: str | None = None
    buffer: list[str] = []
    for line in block.splitlines():
        if _RULE.match(line):
            sections.append((name, "\n".join(buffer).strip()))
            name, buffer = None, []
            continue
        tag = _tag_name(line)
        if tag is not None:
            sections.append((name, "\n".join(buffer).strip()))
            name = _TAG_FIELDS.get(tag)
            buffer = []
            continue
        buffer.append(line)
    sections.append((name, "\n".join(buffer).strip()))
    return sections


def parse_block(block: str) -> dict[str, str]:
    """Read the tagged fields of one block."""
    fields: dict[str, str] = {}
    for name, content in _sections(block):
        if name is None:
            continue
        fields[name] = content
    return fields


def parse_options(block: str) -> dict[str, str]:
    """Read the ``[选项]`` block into ``{letter: text}``.

    One option per line is the usual shape; a line that carries several
    markers ("A. 3 B. 4") is split at the markers. A line that names no
    option at all is a mistake worth reporting.
    """
    options: dict[str, str] = {}
    for raw in block.splitlines():
        line = raw.strip()
        if not line:
            continue
        marks = [
            match
            for match in _OPTION_MARK.finditer(line)
            if match.start() == 0 or line[match.start() - 1].isspace()
        ]
        if not marks:
            raise ValueError(f"Unreadable option line: {line[:40]}")
        for index, mark in enumerate(marks):
            end = marks[index + 1].start() if index + 1 < len(marks) else len(line)
            text = line[mark.end() : end].strip()
            letter = mark.group("letter").upper()
            if not text:
                continue
            if letter in options:
                raise ValueError(f"Option {letter} appears twice")
            options[letter] = text
    return options


def relaxed_row(block: str) -> dict[str, Any]:
    """Read a question out of a paper that was never tagged."""
    options: dict[str, str] = {}
    stem: list[str] = []
    answer = ""
    explanation = ""
    for raw in block.splitlines():
        line = raw.strip()
        if not line:
            stem.append("")
            continue
        option = _OPTION_LINE.match(line)
        if option and not answer:
            options[option.group("letter").upper()] = option.group("text").strip()
            continue
        answer_match = _ANSWER_LINE.match(line)
        if answer_match:
            answer = answer_match.group("text").strip()
            continue
        explain_match = _EXPLAIN_LINE.match(line)
        if explain_match and answer:
            explanation = explain_match.group("text").strip()
            continue
        stem.append(line)
    return {
        "question": "\n".join(stem).strip(),
        "correct_answer": answer,
        "options": options,
        "explanation": explanation,
    }


def _row_from_block(block: str) -> dict[str, Any]:
    """Read one question, whether it is tagged or plain.

    A tagged block may still carry plain option and answer lines in its
    question — the two ways of writing a paper get mixed in practice.
    """
    fields = parse_block(block)
    if not fields:
        relaxed = relaxed_row(block)
        return {
            "question": relaxed["question"],
            "correct_answer": relaxed["correct_answer"],
            "question_type": "",
            "difficulty": "",
            "explanation": relaxed["explanation"],
            "tags": "",
            "source": "",
            "option_layout": "",
            "options": relaxed["options"],
        }
    relaxed = relaxed_row(fields.get("question", ""))
    options: dict[str, str] = {}
    if fields.get("options"):
        options = parse_options(fields["options"])
    elif relaxed["options"]:
        options = relaxed["options"]
    return {
        "question": relaxed["question"] or fields.get("question", ""),
        "correct_answer": fields.get("correct_answer") or relaxed["correct_answer"],
        "question_type": fields.get("question_type", ""),
        "difficulty": fields.get("difficulty", ""),
        "explanation": fields.get("explanation") or relaxed["explanation"],
        "tags": fields.get("tags", ""),
        "source": fields.get("source", ""),
        "option_layout": fields.get("option_layout", ""),
        "options": options,
    }


def parse_paper(text: str) -> list[tuple[int, dict[str, Any]]]:
    """Read a Markdown paper into ``(block number, row)`` pairs."""
    return [(number, _row_from_block(block)) for number, block in enumerate(split_blocks(text), 1)]


# ── Images ───────────────────────────────────────────────────────


def _normalize_rel(path: str) -> str | None:
    """Collapse a relative path, refusing anything that climbs out."""
    parts: list[str] = []
    for part in PurePosixPath(path).parts:
        if part in ("", "."):
            continue
        if part == "..":
            if not parts:
                return None
            parts.pop()
            continue
        parts.append(part)
    return "/".join(parts)


def _decode_ref(src: str) -> str:
    path = unquote(src.split("?")[0].split("#")[0]).strip()
    return path.replace("\\", "/")


def resolve_image(members: dict[str, bytes], document: str, src: str) -> tuple[str, bytes] | None:
    """Find the image a relative reference points at."""
    if not src or src.startswith(("http://", "https://", "data:", "//", "blob:")):
        return None
    relative = _normalize_rel(_decode_ref(src))
    if not relative:
        return None
    candidates: list[str] = []
    if document:
        base = PurePosixPath(document).parent
        joined = _normalize_rel(f"{base}/{relative}")
        if joined:
            candidates.append(joined)
    candidates.append(relative)
    for candidate in candidates:
        if candidate in members:
            return candidate, members[candidate]
    # A picture filed by its bare name is common in exported papers.
    name = PurePosixPath(relative).name
    matches = [
        path
        for path in members
        if PurePosixPath(path).name == name and PurePosixPath(path).suffix.lower() in IMAGE_EXTS
    ]
    if len(matches) == 1:
        return matches[0], members[matches[0]]
    return None


def rewrite_image_refs(text: str, mapping: dict[str, str]) -> str:
    """Point the image references at their stored copies."""

    def replace(match: re.Match[str]) -> str:
        src = match.group("src").strip()
        stored = mapping.get(src)
        if not stored:
            return match.group(0)
        return f"![{match.group('alt')}]({stored})"

    return _IMAGE_REF.sub(replace, text)


async def store_image(owner: str, document: str, src: str, name: str, data: bytes) -> str | None:
    """Persist one image and return the URL the browser can fetch."""
    attachment_id = sha256(f"{document}:{src}".encode()).hexdigest()[:12]
    mime_type = mimetypes.guess_type(name)[0] or "image/png"
    try:
        from deeptutor.services.storage import get_attachment_store

        store = get_attachment_store()
        return await store.put(
            session_id=owner,
            attachment_id=attachment_id,
            filename=name,
            data=data,
            mime_type=mime_type,
        )
    except Exception:
        logger.warning("could not store import image %s of %s", name, document, exc_info=True)
        return None


async def attach_images(text: str, document: str, members: dict[str, bytes], *, owner: str) -> str:
    """Store the images a document references and rewrite its references."""
    mapping: dict[str, str] = {}
    for match in _IMAGE_REF.finditer(text):
        src = match.group("src").strip()
        if src in mapping:
            continue
        found = resolve_image(members, document, src)
        if not found:
            continue
        path, data = found
        if len(data) > MAX_IMAGE_BYTES:
            logger.warning("skipping oversized import image %s", path)
            continue
        stored = await store_image(owner, document, src, PurePosixPath(path).name, data)
        if stored:
            mapping[src] = stored
    return rewrite_image_refs(text, mapping)


# ── Archives ─────────────────────────────────────────────────────


def read_zip(data: bytes) -> dict[str, bytes]:
    """Read a ZIP into a ``path → bytes`` map.

    Nothing is written to disk, so a crafted path cannot escape anywhere.
    Bombs are refused instead of being expanded.
    """
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        raise ValueError("The ZIP file could not be opened") from exc
    with archive:
        infos = archive.infolist()
        if len(infos) > MAX_ZIP_ENTRIES:
            raise ValueError("The archive contains too many files")
        total = sum(info.file_size for info in infos)
        if total > MAX_ZIP_BYTES:
            raise ValueError("The expanded archive is larger than 50 MB")
        compressed = sum(info.compress_size for info in infos)
        if compressed and total > compressed * MAX_ZIP_RATIO:
            raise ValueError("The archive expands far beyond its own size")
        members: dict[str, bytes] = {}
        for info in infos:
            if info.is_dir():
                continue
            path = _normalize_rel(info.filename.replace("\\", "/"))
            if not path:
                raise ValueError("The archive contains an unusable file name")
            members[path] = archive.read(info)
    return members


def _decode_text(data: bytes) -> str:
    try:
        return data.decode("utf-8-sig")
    except UnicodeDecodeError:
        return data.decode("gb18030", errors="replace")


def _documents(members: dict[str, bytes]) -> list[tuple[str, str]]:
    """The Markdown documents in an archive, shallowest first."""
    found = [
        (path, _decode_text(data))
        for path, data in members.items()
        if PurePosixPath(path).suffix.lower() in {".md", ".markdown"}
    ]
    found.sort(key=lambda item: (len(PurePosixPath(item[0]).parts), item[0]))
    return found


def _owner(filename: str, data: bytes) -> str:
    """A stable owner for one file, so a re-preview reuses its images."""
    digest = sha256(filename.encode("utf-8", "replace") + data).hexdigest()
    return f"question-import-{digest[:24]}"


# ── Entry point ──────────────────────────────────────────────────


async def preview_document(data: bytes, filename: str) -> dict:
    """Read a Markdown paper or a ZIP of one into questions."""
    suffix = PurePosixPath(filename).suffix.lower()
    owner = _owner(filename, data)
    if suffix == ".zip":
        members = read_zip(data)
        documents = _documents(members)
        if not documents:
            raise ValueError("The archive holds no Markdown file")
    else:
        members = {}
        documents = [("", _decode_text(data))]

    questions: list[dict[str, Any]] = []
    errors: list[dict[str, Any]] = []
    for path, text in documents:
        if members:
            text = await attach_images(text, path, members, owner=owner)
        for number, row in parse_paper(text):
            try:
                questions.append(normalize_question(row))
            except (ValueError, TypeError) as exc:
                errors.append({"row": number, "sheet": path, "message": str(exc)})
    if not questions and not errors:
        raise ValueError("The file contains no questions")
    return {"questions": questions, "errors": errors, "skipped_sheets": []}
