"""DESK.3: projects as folders on disk in the Mac app.

A project folder holds exactly the files of a Tandem file (bundle.js, MOB.3), unzipped:

    tandem.json   {"format":"tandem-bundle","version":1,"name","savedAt"}; the name is the folder's
    project.json  the portable project, as Save project writes it; never any audio
    original.wav  the recording; polished.wav and tuned.wav when the studio made them; vocal.wav and
                  accompaniment.wav when it was separated (SEP.1); band.wav when a band was generated (GEN.2);
                  timbre.wav when the voice was played as an instrument (TIMBRE.1)
                  harmony-voice-sung.wav when the take was sung on the harmony voice (HARM.3)
    made.txt      who made each part (PROV.1), written beside the project; never read back (the project's
                  own `made` field is the record)

The page and the local server pass a project as that zip, so the studio reuses bundle.js both ways:
Save to folder sends the zip it would share, the server unpacks it into the folder the person picks in
a native save dialog; Open folder asks for a folder in a native dialog and answers its files as a zip,
which the studio opens like a Tandem file. The routes exist only inside guarded_app (the launch secret,
the app's own origin and host), never on the hosted app, and they write and read only these file
names in a folder the person chose in the dialog. Nothing here imports pywebview: the launcher passes
the window's dialogs in (WindowDialogs), and tests pass a stand-in.
"""
import errno
import hashlib
import io
import json
import os
import re
import secrets
import stat
import threading
import zipfile
from pathlib import Path

import anyio

FILES = {"meta": "tandem.json", "project": "project.json", "original": "original.wav",
         "polished": "polished.wav", "tuned": "tuned.wav", "vocal": "vocal.wav", "accompaniment": "accompaniment.wav",
         "band": "band.wav", "timbre": "timbre.wav",
         "voice2_sung": "harmony-voice-sung.wav"}
RECORDINGS = ("original.wav", "polished.wav", "tuned.wav", "vocal.wav", "accompaniment.wav", "band.wav", "timbre.wav",
              "harmony-voice-sung.wav")
# PROV.1: who made each part, for people and other apps; the studio writes it with every save and never reads it.
MADE = "made.txt"
MAX_MADE = 64 * 1024
# #198 review round 16: a made.txt is Tandem's own, which a save replaces or removes, only when the folder's tandem.json
# names its SHA-256 under this key, which write_folder records when it writes made.txt.
MADE_KEY = "made"
# #198 review round 17: the hash of a made.txt Tandem is about to write, recorded before it is written, so a save
# interrupted between made.txt and tandem.json can be retried.
MADE_PENDING_KEY = "madePending"
# #198 review round 25: the reserves (`_reserve`) a save made, recorded in tandem.json while that save runs, so only a
# file Tandem made is ever taken for a leftover; the new tandem.json each save ends with clears the list.
MADE_RESERVES_KEY = "madeReserves"
NAMES = frozenset(FILES.values())
# TRACK.1: each recorded layer's recording, layer-<id>.wav (layers.js layerFile), at most MAX_LAYERS of them.
LAYER_FILE = re.compile(r"^layer-[a-z0-9]{1,24}\.wav$")
MAX_LAYERS = 8
# TAKE.1: each kept take's recording, take-<id>.wav (takes.js takeFile), at most MAX_TAKES of them.
TAKE_FILE = re.compile(r"^take-[a-z0-9]{1,24}\.wav$")
MAX_TAKES = 8


def _extra(name):
    """A layer's or a take's recording."""
    return bool(LAYER_FILE.match(name) or TAKE_FILE.match(name))


def _recordings(names):
    """The recordings among file names, the fixed ones first, then the layers and takes in name order."""
    names = set(names)
    return [n for n in RECORDINGS if n in names] + sorted(n for n in names if _extra(n))
# The same cap as bundle.js MAX_BUNDLE_BYTES: more than any recording the studio handles.
MAX_BYTES = 512 * 1024 * 1024
MAX_NAME = 60
DEFAULT_NAME = "Tandem project"
# Files a folder may hold that do not make it "someone else's folder" when saving into it.
IGNORABLE = frozenset({".DS_Store", "Icon\r", ".localized"})


class ProjectError(ValueError):
    """A project or folder Tandem cannot use; the message says what is wrong."""


def _is_wav(data):
    return len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WAVE"


def _json(data, name):
    try:
        return json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise ProjectError(f"{name} could not be read: {exc}") from exc


