"""DESK.3: projects as folders on disk in the Mac app.

A project folder holds exactly the files of a Tandem file (bundle.js, MOB.3), unzipped:

    tandem.json   {"format":"tandem-bundle","version":1,"name","savedAt"}; the name is the folder's
    project.json  the portable project, as Save project writes it; never any audio
    original.wav  the recording; polished.wav and tuned.wav when the studio made them; vocal.wav and
                  accompaniment.wav when it was separated (SEP.1); band.wav when a band was generated (GEN.2);
                  timbre.wav when the voice was played as an instrument (TIMBRE.1)
                  harmony-voice-sung.wav when the take was sung on the harmony voice (HARM.3)
    conversation.json the song's chat turns and session notes, when it has any (JAM.1)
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
import contextvars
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
         "voice2_sung": "harmony-voice-sung.wav", "conversation": "conversation.json"}
RECORDINGS = ("original.wav", "polished.wav", "tuned.wav", "vocal.wav", "accompaniment.wav", "band.wav", "timbre.wav",
              "harmony-voice-sung.wav")
# PROV.1: who made each part, for people and other apps; the studio writes it with every save and never reads it.
# JAM.1: the song's chat turns and session notes (conversation.js), written when the song has any and read back;
# at most conversation.js MAX_CONVERSATION_BYTES.
CONVERSATION = FILES["conversation"]
MAX_CONVERSATION = 1024 * 1024
MADE = "made.txt"
MAX_MADE = 64 * 1024
# #198 review round 16: a made.txt is Tandem's own, which a save replaces or removes, only when the folder's tandem.json
# names its SHA-256 under this key, which write_folder records when it writes made.txt.
MADE_KEY = "made"
# #198 review round 17: the hash of a made.txt Tandem is about to write, recorded before it is written, so a save
# interrupted between made.txt and tandem.json can be retried.
MADE_PENDING_KEY = "madePending"
# #214 review round 5: a folder's tandem.json says Tandem saved a conversation.json beside the project, so a
# conversation.json still in iCloud is asked for only then; a placeholder of the person's own file is left alone.
CONVERSATION_KEY = "conversation"
# #214 review round 13: with it, the SHA-256 of the project.json the conversation was saved with. A folder opens with its
# conversation.json only beside that project, so a save stopped (the process killed) between the conversation and the
# project never opens the old project with the new song's conversation.
CONVERSATION_PROJECT_KEY = "conversation_project"
# and the SHA-256 of the conversation.json itself, so a save stopped that way can still open the old project with its own
# conversation, found by that hash where the save moved it aside. Round 14: checked on open too, so a stale copy put back
# beside a project with the same bytes is not read (`_bound_conversation`).
CONVERSATION_SHA_KEY = "conversation_sha"
# #214 review round 14: {"project": SHA-256, "sha": SHA-256 or null}, the pair a save is about to write, recorded before
# it moves the conversation (a removal too). The keys above stay what the folder opened with until the save's last
# tandem.json write, which drops this one. A save that stops leaves it, and the folder opens as either song with its own.
CONVERSATION_PENDING_KEY = "conversation_pending"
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
    if CONVERSATION in files:
        if len(files[CONVERSATION]) > MAX_CONVERSATION:
            raise ProjectError(f"{CONVERSATION} is too large.")
        talk = _json(files[CONVERSATION], CONVERSATION)
        if not isinstance(talk, dict) or talk.get("format", "tandem-conversation") != "tandem-conversation":
            raise ProjectError(f"{CONVERSATION} is not a Tandem conversation.")
    return files


def _flags_conversation(meta):
    """#214 review round 10: whether tandem.json's bytes say the file holds the song's conversation.json. Round 14: or that
    a save was writing one (`CONVERSATION_PENDING_KEY`), as bundle.js readBundle reads it."""
    if meta is None:
        return False
    try:
        meta = json.loads(meta.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return False
    return isinstance(meta, dict) and (meta.get(CONVERSATION_KEY) is True or bool(meta.get(CONVERSATION_PENDING_KEY)))


def _bound_conversation(meta, project, find, asides=True):
    """#214 review round 14: the conversation tandem.json binds to the project.json whose SHA-256 is `project`, the one rule
    of the folder reader, a Tandem file the studio sends (`files_from_bundle`) and bundle.js readBundle. `find(sha)` gives
    the bytes of a Tandem conversation with that SHA-256 (conversation.json, or in a folder the copy a save moved aside),
    or with None, conversation.json when it is one; else None.
    - `"conversation": true` without `conversation_project` (bundle.js writeBundle) is conversation.json, unbound.
    - The committed binding for this project: its conversation, found by its SHA-256, or none when it has none.
    - Else (or when its conversation is nowhere) the pending binding for this project: its conversation, or none.
    - Else none.
    Round 15: with no committed binding (the first save into a folder), the pending one. And `asides` False (a Tandem
    file: the copies a save moved aside are not in it): when the committed binding is for this project but its
    conversation is not in the file, the file cannot say which pair was committed, so none."""
    if not isinstance(meta, dict):
        return None
    flagged = meta.get(CONVERSATION_KEY) is True
    bound = meta.get(CONVERSATION_PROJECT_KEY)
    if not isinstance(bound, str) and flagged:
        return find(None)
    if bound == project:
        if not flagged:
            return None
        want = meta.get(CONVERSATION_SHA_KEY)
        got = find(want) if isinstance(want, str) else None
        if got is not None or not asides:
            return got
    pending = meta.get(CONVERSATION_PENDING_KEY)
    if isinstance(pending, dict) and pending.get("project") == project and isinstance(pending.get("sha"), str):
        return find(pending["sha"])
    return None


def _finder(first, others=()):
    """`find` for `_bound_conversation` over conversation.json's bytes (`first`, or None) and then `others`, an iterable
    of callables each giving a candidate's bytes (or raising ProjectError)."""
    def find(want):
        if want is None:
            return first if first is not None and _tandem_conversation(first) else None
        for get in [lambda: first, *others]:
            try:
                data = get()
            except ProjectError:
                continue
            if data is not None and _sha256(data) == want and _tandem_conversation(data):
                return data
        return None
    return find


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
    # #214 review round 10: conversation.json is the song's only when tandem.json says so (`CONVERSATION_KEY`), as
    # bundle.js readBundle and the folder reader hold: without the flag it is left out, never saved.
    if CONVERSATION in files and not _flags_conversation(files.get(FILES["meta"])):
        del files[CONVERSATION]
    # #214 review round 8: a conversation.json that does not name its format is not the song's (a legacy folder's own
    # file zipped with it), in a Tandem file as in a folder (`_tandem_conversation`): it is left out, never saved.
    talk = files.get(CONVERSATION)
    if talk is not None and len(talk) <= MAX_CONVERSATION and not _tandem_conversation(talk):
        try:
            unmarked = json.loads(talk.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            unmarked = None
        if isinstance(unmarked, dict) and "format" not in unmarked:
            del files[CONVERSATION]
    # #214 review round 14: a project folder zipped as it is carries tandem.json's binding; a conversation.json bound to
    # another project.json (or other bytes) is left out, as the folder reader holds (`_bound_conversation`).
    if CONVERSATION in files and FILES["project"] in files and _tandem_conversation(files[CONVERSATION]):
        try:
            meta = json.loads(files[FILES["meta"]].decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            meta = None
        if _bound_conversation(meta, _sha256(files[FILES["project"]]), _finder(files[CONVERSATION]), asides=False) is None:
            del files[CONVERSATION]
    return _check(files)


def _meta(files, name, made=None, talk=False, project=None, talk_sha=None):
    """tandem.json naming the project after its folder, keeping the time it was saved; in a folder, `made` is the
    SHA-256 of the made.txt written beside it, and `talk` (#214 review round 5) says Tandem wrote a conversation.json
    beside it (`CONVERSATION_KEY`), for the project.json whose SHA-256 is `project`, its own SHA-256 `talk_sha` (round 13)."""
    saved_at = None
    if FILES["meta"] in files:
        old = _json(files[FILES["meta"]], "tandem.json")
        if isinstance(old, dict) and isinstance(old.get("savedAt"), (int, float)) and not isinstance(old.get("savedAt"), bool):
            saved_at = old["savedAt"]
    meta = {"format": "tandem-bundle", "version": 1, "name": name[:MAX_NAME], "savedAt": saved_at}
    if made:
        meta[MADE_KEY] = made
    if talk:
        meta[CONVERSATION_KEY] = True
        if project:
            meta[CONVERSATION_PROJECT_KEY] = project
        if talk_sha:
            meta[CONVERSATION_SHA_KEY] = talk_sha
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


def _conversation_present(folder):
    return (folder / CONVERSATION).exists() or (folder / CONVERSATION).is_symlink()


def _tandem_conversation(data):
    """#214 review round 1: conversation.json's bytes are Tandem's own only when they are a Tandem conversation naming its
    format, as conversation.js conversationJson always writes it, within what it writes. A folder saved before JAM.1 can
    hold the person's own file under that name. Round 2: saving (replace or remove) and opening use this one rule."""
    if len(data) > MAX_CONVERSATION:
        return False
    try:
        talk = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return False
    return isinstance(talk, dict) and talk.get("format") == "tandem-conversation"


def _conversation_bytes(folder):
    """The folder's conversation.json when it is a plain file of Tandem's own; else None."""
    return _plain_conversation(folder)


def _plain_conversation(folder):
    path = folder / CONVERSATION
    if path.is_symlink() or not path.is_file():
        return None
    try:
        data = _read_plain(path, folder.name, MAX_CONVERSATION)
    except ProjectError:
        return None
    return data if _tandem_conversation(data) else None


def _conversation_digest(folder):
    """The SHA-256 of the folder's conversation.json when it is a plain file of Tandem's own; else None."""
    data = _conversation_bytes(folder)
    return None if data is None else _sha256(data)


def _is_tandem_conversation(folder):
    return _conversation_digest(folder) is not None


def _new_tmp(folder, name):
    """Create a temporary file beside `name` that did not exist before: (path, open descriptor, read and write).

    Round 28: the file is created exclusively, so a file already at the chosen name (an editor's copy, another save's
    staging file) is never truncated or later removed; a taken name is passed over for a fresh one."""
    flags = os.O_RDWR | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    while True:
        tmp = folder / f".{name}.{secrets.token_hex(4)}.tmp"
        try:
            fd = os.open(tmp, flags, 0o644)
        except FileExistsError:
            continue
        return tmp, fd


class _Staged(type(Path())):
    """A staged file's path that keeps the open descriptor of the file Tandem wrote there (`fd`) and the bytes it
    wrote (`data`). #198 review round 29: whatever a sync or editor puts at the staging name meanwhile is never
    published as Tandem's, and the staging name is removed only while it still names Tandem's file."""

    fd = None
    data = None


def _staged_is_ours(staged, path=None):
    """Whether `path` (the staging name when None) names the file Tandem staged, holding exactly the staged bytes."""
    return _same_file(staged.fd, staged if path is None else path) and _read_fd(staged.fd) == staged.data


def _drop_staged(staged):
    """Remove the staging name only while it still names Tandem's file (a file put there meanwhile stays), and close
    the descriptor."""
    try:
        if _staged_is_ours(staged):
            staged.unlink(missing_ok=True)
    finally:
        os.close(staged.fd)


def _changed_while_saved(folder, name):
    return ProjectError(f"{name} in {folder.name} was changed by another app while Tandem saved it; save again.")


# #214 review round 17: the files a `write_folder` call put in place, by name, so a failed first save takes back only
# those (`_undo_first_save`), never a file that arrived at one of Tandem's names meanwhile. Round 18: each as an open
# descriptor of the file, held until the save ends, so its inode cannot be given to a file put there meanwhile (Linux
# reuses a freed inode at once); `write_folder` closes them.
_PUBLISHED = contextvars.ContextVar("tandem_published", default=None)


def _write_file(folder, name, data):
    """Write one file beside its final name and move it into place. #198 review round 29: only while the staging name
    still holds the file Tandem wrote; a file put there meanwhile stops the save and is left as it is."""
    tmp = _stage_file(folder, name, data)
    held = None
    try:
        published = _PUBLISHED.get()
        if published is not None:
            # #214 review round 19: the descriptor the rollback needs is taken before the file is put in place, so a
            # save that cannot take one (no spare descriptor) stops with nothing published.
            held = os.dup(tmp.fd)
        if not _staged_is_ours(tmp):
            raise _changed_while_saved(folder, name)
        backup = None
        backup_identity = None
        backup_data = None
        if name == FILES["project"] and (folder / name).is_file() and not (folder / name).is_symlink():
            backup_data = _read_plain(folder / name, folder.name, MAX_BYTES)
            backup = _hidden(folder, "project-backup", name=name)()
            _copy_new(folder / name, backup)
            info = os.lstat(backup)
            backup_identity = (info.st_dev, info.st_ino)
            if _read_plain(backup, folder.name, MAX_BYTES) != backup_data:
                raise _changed_while_saved(folder, name)
        try:
            os.replace(tmp, folder / name)
        except BaseException:
            if backup is not None and _path_is(backup, backup_identity, backup_data):
                backup.unlink(missing_ok=True)
            raise
        if published is not None:
            old = published.pop(name, None)
            published[name], held = held, None
            if old is not None:
                os.close(old)
        if not _staged_is_ours(tmp, folder / name):
            if backup is not None:
                raise ProjectError(f"{name} in {folder.name} was changed by another app while Tandem saved it; the previous project is kept at {backup.name}; save again.")
            raise _changed_while_saved(folder, name)
        if backup is not None:
            if _path_is(backup, backup_identity, backup_data):
                backup.unlink(missing_ok=True)
    finally:
        if held is not None:
            os.close(held)
        _drop_staged(tmp)


def _stage_file(folder, name, data):
    """Write data beside its final name and sync it; the temporary file's path, a `_Staged` holding its descriptor,
    which `_drop_staged` closes."""
    tmp, fd = _new_tmp(folder, name)
    progress = []
    try:
        _write_all(fd, data, progress)
        os.fsync(fd)
    except BaseException:
        staged = _Staged(tmp)
        staged.fd, staged.data = fd, bytes(data[:sum(progress)])
        _drop_staged(staged)
        raise
    staged = _Staged(tmp)
    staged.fd, staged.data = fd, bytes(data)
    return staged


def _limit(name):
    return MAX_CONVERSATION if name == CONVERSATION else MAX_MADE


def _digest_of(path, folder, name=MADE):
    try:
        return hashlib.sha256(_read_plain(path, folder.name, _limit(name))).hexdigest()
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


def _path_is(path, identity, data):
    """Whether a path still names the given inode and holds the given bytes."""
    try:
        info = os.lstat(path)
        return stat.S_ISREG(info.st_mode) and (info.st_dev, info.st_ino) == identity and Path(path).read_bytes() == data
    except OSError:
        return False


def _atomic_move_available(path):
    """Whether this path's file system supports the atomic no-replace move used by Tandem."""
    try:
        _rename_noreplace(path, path)
        return True
    except FileExistsError:
        return True
    except OSError as error:
        if error.errno in (errno.ENOTSUP, errno.ENOENT):
            return False
        raise


def _move_new(path, name):
    """Move path to a new name that no file has, never replacing one, and return that name; `name()` gives a fresh
    candidate each call (#198 review round 27: a short random suffix can repeat, and a hidden name an earlier save left,
    such as a late edit under `.made.txt.<hex>.aside`, must never be overwritten). A move without replace where the
    system has one; else it creates the target with O_EXCL, copies and syncs the source bytes through that descriptor,
    checks both names and bytes, then removes the source only while it still has the copied identity and bytes. A failed
    copy leaves the source and removes the target only while it still names this copy and holds exactly the bytes
    written so far, including an empty target. A candidate taken is skipped.
    FileNotFoundError when path is gone."""
    while True:
        target = name()
        try:
            _rename_noreplace(path, target)
            return target
        except FileExistsError:
            continue
        except OSError as error:
            if error.errno != errno.ENOTSUP:
                raise
        if not os.path.lexists(path):
            raise FileNotFoundError(errno.ENOENT, os.strerror(errno.ENOENT), str(path))
        try:
            fd = os.open(target, os.O_RDWR | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
        except FileExistsError:
            continue
        data = None
        progress = []
        try:
            source_fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
            try:
                data = _read_fd(source_fd)
                if os.fstat(fd).st_size != 0:
                    raise OSError(errno.EBUSY, "new name changed during copy", str(target))
                _write_all(fd, data, progress)
                os.fsync(fd)
                if not _same_file(fd, target) or _read_fd(fd) != data:
                    raise OSError(errno.EBUSY, "new name changed during copy", str(target))
                if not _same_file(source_fd, path) or _read_fd(source_fd) != data:
                    raise OSError(errno.EBUSY, "source changed during copy", str(path))
                os.unlink(path)
                return target
            finally:
                os.close(source_fd)
        except BaseException:
            mine = data[:sum(progress)] if data is not None else b""
            if _same_file(fd, target) and _read_fd(fd) == mine:
                os.unlink(target)
            raise
        finally:
            os.close(fd)


def _hidden(folder, kind, size=4, name=MADE):
    """A candidate hidden name `.made.txt.<hex>.<kind>` (`.<name>.<hex>.<kind>`) in the folder, for `_move_new`."""
    return lambda: Path(folder) / f".{name}.{secrets.token_hex(size)}.{kind}"


def _copy_new(source, target):
    """Write source's bytes into a new file at target, created with O_EXCL, so a file there is never replaced. #198
    review round 22: every byte is written before it counts; when the copy fails, its held descriptor and the bytes
    written so far identify its own target. Without an atomic move that file is unlinked in place, so cleanup needs no
    extra space; changed bytes or a replacement are left. Where atomic moves exist, the target is moved aside and
    checked through `_retire_aside`. Round 23: a file with bytes other than Tandem's (including an editor's in-place
    write) is kept as made-kept-<hex>.txt. Round 26: Tandem's own bytes stay under a hidden hold name when moved aside,
    since an editor may hold the file."""
    data = Path(source).read_bytes()
    target = Path(target)
    fd = os.open(target, os.O_RDWR | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o644)
    progress = []
    try:
        _write_all(fd, data, progress)
        os.fsync(fd)
    except BaseException:
        mine = data[:sum(progress)]
        try:
            if not _atomic_move_available(target):
                if _same_file(fd, target) and _read_fd(fd) == mine:
                    os.unlink(target)
            else:
                try:
                    aside = _move_new(target, lambda: target.with_name(f".{target.name}.{secrets.token_hex(4)}.unmade"))
                except OSError:
                    aside = None
                if aside is not None:
                    if _same_file(fd, aside):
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


def _keep(folder, path, name=MADE):
    """Keep the file at path as a new made-kept-<hex>.txt in the folder (#198 review round 27: moved without replacing
    any file, so a kept edit is never overwritten by the next); for conversation.json, conversation-kept-<hex>.json."""
    stem, suffix = os.path.splitext(name)
    return _move_new(path, lambda: Path(folder) / f"{stem}-kept-{secrets.token_hex(4)}{suffix}")


def _put_back(aside, target):
    """Put a moved-aside file back at target, or keep it as made-kept-<hex>.txt when that fails; it is never deleted,
    and it stays the same file (an editor's open handle still reaches it)."""
    try:
        try:
            _rename_noreplace(aside, target)
            return
        except FileExistsError:
            raise
        except OSError as error:
            if error.errno != errno.ENOTSUP:
                raise
        os.link(aside, target, follow_symlinks=False)
        # Keep the aside: a concurrent unlink of the restored name must not remove the only name.
        return
    except OSError:
        _keep(Path(target).parent, aside, Path(target).name)
        return


def _keep_aside(folder, aside, name=MADE):
    """Put a moved-aside made.txt (or `name`) back, or keep it as made-kept-<hex>.txt when that fails."""
    _put_back(aside, folder / name)


def _read_fd(fd):
    chunks, offset = [], 0
    while chunk := os.pread(fd, 1 << 16, offset):
        chunks.append(chunk)
        offset += len(chunk)
    return b"".join(chunks)


def _retire_aside(folder, aside, ours, name=MADE):
    """Retire a moved-aside made.txt that holds only Tandem's own bytes: `ours` is their SHA-256, or a test that, given
    the bytes, says whether they are Tandem's.
    #198 review round 20: bytes an editor wrote meanwhile through a handle it already held are kept. Round 21: the file
    is read through an open handle while it still has its name; changed bytes keep the file itself, renamed to
    made-kept-<hex>.txt (no copy, so a full disk cannot lose them). Round 24: the file gets a hidden name
    (`.made.txt.<hex>.hold`), and it is read again through the handle once it has it: a change seen there keeps the held
    file itself as made-kept-<hex>.txt, every byte, with no copy. Round 26: where the atomic move exists, the hold,
    the file's last name, is never unlinked: an editor that still holds the file open writes into a file that is
    still in the folder. Tandem's old credits stay under the hidden `.hold`
    name, one such small file for each save that changed the credits (a save whose credits are unchanged moves
    nothing). Round 27: where supported, the aside is moved to its hold in one step, without replacing any file
    (`_move_new`), in place of a second hard-linked name and an unlink of the first. Without that move, a checked
    aside is unlinked directly only for a Tandem-owned conversation; credits stay under a hidden hold name.
    #214 review round 2: a conversation.json (up to MAX_CONVERSATION, written on every save that changes the chat) is
    unlinked once its hold is checked as Tandem's own, so old conversations do not pile up in the folder; it is the
    file Tandem wrote, which the person has no reason to hold open in an editor."""
    if isinstance(ours, str):
        expected = ours

        def ours(got):
            return hashlib.sha256(got).hexdigest() == expected

    fd = os.open(aside, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    try:
        if not ours(_read_fd(fd)):
            _keep(folder, aside, name)
            return
        if name != MADE and not _atomic_move_available(aside):
            if _same_file(fd, aside) and ours(_read_fd(fd)):
                aside.unlink(missing_ok=True)
            return
        try:
            hold = _move_new(aside, _hidden(folder, "hold", name=name))
        except OSError:
            return
        if not ours(_read_fd(fd)):
            _keep(folder, hold, name)
        elif name != MADE and _same_file(fd, hold):
            hold.unlink(missing_ok=True)
    finally:
        os.close(fd)


def _swap_made(folder, expected, data, name=MADE, hold=None):
    """Put data in place of made.txt (None removes it) only while made.txt is what Tandem checked: the bytes whose hash
    is `expected`, or no file when `expected` is None. #198 review round 19: the new file is staged first; then made.txt
    is moved aside in one step and the bytes moved are checked, and the new file is linked in, which never replaces a
    file put there meanwhile. A made.txt that changed is put back, or kept beside it as made-kept-<hex>.txt when that
    fails; round 20: Tandem's own moved-aside file is read once more as it is dropped (`_retire_aside`), and a failure
    part way puts it back. Round 21: no step replaces a file by name (`_link_or_move`). Whether the change was made.
    #214 review round 2: conversation.json is put in place the same way (`name`). Round 5: with a `hold` list, Tandem's
    own moved-aside file is appended to it instead of retired, so the caller can still put it back without writing a
    byte (a full disk cannot strand the new file); the caller retires it (`_retire_aside`) once its save commits."""
    path = folder / name
    tmp = _stage_file(folder, name, data) if data is not None else None
    aside = None
    try:
        if expected is not None:
            try:
                aside = _move_new(path, _hidden(folder, "aside", name=name))
            except FileNotFoundError:
                aside = None
                return False
            if aside.is_symlink() or _digest_of(aside, folder, name) != expected:
                moved, aside = aside, None
                _keep_aside(folder, moved, name)
                return False
        changed, foreign = True, False
        if tmp is not None:
            if not _staged_is_ours(tmp):
                # #198 review round 29: the staged credits were replaced or changed (a sync); nothing is published.
                raise _changed_while_saved(folder, name)
            try:
                _link_or_move(tmp, path)
            except FileExistsError:
                changed = False
            else:
                # Linked or moved, made.txt is Tandem's own file; copied, it holds the staged bytes. Anything else
                # was put at the staging name in between: it stays as made.txt, and the save stops.
                foreign = not (_staged_is_ours(tmp, path) or _digest_of(path, folder, name) == _sha256(tmp.data))
        if aside is not None:
            moved, aside = aside, None
            if hold is not None and changed and not foreign:
                hold.append(moved)
            else:
                _retire_aside(folder, moved, expected, name)
        if foreign:
            raise _changed_while_saved(folder, name)
        return changed
    except BaseException:
        if aside is not None:
            _keep_aside(folder, aside, name)
        raise
    finally:
        if tmp is not None:
            _drop_staged(tmp)


def _sha256(data):
    return hashlib.sha256(data).hexdigest()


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


def _put_conversation(folder, data):
    """#214 review round 2: conversation.json put in place only while it is what Tandem checks here, Tandem's own file
    (its SHA-256) or none, and never over a file put there or changed before the move (`_swap_made`): that file stays
    and the save stops. Round 3: `data` None removes Tandem's own file (another file is left alone). Round 5: a removal
    that loses that race stops the save too, so the new project is never committed beside the last song's
    conversation; and Tandem's own file moved aside is held, not retired, until the project is written
    (`_commit_conversation`) or put back (`_undo_conversation`). Returns None when nothing changed, else
    {"aside": the held file or None, "data": data} for those two."""
    present = _conversation_present(folder)
    before = _conversation_bytes(folder) if present else None
    current = None if before is None else _sha256(before)
    if data is None and current is None:
        return None
    if data is not None and present and not current:
        raise ProjectError(f"{CONVERSATION} in {folder.name} was not written by Tandem; move it out of the project folder and save again.")
    if data is not None and current == _sha256(data):
        return None
    # A file put there or changed in between is put back (or kept as conversation-kept-<hex>.json), and the save stops.
    held = []
    if not _swap_made(folder, current, data, CONVERSATION, hold=held):
        raise _changed_while_saved(folder, CONVERSATION)
    return {"aside": held[0] if held else None, "before": current, "data": data}


def _commit_conversation(folder, change):
    """#214 review round 5: the project is written, so the conversation it replaced is retired (`_retire_aside`)."""
    if change and change["aside"] is not None:
        try:
            _retire_aside(folder, change["aside"], change["before"], CONVERSATION)
        except OSError:
            pass  # the old conversation stays under its hidden name; the save itself is done


def _undo_conversation(folder, change):
    """#214 review round 3: the conversation put back as it was when project.json could not be written, so the folder
    never pairs the old project with the new song's conversation. Round 5: the new file is removed through the same
    checked swap (no staging, so a full disk cannot stop it), and the held original is linked or moved back
    (`_put_back`), which writes no bytes; a file put there in between stays. A failure here leaves the save's own error
    to be reported."""
    if not change:
        return
    try:
        if change["data"] is not None:
            _swap_made(folder, _sha256(change["data"]), None, CONVERSATION)
    except (OSError, ProjectError):
        pass
    if change["aside"] is not None:
        try:
            _put_back(change["aside"], folder / CONVERSATION)
        except OSError:
            pass


def _undo_first_save(folder, published):
    """#214 review round 16: the files a first save made in its folder before it stopped (recordings, tandem.json) are
    removed, so the folder is empty again as `prepare_save_folder` found it. Round 17: only the files this save put in
    place (`published`, each an open descriptor of the file it wrote) that are still those files; a file that arrived
    at one of Tandem's names meanwhile, from a sync or another app, stays. Where atomic no-replace moves are missing,
    identity and exact bytes are checked in place before unlinking, with no copy; where available, the file is moved
    aside first and checked there."""
    for name, held in published.items():
        path = folder / name
        if not _atomic_move_available(path):
            try:
                if _same_file(held, path) and _read_fd(held) == _read_plain(path, folder.name, MAX_BYTES):
                    path.unlink()
            except OSError:
                pass
            continue
        # #214 review round 19: the name is first moved to a private one, without replacing anything, and only then
        # checked, so a file a sync puts at Tandem's name meanwhile is never the one removed; a file there that is not
        # this save's goes back where it was (or is kept beside it), never deleted.
        # JAM.1a: through `_move_new`, so where rename cannot refuse to replace, the private name is reserved first and a
        # file already there (an interrupted rollback, a sync) is never replaced; a taken name is skipped for another.
        try:
            aside = _move_new(path, _hidden(folder, "undo", name=name))
        except OSError:
            continue
        try:
            info = os.lstat(aside)
            ours = stat.S_ISREG(info.st_mode) and (os.path.samestat(os.fstat(held), info) or _read_plain(aside, folder.name, MAX_BYTES) == _read_fd(held))
        except OSError:
            ours = False
        if ours:
            aside.unlink(missing_ok=True)
        else:
            _put_back(aside, path)


def _write_in_order(folder, files, order, made, talk, bound, talk_sha):
    """The files of `write_folder` written in `order`, the project last but tandem.json."""
    written = None
    talk_change = None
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
            _write_file(folder, name, _meta(files, folder.name, written, talk=talk is not None, project=bound, talk_sha=talk_sha))
        elif name == CONVERSATION:
            # #214 review round 14 (after rounds 7 to 13): before the conversation is moved, tandem.json binds what the
            # folder opens with now (the project and conversation, by SHA-256) and the pair this save writes, pending
            # (`_pend_conversation`), so a save that stops anywhere, killed or out of disk, opens as either song with its
            # own conversation (`_bound_conversation`), also when both songs have the same project bytes.
            _pend_conversation(folder, files, bound, talk_sha)
            talk_change = _put_conversation(folder, talk)
        elif name == FILES["project"]:
            try:
                _write_file(folder, name, files[name])
            except BaseException:
                _undo_conversation(folder, talk_change)
                raise
            _commit_conversation(folder, talk_change)
        else:
            _write_file(folder, name, files[name])


def write_folder(folder, files):
    """Write a project's files into its folder. Each file is written beside its final name and moved
    into place, recordings first and the project last; Tandem's files the project no longer has (a
    tuned take that was dropped) are removed, and every other file in the folder is left alone."""
    folder = Path(folder)
    files = dict(files)
    made = files.pop(MADE, None)
    # #214 review round 3: the conversation is put in place (or Tandem's own removed) just before the project, and put
    # back if the project is not written, so the folder never pairs one song's project with another's conversation.
    order = _recordings(files) + [CONVERSATION, FILES["project"], FILES["meta"]]
    talk = files.get(CONVERSATION)
    # #198 review round 8: a folder where one of Tandem's files goes (written or removed) stops the save before the
    # first file is written, so the folder never holds the new recordings beside the old project.json. #214 review
    # round 3: conversation.json only when the save writes one; a folder of the person's at that name is otherwise left
    # alone, as before JAM.1.
    for name in dict.fromkeys([*_recordings(files), *([CONVERSATION] if talk is not None else []), FILES["project"],
                               FILES["meta"], *RECORDINGS, MADE]):
        if (folder / name).is_dir() and not (folder / name).is_symlink():
            raise ProjectError(f"{name} in {folder.name} is a folder, not a file; move it out of the project folder and save again.")
    # A made.txt Tandem did not write (a folder saved before PROV.1 with the person's own notes under that name) stops
    # the save before anything is written, so it is never replaced; a save without made.txt leaves it alone.
    if made is not None and _made_present(folder) and not _is_tandem_made(folder):
        raise ProjectError(f"{MADE} in {folder.name} was not written by Tandem; move it out of the project folder and save again.")
    # #214 review round 1: a conversation.json Tandem did not write stops a save that has a conversation before anything
    # is written, and a save without one leaves it alone.
    if CONVERSATION in files and _conversation_present(folder) and not _is_tandem_conversation(folder):
        raise ProjectError(f"{CONVERSATION} in {folder.name} was not written by Tandem; move it out of the project folder and save again.")
    # #214 review round 6: a conversation.json still in iCloud (only its placeholder here) stops the save before anything
    # is written when it is Tandem's (tandem.json says a save wrote one) or when this save writes one: once downloaded
    # it would come back beside the new project, as the last song's conversation or over this one's.
    if not _conversation_present(folder) and (folder / f".{CONVERSATION}.icloud").exists() and (
            talk is not None or _saved_conversation(folder)):
        raise ProjectError(f"{CONVERSATION} is still in iCloud and not on this Mac yet; download the folder in Finder, then save again.")
    bound = _sha256(files[FILES["project"]])
    talk_sha = _sha256(talk) if talk is not None else None
    # #214 review round 16: a first save (no project.json in the folder yet, so `prepare_save_folder` found it empty)
    # that stops before its project is written takes back the files it made, so Save works again in the same folder.
    first = not os.path.lexists(folder / FILES["project"])
    published = {}
    token = _PUBLISHED.set(published)
    try:
        _write_in_order(folder, files, order, made, talk, bound, talk_sha)
    except BaseException:
        if first and not os.path.lexists(folder / FILES["project"]):
            _undo_first_save(folder, {name: published[name] for name in [*_recordings(files), CONVERSATION,
                                                                          FILES["project"], FILES["meta"]]
                                      if name in published})
        raise
    finally:
        _PUBLISHED.reset(token)
        for held in published.values():
            os.close(held)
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


def _folder_meta(folder):
    try:
        meta = json.loads(_read_plain(folder / FILES["meta"], folder.name, MAX_MADE))
    except (ProjectError, ValueError):
        return None
    return meta if isinstance(meta, dict) else None


def _saved_conversation(folder):
    """#214 review round 5: whether the folder's tandem.json says Tandem saved a conversation.json beside the project.
    Round 14: or that a save was writing one (`CONVERSATION_PENDING_KEY`)."""
    meta = _folder_meta(folder)
    if meta is None:
        return False
    pending = meta.get(CONVERSATION_PENDING_KEY)
    return meta.get(CONVERSATION_KEY) is True or (isinstance(pending, dict) and isinstance(pending.get("sha"), str))


def _asides(folder):
    """#214 review round 14: readers of the copies of conversation.json a save moved aside and has not retired yet."""
    paths = [*sorted(folder.glob(f".{CONVERSATION}.*.aside")), *sorted(folder.glob(f".{CONVERSATION}.*.hold"))]
    return [lambda path=path: _read_plain(path, folder.name, MAX_CONVERSATION) for path in paths]


def _opened_conversation(folder, meta, project, first):
    """The conversation the folder opens with beside the project.json whose SHA-256 is `project` (`_bound_conversation`),
    given conversation.json's bytes (`first`, None when it is not a plain file of Tandem's own)."""
    return _bound_conversation(meta, project, _finder(first, _asides(folder)))


def _pend_conversation(folder, files, bound, talk_sha):
    """#214 review round 14: tandem.json written before the conversation is moved, when the pair this save writes (the
    project's SHA-256 `bound`, the conversation's `talk_sha` or None) is not what the folder opens with now: the keys of
    the committed binding name what it opens with (so an unbound conversation from a Tandem file unzipped here is bound
    before it moves), and `CONVERSATION_PENDING_KEY` the new pair. Nothing is written when neither has a conversation."""
    meta = _folder_meta(folder)
    try:
        now = _read_plain(folder / FILES["project"], folder.name, MAX_BYTES)
        project = _sha256(now) if _tandem_project(now) else None
    except ProjectError:
        project = None
    talk = None if project is None else _opened_conversation(folder, meta, project, _plain_conversation(folder))
    opened = None if talk is None else _sha256(talk)
    if (opened is None and talk_sha is None) or (project, opened) == (bound, talk_sha):
        return
    meta = dict(meta) if meta is not None else json.loads(_meta(files, folder.name))
    for key in (CONVERSATION_KEY, CONVERSATION_PROJECT_KEY, CONVERSATION_SHA_KEY):
        meta.pop(key, None)
    if opened is not None:
        meta[CONVERSATION_KEY] = True
        meta[CONVERSATION_SHA_KEY] = opened
    if project is not None:
        meta[CONVERSATION_PROJECT_KEY] = project
    meta[CONVERSATION_PENDING_KEY] = {"project": bound, "sha": talk_sha}
    _write_file(folder, FILES["meta"], json.dumps(meta, indent=2).encode())


def _tandem_project(data):
    try:
        project = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return False
    return isinstance(project, dict)


def read_folder(folder):
    """A project folder's files, checked as a project, with tandem.json naming it after the folder."""
    folder = Path(folder)
    if not folder.is_dir():
        raise ProjectError(f"{folder.name} is not a folder.")
    files = {}
    total = 0
    found = None
    layers = sorted(p.name for p in folder.iterdir() if _extra(p.name))
    for name in sorted(NAMES) + layers:
        path = folder / name
        if name == CONVERSATION and (path.is_symlink() or (path.exists() and (not path.is_file() or path.stat().st_size > MAX_CONVERSATION))):
            # #214 review round 2: past what Tandem writes, so the person's own file; it stays where it is. Round 3: so is
            # a link, a folder or anything else that is not a plain file at this name: the folder opens without it, as
            # it did before JAM.1.
            continue
        # Only plain files in the folder are read: a link could point anywhere on the Mac (#61).
        if path.is_symlink():
            raise ProjectError(f"{name} in {folder.name} is a link, not a file; put the file itself in the folder.")
        if not path.exists():
            # An iCloud Drive file not downloaded to this Mac is a placeholder named .<name>.icloud. #214 review round 5:
            # for conversation.json only when tandem.json says Tandem saved one here; else it may be the person's own
            # file, and the folder opens without it, as it did before JAM.1.
            if (folder / f".{name}.icloud").exists() and (name != CONVERSATION or _saved_conversation(folder)):
                raise ProjectError(f"{name} is still in iCloud and not on this Mac yet; download the folder in Finder, then open it again.")
            continue
        data = _read_plain(path, folder.name, MAX_BYTES - total)
        if name == CONVERSATION:
            # #214 review round 2: the save path's rule; a file without Tandem's mark is never the song's. Round 6: nor one
            # beside a project whose save wrote no conversation (tandem.json says), such as the last song's coming back
            # from iCloud after that save. Round 14: which conversation is the song's is decided below, from tandem.json.
            if _tandem_conversation(data):
                found = data
            continue
        files[name] = data
        total += len(data)
    if FILES["project"] not in files:
        raise ProjectError(f"{folder.name} has no project.json, so it is not a Tandem project folder.")
    # #214 review round 13: the conversation is the song's only beside the project.json it was saved with; a save
    # stopped before its project was written (or a project.json changed by hand) opens without it. Round 14: tandem.json
    # names the conversation by its SHA-256 too, for the project as committed and for a save's pending pair, and a save
    # stopped midway opens with its own conversation, found where that save moved it aside (`_bound_conversation`).
    talk = _opened_conversation(folder, _folder_meta(folder), _sha256(files[FILES["project"]]), found)
    if talk is not None and total + len(talk) <= MAX_BYTES:
        files[CONVERSATION] = talk
    _check(files)
    # #214 review round 11: the Tandem file says it holds the conversation read here, so the studio keeps it.
    files[FILES["meta"]] = _meta(files, folder.name, talk=CONVERSATION in files)
    return files


def bundle_from_files(files):
    """A Tandem file (stored zip, as bundle.js writes it) of a project's files."""
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:
        for name in [FILES["meta"], FILES["project"], CONVERSATION, *_recordings(files)]:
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
