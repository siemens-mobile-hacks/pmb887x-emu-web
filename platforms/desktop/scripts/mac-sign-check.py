#!/usr/bin/env python3
"""Checks ad hoc code signatures offline, as macOS reads them, for
platforms/desktop/scripts/build-desktop.sh (rcodesign's own verify wants a CMS signature, which
an ad hoc one has none of).

  mac-sign-check.py <Mach-O or .app> [--entitlement KEY]...

A Mach-O: each CodeDirectory's page hashes and the hashes of the
entitlements and requirements it names.  A bundle: that for every Mach-O in
it, then for each bundle (the app, its frameworks and helpers) its
Info.plist and CodeResources against its executable's CodeDirectory, every
file CodeResources seals against its hash, nested code against its cdhash,
and no file left unsealed.  --entitlement KEY: the main executable's
entitlements have KEY true.  Exit 0 iff all of it holds."""

import hashlib
import os
import plistlib
import struct
import sys

LC_CODE_SIGNATURE = 0x1D
HASHES = {1: hashlib.sha1, 2: hashlib.sha256}
problems = []


def slices(data):
    """(offset, bytes) of each thin Mach-O in a file's bytes, [] if none"""
    magic = struct.unpack_from(">I", data)[0] if len(data) >= 4 else 0
    if magic == 0xCAFEBABE:
        n = struct.unpack_from(">I", data, 4)[0]
        return [(off, data[off:off + size]) for _, _, off, size, _ in
                (struct.unpack_from(">iiIII", data, 8 + 20 * i) for i in range(n))]
    if magic in (0xCFFAEDFE, 0xCEFAEDFE):
        return [(0, data)]
    return []


def blobs(macho):
    """the signature's blobs by type, None when unsigned"""
    ncmds = struct.unpack_from("<I", macho, 16)[0]
    off = 32 if struct.unpack_from("<I", macho)[0] == 0xFEEDFACF else 28
    for _ in range(ncmds):
        cmd, size = struct.unpack_from("<II", macho, off)
        if cmd == LC_CODE_SIGNATURE:
            dataoff, _ = struct.unpack_from("<II", macho, off + 8)
            sb = macho[dataoff:]
            magic, _, count = struct.unpack_from(">III", sb)
            if magic != 0xFADE0CC0:
                return None
            out = {}
            for i in range(count):
                typ, boff = struct.unpack_from(">II", sb, 12 + 8 * i)
                blen = struct.unpack_from(">I", sb, boff + 4)[0]
                out[typ] = sb[boff:boff + blen]
            return out
        off += size
    return None


def code_directories(b):
    return [b[t] for t in sorted(b) if t == 0 or 0x1000 <= t < 0x1005]


def slot(cd, n):
    """special slot n's hash (negative index into the hash array)"""
    (hash_off,), (n_special,), hsize = struct.unpack_from(">I", cd, 16), struct.unpack_from(">I", cd, 24), cd[36]
    if n > n_special:
        return None
    return cd[hash_off - n * hsize:hash_off - (n - 1) * hsize]


def check_macho(path, macho):
    """the CodeDirectories of one thin Mach-O; returns its SHA-256 one"""
    b = blobs(macho)
    if b is None:
        problems.append(f"{path}: not signed")
        return None, None
    best = None
    for cd in code_directories(b):
        magic, _, version, flags, hash_off, _, n_special, n_code, limit = struct.unpack_from(">9I", cd)
        hsize, htype, _, page_log = cd[36], cd[37], cd[38], cd[39]
        if magic != 0xFADE0C02 or htype not in HASHES:
            problems.append(f"{path}: a CodeDirectory of type {htype}")
            continue
        h, page = HASHES[htype], 1 << page_log if page_log else limit
        bad = sum(1 for i in range(n_code) if h(macho[i * page:min((i + 1) * page, limit)]).digest()
                  != cd[hash_off + i * hsize:hash_off + (i + 1) * hsize])
        if bad:
            problems.append(f"{path}: {bad} of {n_code} pages do not match their hash")
        for n, typ in ((2, 2), (5, 5), (7, 7)):
            want = slot(cd, n)
            if want is None:
                continue
            have = h(b[typ]).digest()[:hsize] if typ in b else bytes(hsize)
            if have != want:
                problems.append(f"{path}: blob {typ} does not match its slot")
        if htype == 2:
            best = cd
    return best, b


def entitlements(b):
    e = b.get(5)
    return plistlib.loads(e[8:]) if e else {}


def file_hash(p):
    with open(p, "rb") as f:
        return hashlib.sha256(f.read()).digest()