def _check(files):
    """Check a project's files (name -> bytes): a project.json that is a Tandem project, WAV
    recordings, and a tandem.json that is an object when present."""
    if FILES["project"] not in files:
        raise ProjectError("There is no project.json, so this is not a Tandem project.")
    project = _json(files[FILES["project"]], "project.json")
    if not (isinstance(project, dict) and isinstance(project.get("notes"), list) and isinstance(project.get("drums"), list)
            and project.get("format", "tandem-project") == "tandem-project"):
        raise ProjectError("project.json is not a Tandem project.")
    if FILES["meta"] in files and not isinstance(_json(files[FILES["meta"]], "tandem.json"), dict):
        raise ProjectError("tandem.json is not a Tandem file description.")
    for name in _recordings(files):
        if not _is_wav(files[name]):
            raise ProjectError(f"{name} is not a WAV recording.")
    for name in (FILES["polished"], FILES["tuned"]):
        if name in files and FILES["original"] not in files:  # #55: both are made from the original
            raise ProjectError(f"The project has {name} without {FILES['original']}, the recording it was made from, so it cannot be opened.")
    if sum(1 for n in files if LAYER_FILE.match(n)) > MAX_LAYERS:
        raise ProjectError(f"A project holds at most {MAX_LAYERS} layer recordings.")
    if sum(1 for n in files if TAKE_FILE.match(n)) > MAX_TAKES:
        raise ProjectError(f"A project holds at most {MAX_TAKES} take recordings.")
    if MADE in files and len(files[MADE]) > MAX_MADE:
        raise ProjectError(f"{MADE} is too large.")
    return files


def files_from_bundle(data):
    """The files of a Tandem file the studio sent (a zip at the top level, as bundle.js writes it)."""
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        raise ProjectError("This is not a Tandem file.") from exc
    with archive:
        infos = archive.infolist()
        for info in infos:
            if info.filename not in NAMES and info.filename != MADE and not _extra(info.filename):
                raise ProjectError(f"A Tandem file holds only {', '.join(sorted(NAMES))}, layer and take recordings, not {info.filename}.")
        if len({i.filename for i in infos}) != len(infos):
            raise ProjectError("The Tandem file names a file twice.")
        if sum(i.file_size for i in infos) > MAX_BYTES:
            raise ProjectError("The project is too large to save.")
        try:
            files = {i.filename: archive.read(i) for i in infos}
        except (zipfile.BadZipFile, RuntimeError, NotImplementedError, OSError) as exc:
            raise ProjectError(f"The Tandem file is damaged: {exc}") from exc
    return _check(files)


def _meta(files, name, made=None):
    """tandem.json naming the project after its folder, keeping the time it was saved; in a folder, `made` is the
    SHA-256 of the made.txt written beside it."""
    saved_at = None
    if FILES["meta"] in files:
        old = _json(files[FILES["meta"]], "tandem.json")
        if isinstance(old, dict) and isinstance(old.get("savedAt"), (int, float)) and not isinstance(old.get("savedAt"), bool):
            saved_at = old["savedAt"]
    meta = {"format": "tandem-bundle", "version": 1, "name": name[:MAX_NAME], "savedAt": saved_at}
    if made:
        meta[MADE_KEY] = made
    return json.dumps(meta, indent=2).encode()


def suggested_name(files):
    """The name the save dialog suggests: the project's own, made safe as a folder name."""
    name = ""
    if FILES["meta"] in files:
        meta = _json(files[FILES["meta"]], "tandem.json")
        if isinstance(meta, dict) and isinstance(meta.get("name"), str):
            name = meta["name"]
    # The same clean-up as bundle.js bundleFileName.
    clean = re.sub(r"-+", "-", re.sub(r'[/\\:*?"<>|\x00-\x1f]+', "-", name))
    clean = clean.strip(" .-\t\n")[:MAX_NAME].strip()
    return clean or DEFAULT_NAME


def _is_tandem_project_file(path):
    """Whether a folder's project.json is a Tandem project (another tool's project.json is not)."""
    if not path.is_file() or path.stat().st_size > MAX_BYTES:
        return False
    try:
        _check({FILES["project"]: path.read_bytes()})
    except ProjectError:
        return False
    return True


def prepare_save_folder(path):
    """The folder to save a project into: made when new; an existing one must be empty or a Tandem
    project folder, so a save never mixes a project into someone else's folder."""
    path = Path(path)
    if path.exists() and not path.is_dir():
        raise ProjectError(f"{path.name} is a file; choose a new name for the project folder.")
    if path.is_dir():
        others = [p.name for p in path.iterdir() if p.name not in IGNORABLE]
        if others and not _is_tandem_project_file(path / FILES["project"]):
            raise ProjectError(f"{path.name} already holds other files and is not a Tandem project folder; choose a new name.")
    else:
        path.mkdir()
    return path


