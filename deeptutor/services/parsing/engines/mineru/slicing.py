"""Shared PDF slicing for the MinerU backends.

Both the cloud API and the local CLI need the same two things:

* cut an oversized PDF into page-range parts, and
* merge the per-part artifacts back into one working dir whose layout is
  isomorphic to a single-file parse (one ``*.md`` + ``*_content_list.json``
  + ``images/``).

The local CLI needs it for a reason the cloud API does not: the CLI keeps the
whole document's rendered pages and model state alive in one process, so a
multi-thousand-page manual exhausts memory (on Apple Silicon the MPS
allocation grows until the server dies, and the client then reports an empty
``httpx.ReadError``). Slicing the document and parsing each part in its own
process keeps that state bounded — and merging restores a single document, so
the knowledge base still shows one file with correct page numbers.
"""

from __future__ import annotations

from dataclasses import dataclass
import io
import json
from pathlib import Path
import shutil
import zipfile

from pypdf import PdfReader, PdfWriter

from .config import MinerUError


@dataclass(frozen=True)
class PdfPart:
    """One slice of an oversized PDF: 0-based ``start``, exclusive ``end``."""

    path: Path
    start: int
    end: int


def pdf_page_count(source_path: Path) -> int | None:
    """Number of pages in a PDF, or ``None`` when pypdf cannot read it (e.g. a
    truncated/encrypted file). ``None`` keeps the legacy single-file behaviour —
    an unreadable PDF goes to MinerU as-is and fails there if it is truly broken."""
    try:
        with PdfReader(str(source_path)) as reader:
            return len(reader.pages)
    except Exception:
        return None


def split_pdf(source_path: Path, max_pages_per_part: int, work_dir: Path) -> list[PdfPart]:
    """Evenly cut ``source_path`` into parts of at most ``max_pages_per_part``
    pages (the last part may be shorter) and write each part PDF into
    ``work_dir``. 250 pages @180 → [180, 70]."""
    try:
        with PdfReader(str(source_path)) as reader:
            total = len(reader.pages)
            parts: list[PdfPart] = []
            for index, start in enumerate(range(0, total, max_pages_per_part), start=1):
                end = min(start + max_pages_per_part, total)
                part_path = work_dir / f"{source_path.stem}_part{index:02d}.pdf"
                writer = PdfWriter()
                for page_number in range(start, end):
                    writer.add_page(reader.pages[page_number])
                with open(part_path, "wb") as out:
                    writer.write(out)
                parts.append(PdfPart(path=part_path, start=start, end=end))
            return parts
    except Exception as exc:
        raise MinerUError(f"Failed to split PDF {source_path.name} into parts: {exc}") from exc


def visible_markdown_files(part_dir: Path) -> list[Path]:
    """Markdown files of a part, ignoring hidden working directories.

    A failed local attempt keeps its attempt directory (``.mineru-attempt-*``)
    for diagnosis, so a retry can leave a partial markdown behind. Hidden
    directories are working state, never the published artifact.
    """
    files: list[Path] = []
    for path in part_dir.rglob("*.md"):
        if not path.is_file():
            continue
        relative = path.relative_to(part_dir)
        if any(part.startswith(".") for part in relative.parts):
            continue
        files.append(path)
    return sorted(files)