def cdhash(cd):
    return hashlib.sha256(cd).digest()[:20]


def check_bundle(app):
    machos = {}
    for root, dirs, files in os.walk(app):
        for f in files:
            p = os.path.join(root, f)
            if os.path.islink(p):
                continue
            with open(p, "rb") as fh:
                data = fh.read()
            cds = [check_macho(p, m)[0] for _, m in slices(data)]
            if cds:
                machos[os.path.realpath(p)] = cds
    # bundles: a CodeResources at <content>/_CodeSignature/
    sealed = []
    for root, dirs, files in os.walk(app):
        if os.path.basename(root) == "_CodeSignature" and "CodeResources" in files:
            sealed.append(os.path.dirname(root))
    for content in sealed:
        info_path = next((p for p in (os.path.join(content, "Info.plist"),
                                      os.path.join(content, "Resources", "Info.plist")) if os.path.exists(p)), None)
        if not info_path:
            problems.append(f"{content}: no Info.plist")
            continue
        with open(info_path, "rb") as f:
            info = plistlib.load(f)
        exe = os.path.join(content, "MacOS" if content.endswith("Contents") else "", info["CFBundleExecutable"])
        cd = (machos.get(os.path.realpath(exe)) or [None])[0]
        res = os.path.join(content, "_CodeSignature", "CodeResources")
        if cd is None:
            problems.append(f"{exe}: no signed executable for {content}")
            continue
        if slot(cd, 1) != file_hash(info_path):
            problems.append(f"{info_path}: not the one {exe} was signed with")
        if slot(cd, 3) != file_hash(res):
            problems.append(f"{res}: not the one {exe} was signed with")
        with open(res, "rb") as f:
            files2 = plistlib.load(f).get("files2", {})
        nested = set()
        for rel, e in files2.items():
            p = os.path.join(content, rel)
            if isinstance(e, bytes):
                e = {"hash2": e}
            if "symlink" in e:
                if not os.path.islink(p) or os.readlink(p) != e["symlink"]:
                    problems.append(f"{p}: not the sealed symlink")
            elif "cdhash" in e:
                nested.add(p)
                target = p
                if os.path.isdir(p):
                    ninfo = next((q for q in (os.path.join(p, "Contents", "Info.plist"),
                                              os.path.join(p, "Resources", "Info.plist")) if os.path.exists(q)), None)
                    with open(ninfo, "rb") as f:
                        nexe = plistlib.load(f)["CFBundleExecutable"]
                    target = os.path.join(p, "Contents", "MacOS", nexe) if p.endswith(".app") else os.path.join(p, nexe)
                ncd = (machos.get(os.path.realpath(target)) or [None])[0]
                if ncd is None or cdhash(ncd) != e["cdhash"]:
                    problems.append(f"{p}: nested code not the sealed one")
            elif "hash2" in e:
                if not os.path.isfile(p) or file_hash(p) != e["hash2"]:
                    problems.append(f"{p}: not the sealed file")
        # every file sealed but the signature's own, the executable, the
        # Info.plist (slot 1 has it), PkgInfo and nested code
        for root, dirs, files in os.walk(content):
            dirs[:] = [d for d in dirs if os.path.join(root, d) not in nested and
                       not (root == content and d == "_CodeSignature")]
            for f in files + [d for d in dirs if os.path.islink(os.path.join(root, d))]:
                p = os.path.join(root, f)
                rel = os.path.relpath(p, content)
                if p == exe or p == info_path or p in nested or rel in files2 or rel == "PkgInfo":
                    continue
                problems.append(f"{p}: not sealed")
    return machos


def main():
    args = sys.argv[1:]
    if not args:
        sys.exit(__doc__)
    target, want = args[0], []
    for i in range(1, len(args), 2):
        if args[i] != "--entitlement" or i + 1 >= len(args):
            sys.exit(__doc__)
        want.append(args[i + 1])
    if os.path.isdir(target):
        check_bundle(target)
        with open(os.path.join(target, "Contents", "Info.plist"), "rb") as f:
            main_exe = os.path.join(target, "Contents", "MacOS", plistlib.load(f)["CFBundleExecutable"])
    else:
        main_exe = target
    with open(main_exe, "rb") as f:
        data = f.read()
    for _, m in slices(data):
        cd, b = check_macho(main_exe, m)
        if b is None:
            continue
        ent = entitlements(b)
        for k in want:
            if ent.get(k) is not True:
                problems.append(f"{main_exe}: no entitlement {k}")
    for p in problems:
        print(p, file=sys.stderr)
    sys.exit(1 if problems else 0)


if __name__ == "__main__":
    main()