def _made_digest(folder):
    """The SHA-256 of the folder's made.txt when it is the one Tandem last wrote there (#198 review rounds 15 and 16): a
    plain file whose SHA-256 is the one the folder's tandem.json records; else None. A made.txt from before PROV.1, one
    the person edited or wrote, or a link is the person's and is never replaced or removed. #198 review round 19: the
    file is read once, so the hash returned is the hash of the very bytes checked."""
    path = folder / MADE
    if path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_MADE:
        return None
    try:
        meta = json.loads(_read_plain(folder / FILES["meta"], folder.name, MAX_MADE))
        made = _read_plain(path, folder.name, MAX_MADE)
    except (ProjectError, ValueError):
        return None
    if not isinstance(meta, dict):
        return None
    digest = hashlib.sha256(made).hexdigest()
    return digest if any(isinstance(meta.get(key), str) and meta[key] == digest for key in (MADE_KEY, MADE_PENDING_KEY)) else None


def _is_tandem_made(folder):
    return _made_digest(folder) is not None


def _made_present(folder):
    return (folder / MADE).exists() or (folder / MADE).is_symlink()


def _write_file(folder, name, data):
    """Write one file beside its final name and move it into place."""
    tmp = folder / f".{name}.{secrets.token_hex(4)}.tmp"
    try:
        with open(tmp, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, folder / name)
    finally:
        tmp.unlink(missing_ok=True)


def _stage_file(folder, name, data):
    """Write data beside its final name and sync it; the temporary file's path."""
    tmp = folder / f".{name}.{secrets.token_hex(4)}.tmp"
    try:
        with open(tmp, "wb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
    except BaseException:
        tmp.unlink(missing_ok=True)
        raise
    return tmp


def _digest_of(path, folder):
    try:
        return hashlib.sha256(_read_plain(path, folder.name, MAX_MADE)).hexdigest()
    except ProjectError:
        return None


def _libc():
    import ctypes
    import ctypes.util

    return ctypes.CDLL(ctypes.util.find_library("c") or None, use_errno=True)


def _rename_noreplace(source, target):
    """os.rename that fails with FileExistsError rather than replace a file at target, in one step (#198 review round
    21): renamex_np(RENAME_EXCL) on macOS, renameat2(RENAME_NOREPLACE) on Linux. OSError(ENOTSUP) where the system or
    the file system has no such call."""
    import ctypes
    import sys

    src, dst = os.fsencode(source), os.fsencode(target)
    try:
        libc = _libc()
        if sys.platform == "darwin":
            result = libc.renamex_np(src, dst, ctypes.c_uint(0x4))
        else:
            result = libc.renameat2(ctypes.c_int(-100), src, ctypes.c_int(-100), dst, ctypes.c_uint(1))
    except (AttributeError, OSError):
        raise OSError(errno.ENOTSUP, "no rename without replace", str(target)) from None
    if result != 0:
        code = ctypes.get_errno()
        if code in (errno.EINVAL, errno.ENOSYS, getattr(errno, "ENOTSUP", 45), getattr(errno, "EOPNOTSUPP", 95)):
            raise OSError(errno.ENOTSUP, "no rename without replace", str(target))
        raise OSError(code, os.strerror(code), str(target))


def _write_all(fd, data, progress=None):
    """os.write until every byte is written (#198 review round 22: a short write is not the whole file). Round 24: each
    count written is appended to `progress`, so a caller knows exactly which bytes are its own when the write fails."""
    view = memoryview(data)
    while view:
        count = os.write(fd, view)
        if count <= 0:
            raise OSError(errno.EIO, "nothing written")
        if progress is not None:
            progress.append(count)
        view = view[count:]


def _same_file(fd, path):
    try:
        mine, there = os.fstat(fd), os.lstat(path)
    except OSError:
        return False
    return (mine.st_dev, mine.st_ino) == (there.st_dev, there.st_ino)


def _unlink_own(folder, path, fd):
    """Unlink the file at path only while it is the file open as fd (#198 review round 25): it is first moved to a
    private name of its own (`.made.txt.<hex>.drop`) and unlinked there only if that is still fd's file; anything else
    moved (a file put at path meanwhile) goes back to path, and when that fails stays under the private name, never
    deleted. Whether fd's file was unlinked."""
    drop = folder / f".{MADE}.{secrets.token_hex(8)}.drop"
    try:
        try:
            _rename_noreplace(path, drop)
        except OSError as error:
            if error.errno != errno.ENOTSUP:
                raise
            os.rename(path, drop)
    except FileNotFoundError:
        return False
    if _same_file(fd, drop):
        os.unlink(drop)
        return True
    try:
        if _link_or_move(drop, path, keep_inode=True):
            os.unlink(drop)
    except OSError:
        pass
    return False


def _copy_new(source, target):
    """Write source's bytes into a new file at target, created with O_EXCL, so a file there is never replaced. #198
    review round 22: every byte is written before it counts; when the copy fails, whatever is at target then is moved
    aside in one step, and anything else (a file an editor put there meanwhile) is put back, or kept as
    made-kept-<hex>.txt, never deleted. Round 23: the file this copy made is dropped through `_retire_aside`, which
    unlinks it only while it holds nothing but Tandem's own bytes (a part of them, when the write stopped short), so an
    editor's in-place write to it is kept. Round 24: Tandem's bytes are exactly the ones this copy wrote (every byte once
    the write returned), so an editor's truncation to a first part of them is kept too."""
    data = Path(source).read_bytes()
    target = Path(target)
    fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o644)
    progress = []
    try:
        _write_all(fd, data, progress)
        os.fsync(fd)
    except BaseException:
        aside = target.with_name(f".{target.name}.{secrets.token_hex(4)}.unmade")
        try:
            os.rename(target, aside)
        except OSError:
            aside = None
        try:
            if aside is not None:
                if _same_file(fd, aside):
                    mine = data[: sum(progress)]
                    _retire_aside(target.parent, aside, lambda got: got == mine)
                else:
                    _put_back(aside, target)
        finally:
            os.close(fd)
        raise
    os.close(fd)