def merge_part_artifacts(
    part_dir: Path,
    working_dir: Path,
    *,
    markdown_chunks: list[str],
    content_items: list,
    part_index: int,
    page_offset: int = 0,
    page_count: int | None = None,
) -> None:
    """Accumulate one part's artifacts: markdown text, ``images/`` (renamed with
    a part prefix so names stay globally unique) and ``content_list`` entries
    (with ``img_path`` rewritten to match)."""
    md_files = visible_markdown_files(part_dir)
    if not md_files:
        raise MinerUError(f"MinerU part {part_index} archive contains no markdown output.")
    content_root = md_files[0].parent

    rename_map = copy_part_images(content_root / "images", working_dir / "images", part_index)

    markdown = md_files[0].read_text(encoding="utf-8")
    for original, unique in rename_map.items():
        markdown = markdown.replace(f"images/{original}", f"images/{unique}")
    markdown_chunks.append(markdown)

    for content_list_path in sorted(content_root.glob("*_content_list.json")):
        try:
            payload = json.loads(content_list_path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            raise MinerUError(
                f"MinerU part {part_index} content list is unreadable: {exc}"
            ) from exc
        if isinstance(payload, list):
            offset_page_indices(payload, page_offset, page_count)
            rewrite_image_paths(payload, rename_map)
            content_items.extend(payload)

    # Keep the remaining artifacts (middle/model/layout files, origin PDF, …)
    # on disk with a part prefix, mirroring the single-file layout as closely
    # as their per-part nature allows.
    for extra in sorted(content_root.iterdir()):
        if not extra.is_file() or extra.suffix.lower() == ".md":
            continue
        if extra.name.endswith("_content_list.json"):
            continue
        shutil.copyfile(extra, working_dir / f"part{part_index:02d}_{extra.name}")


def offset_page_indices(node: object, offset: int, page_count: int | None) -> None:
    """Restore zero-based source page indices, including nested content blocks."""
    if isinstance(node, dict):
        if "page_idx" in node:
            index = node["page_idx"]
            if (
                type(index) is not int
                or index < 0
                or (page_count is not None and index >= page_count)
            ):
                raise MinerUError("MinerU slice returned an invalid page_idx")
            node["page_idx"] = index + offset
        for value in node.values():
            offset_page_indices(value, offset, page_count)
    elif isinstance(node, list):
        for value in node:
            offset_page_indices(value, offset, page_count)


def copy_part_images(images_dir: Path, target_dir: Path, part_index: int) -> dict[str, str]:
    """Copy one part's ``images/`` into the merged ``images/`` dir, prefixing
    each name with the part index so names stay globally unique across parts.
    Returns ``{original_name: unique_name}``."""
    if not images_dir.is_dir():
        return {}
    target_dir.mkdir(parents=True, exist_ok=True)
    rename_map: dict[str, str] = {}
    for image in sorted(images_dir.iterdir()):
        if not image.is_file():
            continue
        unique_name = f"part{part_index:02d}_{image.name}"
        shutil.copyfile(image, target_dir / unique_name)
        rename_map[image.name] = unique_name
    return rename_map


def rewrite_image_paths(node: object, rename_map: dict[str, str]) -> None:
    """Rewrite ``img_path``/``image_path`` values in a content-list tree to the
    renamed (part-prefixed) image files."""
    if isinstance(node, dict):
        for key, value in node.items():
            if key in ("img_path", "image_path") and isinstance(value, str):
                name = value.rsplit("/", 1)[-1]
                if name in rename_map:
                    node[key] = value.replace(name, rename_map[name])
            else:
                rewrite_image_paths(value, rename_map)
    elif isinstance(node, list):
        for item in node:
            rewrite_image_paths(item, rename_map)


def pack_part_artifacts(part_dir: Path) -> bytes:
    """Zip the artifacts a merged document needs: markdown, content list, images.

    The per-part working set (rendered spans, model output, origin PDF) is not
    part of the published document, so it stays out of the archive — that keeps
    a checkpoint small enough to store one per page range.
    """
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as archive:
        for path in sorted(part_dir.rglob("*")):
            if not path.is_file():
                continue
            relative = path.relative_to(part_dir)
            if any(part.startswith(".") for part in relative.parts):
                continue
            if relative.parts and "images" in relative.parts:
                keep = True
            else:
                keep = path.suffix.lower() == ".md" or path.name.endswith("_content_list.json")
            if keep:
                archive.write(path, arcname=str(relative))
    return buffer.getvalue()


def unpack_part_artifacts(data: bytes, target_dir: Path) -> None:
    """Restore a packed part into ``target_dir``."""
    target_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        for member in archive.infolist():
            if member.is_dir():
                continue
            relative = Path(member.filename)
            if relative.is_absolute() or ".." in relative.parts:
                raise MinerUError("MinerU part archive contains an unsafe path")
            destination = target_dir / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(member) as source, open(destination, "wb") as out:
                shutil.copyfileobj(source, out)


def write_merged_artifacts(
    working_dir: Path,
    stem: str,
    *,
    markdown_chunks: list[str],
    content_items: list,
    has_content_list: bool,
) -> None:
    """Write the merged ``*.md`` and ``*_content_list.json`` for one document."""
    working_dir.mkdir(parents=True, exist_ok=True)
    merged_md = "".join(
        chunk if chunk.endswith("\n") else chunk + "\n" for chunk in markdown_chunks
    )
    (working_dir / f"{stem}.md").write_text(merged_md, encoding="utf-8")
    if has_content_list:
        content_list_path = working_dir / f"{stem}_content_list.json"
        content_list_path.write_text(
            json.dumps(content_items, ensure_ascii=False), encoding="utf-8"
        )


__all__ = [
    "PdfPart",
    "copy_part_images",
    "merge_part_artifacts",
    "offset_page_indices",
    "pack_part_artifacts",
    "pdf_page_count",
    "rewrite_image_paths",
    "split_pdf",
    "unpack_part_artifacts",
    "visible_markdown_files",
    "write_merged_artifacts",
]
