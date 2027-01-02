"""Preview and relocate local album files without replacing existing paths."""
import hashlib
import json
import os
import unicodedata
from pathlib import Path


class Conflict(Exception):
    pass


def _key(path):
    # Also reject names which would collide on a case-insensitive volume.
    return unicodedata.normalize('NFC', str(path)).casefold()


def _check_path(root, path):
    if not path.is_relative_to(root) or path.resolve() != path or path.is_symlink():
        raise Conflict('文件路径包含链接或已离开当前曲库')


def _signature(path):
    stat = path.stat()
    return (stat.st_dev, stat.st_ino, stat.st_size, stat.st_mtime_ns)


def preview(root, entries, folder, extensions, suffixes, restore_key):
    """Derive every destination from a server-sanitized folder and existing name."""
    moves, rows, targets, sources = [], [], set(), set()
    lyric_stems, audio_stems = set(), set()
    for entry in entries:
        relative = entry.get('relative') if isinstance(entry, dict) else None
        if (not isinstance(relative, str) or not relative or len(relative) > 500 or '\x00' in relative
                or (os.name == 'nt' and ':' in relative)):
            raise ValueError
        src = root / relative
        if (not src.is_relative_to(root) or '..' in src.parts or src.relative_to(root).as_posix() != relative
                or any(p.startswith('.') for p in Path(relative).parts) or src.suffix.lower()[1:] not in extensions):
            raise ValueError
        if src in sources:
            raise ValueError
        sources.add(src)
        row = {'relative': relative, 'restore_key': entry.get('restore_key'), 'error': ''}
        rows.append(row)
        try:
            _check_path(root, src)
            if not src.is_file() or restore_key(str(root), relative, src.stat()) != row['restore_key']:
                raise Conflict('文件已更改或移走，请刷新曲库')
            dest = root / folder / src.name
            row['destination'] = dest.relative_to(root).as_posix()
            if src == dest:
                row['unchanged'] = True
                continue
            if len(row['destination']) > 500:
                raise Conflict('目标路径过长')
            for parent in dest.parents:
                if parent == root:
                    break
                _check_path(root, parent)
                if os.path.lexists(parent) and not parent.is_dir():
                    raise Conflict('目标文件夹名称已被占用')
            pairs = [(src, dest)] + [(Path(str(src) + s), Path(str(dest) + s)) for s in suffixes]
            lyric = src.with_suffix('.lrc')
            if os.path.lexists(lyric) and any(
                    p != src and _key(p.stem) == _key(src.stem) and p.suffix.lower()[1:] in extensions
                    for p in src.parent.iterdir()):
                raise Conflict('歌词由多个格式共用，请先分开整理')
            dest_stem = _key(dest.with_suffix(''))
            if dest_stem in lyric_stems:
                raise Conflict('目标目录中的其他格式会共用歌词')
            if os.path.lexists(lyric):
                if dest_stem in audio_stems or any(os.path.lexists(dest.with_suffix('.' + ext)) for ext in extensions):
                    raise Conflict('目标目录中的其他格式会共用歌词')
                lyric_stems.add(dest_stem)
            audio_stems.add(dest_stem)
            pairs.append((lyric, dest.with_suffix('.lrc')))
            count = 0
            for old, new in pairs:
                if os.path.lexists(new) or _key(new) in targets:
                    raise Conflict('目标文件或附属文件重名')
                if not os.path.lexists(old):
                    continue
                _check_path(root, old)
                if not old.is_file():
                    raise Conflict('附属文件异常')
                targets.add(_key(new))
                moves.append((old, new, _signature(old)))
                count += 1
            row['companions'] = count - 1
        except (OSError, RuntimeError, Conflict) as exc:
            row['error'] = str(exc) if isinstance(exc, Conflict) else '无法核对路径或文件权限'
    digest = hashlib.sha256(json.dumps([[str(a), str(b), sig] for a, b, sig in moves]).encode()).hexdigest()
    return {'rows': rows, 'revision': digest}, moves


def apply(root, moves):
    # Link all destinations exclusively before removing any original. No rename
    # over existing files, no copy across volumes, and no partial source cleanup
    # if even one link fails (including unsupported filesystems).
    created, removed = [], []
    try:
        for src, dest, signature in moves:
            _check_path(root, src)
            _check_path(root, dest.parent)
            dest.parent.mkdir(parents=True, exist_ok=True)
            _check_path(root, dest.parent)
            if _signature(src) != signature:
                raise Conflict('文件已改变，请重新预览')
            os.link(src, dest)
            created.append((src, dest, signature))
        for src, dest, signature in created:
            _check_path(root, src)
            _check_path(root, dest)
            if _signature(src) != signature or _signature(dest) != signature:
                raise Conflict('文件已改变，请重新预览')
            src.unlink()
            removed.append((src, dest))
    except (OSError, RuntimeError, Conflict) as exc:
        try:
            for src, dest in removed:
                _check_path(root, src.parent)
                _check_path(root, dest)
                os.link(dest, src)
            for src, dest, signature in reversed(created):
                _check_path(root, dest)
                if _signature(dest) == signature and src.samefile(dest):
                    dest.unlink()
        except (OSError, RuntimeError, Conflict):
            raise Conflict('整理中断，部分文件可能在新目录，请刷新后检查两个目录') from exc
        raise Conflict('未完成整理，原文件已保留。请检查文件占用、权限及硬链接支持') from exc