def _link_or_move(source, target, keep_inode=False):
    """Put source at target without ever replacing a file there; FileExistsError when one is there. A hard link where
    the file system has them (source stays; True); else a move without replace (#198 review round 21: never a check
    and then a plain rename; False); else, for Tandem's own staged bytes, a copy into a file created with O_EXCL
    (True). With keep_inode (a person's file, which an editor may hold open) there is no copy: OSError(ENOTSUP)."""
    try:
        os.link(source, target, follow_symlinks=False)
        return True
    except FileExistsError:
        raise
    except OSError:
        pass
    try:
        _rename_noreplace(source, target)
        return False
    except FileExistsError:
        raise
    except OSError as error:
        if error.errno != errno.ENOTSUP or keep_inode:
            raise
    _copy_new(source, target)
    return True


def _keep_name(folder):
    """A free made-kept-<hex>.txt name in the folder."""
    while True:
        path = folder / f"made-kept-{secrets.token_hex(4)}.txt"
        if not (path.exists() or path.is_symlink()):
            return path


def _put_back(aside, target):
    """Put a moved-aside file back at target, or keep it as made-kept-<hex>.txt when that fails; it is never deleted,
    and it stays the same file (an editor's open handle still reaches it)."""
    try:
        linked = _link_or_move(aside, target, keep_inode=True)
    except OSError:
        os.rename(aside, _keep_name(Path(target).parent))
        return
    if linked:
        aside.unlink(missing_ok=True)


def _keep_aside(folder, aside):
    """Put a moved-aside made.txt back, or keep it as made-kept-<hex>.txt when that fails."""
    _put_back(aside, folder / MADE)


