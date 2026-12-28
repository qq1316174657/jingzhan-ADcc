#!/usr/bin/env python3
"""J-11: libmirror_core.so build stamp.

Stamp file native-patch/jniLibs/.rust-build-stamp:
  line1: <version>|<srcHash16>|<minApi>|<abis space-separated>
  rest:  <abi>=<sha256 of that abi's libmirror_core.so>
srcHash covers rust-core/src/**/*.rs, Cargo.toml, Cargo.lock, build.rs,
.cargo/config(.toml) and rust-toolchain(.toml) when present, so a stale or
swapped .so can never pass a SKIP build. There is no ALLOW_STALE_SO escape.
Usage:
  rust-stamp.py write  <jniLibsDir> <version> <minApi> "<abis>"
  rust-stamp.py verify <jniLibsDir> <version> <minApi> "<abis>"
"""
import hashlib
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent


def src_hash() -> str:
    h = hashlib.sha256()
    files = sorted((ROOT / "rust-core/src").rglob("*.rs"))
    for extra in ("rust-core/Cargo.toml", "rust-core/Cargo.lock",
                  "rust-core/build.rs", "rust-core/.cargo/config",
                  "rust-core/.cargo/config.toml", "rust-core/rust-toolchain",
                  "rust-core/rust-toolchain.toml", ".cargo/config",
                  ".cargo/config.toml", "rust-toolchain", "rust-toolchain.toml"):
        p = ROOT / extra
        if p.is_file():
            files.append(p)
    for p in files:
        h.update(str(p.relative_to(ROOT)).encode())
        h.update(p.read_bytes())
    return h.hexdigest()[:16]


def so_sha(path: pathlib.Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> int:
    if len(sys.argv) != 6 or sys.argv[1] not in ("write", "verify"):
        print(__doc__, file=sys.stderr)
        return 2
    mode, jni_dir, ver, min_api, abis_s = sys.argv[1:6]
    jni = pathlib.Path(jni_dir)
    if not jni.is_absolute():
        jni = ROOT / jni
    abis = abis_s.split()
    stamp_path = jni / ".rust-build-stamp"
    head = f"{ver}|{src_hash()}|{min_api}|{' '.join(abis)}"
    if mode == "write":
        lines = [head]
        for abi in abis:
            so = jni / abi / "libmirror_core.so"
            if not so.is_file() or so.stat().st_size == 0:
                print(f"ERROR: missing {so}", file=sys.stderr)
                return 1
            lines.append(f"{abi}={so_sha(so)}")
        stamp_path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        print(f"rust stamp written: {head}")
        return 0
    # verify
    if not stamp_path.is_file():
        print("ERROR: libmirror_core.so has no build stamp "
              f"({stamp_path} missing). Rebuild Rust; refusing to package "
              "an unstamped .so.", file=sys.stderr)
        return 1
    lines = stamp_path.read_text(encoding="utf-8").strip().splitlines()
    if not lines or lines[0].strip() != head:
        print(f"ERROR: libmirror_core.so stamp mismatch "
              f"(got={lines[0] if lines else 'empty'}, expect={head}). "
              "Rebuild Rust; stale .so is never packaged.", file=sys.stderr)
        return 1
    recorded = {}
    for line in lines[1:]:
        if "=" in line:
            k, v = line.split("=", 1)
            recorded[k.strip()] = v.strip()
    for abi in abis:
        so = jni / abi / "libmirror_core.so"
        if not so.is_file() or so.stat().st_size == 0:
            print(f"ERROR: missing {so}", file=sys.stderr)
            return 1
        if recorded.get(abi) != so_sha(so):
            print(f"ERROR: {abi}/libmirror_core.so hash does not match stamp "
                  "(swapped or stale .so). Rebuild Rust.", file=sys.stderr)
            return 1
    print(f"rust stamp verified: {head}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