def _clone_fd(fd, folder, name):
    """A copy-on-write clone of the open file fd at folder/name (macOS fclonefileat: on APFS it shares the file's
    blocks, so it needs no free space for the bytes, and it works on a file already unlinked). OSError(ENOTSUP) where
    the system or the file system cannot clone."""
    import ctypes
    import sys

    if sys.platform != "darwin":
        raise OSError(errno.ENOTSUP, "no clone of an open file", str(folder / name))
    try:
        clone = _libc().fclonefileat
    except (AttributeError, OSError):
        raise OSError(errno.ENOTSUP, "no clone of an open file", str(folder / name)) from None
    dirfd = os.open(folder, os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
    try:
        if clone(ctypes.c_int(fd), ctypes.c_int(dirfd), os.fsencode(name), ctypes.c_uint(0)) != 0:
            code = ctypes.get_errno()
            if code in (errno.EXDEV, errno.ENOSYS, getattr(errno, "ENOTSUP", 45), getattr(errno, "EOPNOTSUPP", 95)):
                raise OSError(errno.ENOTSUP, "no clone of an open file", str(folder / name))
            raise OSError(code, os.strerror(code), str(folder / name))
    finally:
        os.close(dirfd)


def _can_clone(folder, fd):
    """Whether the open file fd can be cloned in folder right now (#198 review round 25): a probe clone is made under a
    hidden name and removed again (`_unlink_own`). Tandem unlinks the last name of its old credits only when it can,
    since then any edit read after the unlink is kept whole, at any size, with no free space."""
    probe = folder / f".{MADE}.{secrets.token_hex(4)}.probe"
    try:
        _clone_fd(fd, folder, probe.name)
    except OSError:
        return False
    try:
        cloned = os.open(probe, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    except OSError:
        return True
    try:
        _unlink_own(folder, probe, cloned)
    finally:
        os.close(cloned)
    return True


RESERVE = re.compile(r"^\.made\.txt\.[0-9a-f]{8}\.reserve$")


def _folder_meta(folder):
    """The folder's tandem.json as a dict, or None when it is missing, unreadable or not an object."""
    try:
        meta = json.loads(_read_plain(folder / FILES["meta"], folder.name, MAX_MADE))
    except (ProjectError, ValueError, OSError):
        return None
    return meta if isinstance(meta, dict) else None


def _record_reserve(folder, path, fd):
    """Add a reserve Tandem just made to the folder's tandem.json (#198 review round 25), by name and file identity, so
    a later save can tell it from any other file under such a name. Skipped when there is no readable tandem.json or it
    cannot be written: an unrecorded reserve is never removed by a later save, only by the save that made it."""
    meta = _folder_meta(folder)
    if meta is None:
        return
    info = os.fstat(fd)
    recorded = meta.get(MADE_RESERVES_KEY)
    recorded = [entry for entry in recorded if isinstance(entry, dict)] if isinstance(recorded, list) else []
    meta[MADE_RESERVES_KEY] = [*recorded, {"name": path.name, "dev": info.st_dev, "ino": info.st_ino}][-64:]
    try:
        _write_file(folder, FILES["meta"], json.dumps(meta, indent=2).encode())
    except OSError:
        pass


def _reserve(folder):
    """A hidden file holding MAX_MADE bytes of the volume's space (#198 review round 23), made before Tandem unlinks its
    own old credits, so an edit read back after the unlink can be written into blocks already the file's. It only ever
    holds zeros under this name: it is renamed to made-kept-<hex>.txt before anything is written into it. Round 24: it
    is returned open, with an exclusive lock held for as long as it is in use, so another save never takes it for a
    leftover (`_drop_reserves`)."""
    import fcntl

    path = folder / f".{MADE}.{secrets.token_hex(4)}.reserve"
    fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o644)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if hasattr(os, "posix_fallocate"):
            os.posix_fallocate(fd, 0, MAX_MADE)
        else:
            _write_all(fd, bytes(MAX_MADE))
    except BaseException:
        try:
            _unlink_own(folder, path, fd)
        finally:
            os.close(fd)
        raise
    _record_reserve(folder, path, fd)
    return path, fd


def _drop_reserves(folder):
    """Remove reserves a save that stopped part way left behind. #198 review round 24: only a file Tandem can show is
    one: a plain file of exactly MAX_MADE bytes holding nothing but zeros, not locked by a save still using it. Round
    25: and only one tandem.json records as a reserve Tandem made, the same file (device and inode) under that name,
    removed through `_unlink_own`, so a file put there in its place is never unlinked. Anything else is left alone."""
    import fcntl

    meta = _folder_meta(folder)
    recorded = meta.get(MADE_RESERVES_KEY) if meta is not None else None
    if not isinstance(recorded, list):
        return
    for entry in recorded:
        if not isinstance(entry, dict):
            continue
        name, dev, ino = entry.get("name"), entry.get("dev"), entry.get("ino")
        if not (isinstance(name, str) and RESERVE.match(name) and type(dev) is int and type(ino) is int):
            continue
        path = folder / name
        try:
            fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | os.O_NONBLOCK)
        except OSError:
            continue
        try:
            info = os.fstat(fd)
            if (info.st_dev, info.st_ino) != (dev, ino) or not stat.S_ISREG(info.st_mode) or info.st_size != MAX_MADE:
                continue
            try:
                fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError:
                continue
            if _read_fd(fd).count(0) != MAX_MADE:
                continue
            _unlink_own(folder, path, fd)
        finally:
            os.close(fd)


def _keep_unlinked(folder, fd, data, reserve, out):
    """Keep the bytes of an unlinked file Tandem still holds open (an editor wrote to it): a clone of the file itself
    where the volume can clone (no free space needed, and writes up to the clone are in it). Round 23: when the clone
    fails for any reason, or cannot be synced, `data` goes into the reserve made before the unlink, renamed first to
    made-kept-<hex>.txt, so a failed write or sync leaves the file there rather than deleting it; the error goes on."""
    failure = None
    keep = _keep_name(folder)
    try:
        _clone_fd(fd, folder, keep.name)
    except OSError as error:
        failure = error
    else:
        try:
            kept = os.open(keep, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
            try:
                os.fsync(kept)
            finally:
                os.close(kept)
            return False
        except OSError as error:
            failure = error
    keep = _keep_name(folder)
    os.rename(reserve, keep)
    view, offset = memoryview(data), 0
    while offset < len(view):
        count = os.pwrite(out, view[offset:], offset)
        if count <= 0:
            raise OSError(errno.EIO, "nothing written")
        offset += count
    os.ftruncate(out, len(data))
    os.fsync(out)
    if failure is not None and failure.errno != errno.ENOTSUP:
        raise failure
    return True


def _read_fd(fd):
    chunks, offset = [], 0
    while chunk := os.pread(fd, 1 << 16, offset):
        chunks.append(chunk)
        offset += len(chunk)
    return b"".join(chunks)


def _retire_aside(folder, aside, ours):
    """Drop a moved-aside made.txt that holds only Tandem's own bytes: `ours` is their SHA-256, or a test that, given
    the bytes, says whether they are Tandem's.
    #198 review round 20: bytes an editor wrote meanwhile through a handle it already held are kept. Round 21: the file
    is read through an open handle while it still has its name; changed bytes keep the file itself, renamed to
    made-kept-<hex>.txt (no copy, so a full disk cannot lose them). Only bytes still Tandem's are unlinked, and the
    handle is read once more after that: a write that lands in that instant is kept as made-kept-<hex>.txt, a clone of
    the unlinked file through the handle still open (APFS: no free space needed). Round 23: where there is no clone, or
    it fails, the bytes go into a reserve made before the unlink, so they need no new space; when no reserve can be made
    the file is not unlinked but kept by name. Round 24: before the unlink the file gets a second, hidden name (a hard
    link, `.made.txt.<hex>.hold`), and the read after the unlink is made while that name still holds it: a change read
    there keeps the held file itself, renamed to made-kept-<hex>.txt, every byte with no copy, so an edit of any size on
    a full disk is kept. Only when that read finds Tandem's bytes is the hold unlinked, and read once more; the clone or
    the reserve is only for a write landing in that last instant. On a volume without hard links nothing is unlinked:
    Tandem's old credits stay under their hidden `.aside` name. (Writes after the last read go to a file no longer in
    the folder, as for any file deleted while another program has it open.) Round 25: the hold, the last name, is
    unlinked only where a probe clone of the file just worked (`_can_clone`), so an edit landing in that last instant is
    kept whole by a clone; elsewhere (a volume that cannot clone) Tandem's old credits stay under the hidden `.hold`
    name, one such file for each save that replaced them, and the reserve is only for a clone failing after its probe
    worked (then an edit over MAX_MADE in that instant keeps its first MAX_MADE bytes and the error is raised). Every
    unlink here is of the file Tandem holds open (`_unlink_own`), never of a file put at its name meanwhile."""
    if isinstance(ours, str):
        expected = ours
        ours = lambda got: hashlib.sha256(got).hexdigest() == expected  # noqa: E731
    fd = os.open(aside, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        if not ours(_read_fd(fd)):
            os.rename(aside, _keep_name(folder))
            return
        try:
            reserve, out = _reserve(folder)
        except OSError:
            os.rename(aside, _keep_name(folder))
            return
        try:
            hold = folder / f".{MADE}.{secrets.token_hex(4)}.hold"
            try:
                os.link(aside, hold, follow_symlinks=False)
            except OSError:
                return
            _unlink_own(folder, aside, fd)
            if not ours(_read_fd(fd)):
                os.rename(hold, _keep_name(folder))
                return
            if not _can_clone(folder, fd):
                return
            if not _unlink_own(folder, hold, fd):
                return
            data = _read_fd(fd)
            if not ours(data) and _keep_unlinked(folder, fd, data, reserve, out):
                reserve = None
        finally:
            try:
                if reserve is not None:
                    _unlink_own(folder, reserve, out)
            finally:
                os.close(out)
    finally:
        os.close(fd)


def _swap_made(folder, expected, data):
    """Put data in place of made.txt (None removes it) only while made.txt is what Tandem checked: the bytes whose hash
    is `expected`, or no file when `expected` is None. #198 review round 19: the new file is staged first; then made.txt
    is moved aside in one step and the bytes moved are checked, and the new file is linked in, which never replaces a
    file put there meanwhile. A made.txt that changed is put back, or kept beside it as made-kept-<hex>.txt when that
    fails; round 20: Tandem's own moved-aside file is read once more as it is dropped (`_retire_aside`), and a failure
    part way puts it back. Round 21: no step replaces a file by name (`_link_or_move`). Whether the change was made."""
    path = folder / MADE
    tmp = _stage_file(folder, MADE, data) if data is not None else None
    aside = None
    try:
        if expected is not None:
            aside = folder / f".{MADE}.{secrets.token_hex(4)}.aside"
            try:
                os.rename(path, aside)
            except FileNotFoundError:
                aside = None
                return False
            if aside.is_symlink() or _digest_of(aside, folder) != expected:
                moved, aside = aside, None
                _keep_aside(folder, moved)
                return False
        changed = True
        if tmp is not None:
            try:
                _link_or_move(tmp, path)
            except FileExistsError:
                changed = False
        if aside is not None:
            moved, aside = aside, None
            _retire_aside(folder, moved, expected)
        return changed
    except BaseException:
        if aside is not None:
            _keep_aside(folder, aside)
        raise
    finally:
        if tmp is not None:
            tmp.unlink(missing_ok=True)


def _record_pending_made(folder, files, current, digest):
    """Record in the folder's tandem.json the hash of the made.txt about to be written beside the hash of the one there
    now (`current`, None when there is none), so Tandem still knows the file as its own if the save stops before the
    new tandem.json is in place."""
    meta = None
    try:
        meta = json.loads(_read_plain(folder / FILES["meta"], folder.name, MAX_MADE))
    except (ProjectError, ValueError):
        meta = None
    if not isinstance(meta, dict):
        meta = json.loads(_meta(files, folder.name))
    meta.pop(MADE_KEY, None)
    if current:
        meta[MADE_KEY] = current
    meta[MADE_PENDING_KEY] = digest
    _write_file(folder, FILES["meta"], json.dumps(meta, indent=2).encode())


def write_folder(folder, files):
    """Write a project's files into its folder. Each file is written beside its final name and moved
    into place, recordings first and the project last; Tandem's files the project no longer has (a
    tuned take that was dropped) are removed, and every other file in the folder is left alone."""
    folder = Path(folder)
    files = dict(files)
    made = files.pop(MADE, None)
    _drop_reserves(folder)
    order = _recordings(files) + [FILES["project"], FILES["meta"]]
    # #198 review round 8: a folder where one of Tandem's files goes (written or removed) stops the save before the
    # first file is written, so the folder never holds the new recordings beside the old project.json.
    for name in dict.fromkeys([*order, *RECORDINGS, MADE]):
        if (folder / name).is_dir() and not (folder / name).is_symlink():
            raise ProjectError(f"{name} in {folder.name} is a folder, not a file; move it out of the project folder and save again.")
    # A made.txt Tandem did not write (a folder saved before PROV.1 with the person's own notes under that name) stops
    # the save before anything is written, so it is never replaced; a save without made.txt leaves it alone.
    if made is not None and _made_present(folder) and not _is_tandem_made(folder):
        raise ProjectError(f"{MADE} in {folder.name} was not written by Tandem; move it out of the project folder and save again.")
    written = None
    for name in order:
        if name == FILES["meta"]:
            # #198 review round 17: made.txt is checked again where it is replaced or removed, after the recordings,
            # so a made.txt the person changed or put there while the save ran is kept as it is.
            present = _made_present(folder)
            current = _made_digest(folder) if present else None
            if made is not None and (not present or current):
                digest = hashlib.sha256(made).hexdigest()
                if digest == current:
                    # #198 review round 25: the credits are already these bytes; nothing is moved or unlinked.
                    written = digest
                else:
                    _record_pending_made(folder, files, current, digest)
                    if _swap_made(folder, current, made):
                        written = digest
            elif made is None and current:
                _swap_made(folder, current, None)
            _write_file(folder, name, _meta(files, folder.name, written))
        else:
            _write_file(folder, name, files[name])
    for name in RECORDINGS:
        if name not in files:
            (folder / name).unlink(missing_ok=True)
    # A layer or take the project no longer has: its recording goes too. Only plain files named like one.
    for path in folder.iterdir():
        if _extra(path.name) and path.name not in files and path.is_file() and not path.is_symlink():
            path.unlink()


def _read_plain(path, folder_name, limit):
    """A plain file's bytes, opened without following a link (#64: a link swapped in after the check
    above is refused too) and checked on the open descriptor; O_NONBLOCK so a FIFO does not hang."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise ProjectError(f"{path.name} in {folder_name} is a link, not a file; put the file itself in the folder.") from None
        raise ProjectError(f"{path.name} in {folder_name} could not be read: {exc.strerror}.") from None
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise ProjectError(f"{path.name} in {folder_name} is not a file.")
        if info.st_size > limit:
            raise ProjectError("The project is too large to open.")
    except BaseException:
        os.close(fd)
        raise
    with os.fdopen(fd, "rb") as f:
        data = f.read(limit + 1)
    if len(data) > limit:
        raise ProjectError("The project is too large to open.")
    return data


def read_folder(folder):
    """A project folder's files, checked as a project, with tandem.json naming it after the folder."""
    folder = Path(folder)
    if not folder.is_dir():
        raise ProjectError(f"{folder.name} is not a folder.")
    files = {}
    total = 0
    layers = sorted(p.name for p in folder.iterdir() if _extra(p.name))
    for name in sorted(NAMES) + layers:
        path = folder / name
        # Only plain files in the folder are read: a link could point anywhere on the Mac (#61).
        if path.is_symlink():
            raise ProjectError(f"{name} in {folder.name} is a link, not a file; put the file itself in the folder.")
        if not path.exists():
            # An iCloud Drive file not downloaded to this Mac is a placeholder named .<name>.icloud.
            if (folder / f".{name}.icloud").exists():
                raise ProjectError(f"{name} is still in iCloud and not on this Mac yet; download the folder in Finder, then open it again.")
            continue
        files[name] = _read_plain(path, folder.name, MAX_BYTES - total)
        total += len(files[name])
    if FILES["project"] not in files:
        raise ProjectError(f"{folder.name} has no project.json, so it is not a Tandem project folder.")
    _check(files)
    files[FILES["meta"]] = _meta(files, folder.name)
    return files


def bundle_from_files(files):
    """A Tandem file (stored zip, as bundle.js writes it) of a project's files."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:
        for name in [FILES["meta"], FILES["project"], *_recordings(files)]:
            if name in files:
                z.writestr(name, files[name])
    return out.getvalue()


class WindowDialogs:
    """The native dialogs of the launcher's pywebview window. `window` is set once the window exists;
    the kinds are pywebview's FileDialog.SAVE and FileDialog.FOLDER. pywebview runs the panel on the
    main thread and waits for it, so these are called from a worker thread."""

    def __init__(self, save_kind, folder_kind):
        self.save_kind, self.folder_kind, self.window = save_kind, folder_kind, None

    def _window(self):
        if self.window is None:
            raise ProjectError("The Tandem window is not open yet.")
        return self.window

    def choose_save(self, directory, name):
        answer = self._window().create_file_dialog(self.save_kind, directory=directory, save_filename=name)
        if isinstance(answer, (tuple, list)):
            answer = answer[0] if answer else None
        return answer or None

    def choose_folder(self, directory):
        answer = self._window().create_file_dialog(self.folder_kind, directory=directory)
        if isinstance(answer, (tuple, list)):
            answer = answer[0] if answer else None
        return answer or None


SAVE_PATH = "/api/desktop/project/save"
OPEN_PATH = "/api/desktop/project/open"


class ProjectFolders:
    """ASGI app for the two folder routes; guarded_app calls it for /api/desktop/ requests that passed
    its checks. One dialog at a time; the next dialog starts in the folder around the last project."""

    def __init__(self, dialogs):
        self.dialogs = dialogs
        self.last = None
        self._busy = threading.Lock()

    def _start_dir(self):
        return str(self.last.parent) if self.last is not None else ""

    def _save(self, data):
        files = files_from_bundle(data)
        chosen = self.dialogs.choose_save(self._start_dir(), suggested_name(files))
        if not chosen:
            return None
        folder = prepare_save_folder(chosen)
        write_folder(folder, files)
        self.last = folder
        return {"folder": folder.name, "path": str(folder)}

    def _open(self):
        chosen = self.dialogs.choose_folder(self._start_dir())
        if not chosen:
            return None
        files = read_folder(chosen)
        self.last = Path(chosen)
        return bundle_from_files(files)

    async def __call__(self, scope, receive, send):
        path, method = scope.get("path", ""), scope.get("method", "")
        if path not in (SAVE_PATH, OPEN_PATH):
            return await _reply(send, 404, b"Not found")
        if method != "POST":
            return await _reply(send, 405, b"Use POST")
        try:
            body = await _read_body(scope, receive)
        except ProjectError as exc:
            return await _reply(send, 413, str(exc).encode())
        if not self._busy.acquire(blocking=False):
            return await _reply(send, 409, b"A file dialog is already open in Tandem; finish it first.")
        try:
            if path == SAVE_PATH:
                result = await anyio.to_thread.run_sync(self._save, body)
                if result is None:
                    return await _reply(send, 204, b"")
                return await _reply(send, 200, json.dumps(result).encode(), b"application/json")
            result = await anyio.to_thread.run_sync(self._open)
            if result is None:
                return await _reply(send, 204, b"")
            return await _reply(send, 200, result, b"application/zip")
        except ProjectError as exc:
            return await _reply(send, 400, str(exc).encode())
        except OSError as exc:
            what = "save the project folder" if path == SAVE_PATH else "read the project folder"
            return await _reply(send, 500, f"Could not {what}: {exc.strerror or exc}".encode())
        finally:
            self._busy.release()


async def _read_body(scope, receive):
    declared = [v for k, v in scope.get("headers", []) if k == b"content-length"]
    if declared and declared[0].isdigit() and int(declared[0]) > MAX_BYTES:
        raise ProjectError("The project is too large to save.")
    parts, size = [], 0
    while True:
        message = await receive()
        if message["type"] == "http.disconnect":
            break
        chunk = message.get("body", b"")
        size += len(chunk)
        if size > MAX_BYTES:
            raise ProjectError("The project is too large to save.")
        parts.append(chunk)
        if not message.get("more_body"):
            break
    return b"".join(parts)


async def _reply(send, status, body, content_type=b"text/plain; charset=utf-8"):
    headers = [] if status == 204 else [(b"content-type", content_type), (b"content-length", str(len(body)).encode())]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": b"" if status == 204 else body})
