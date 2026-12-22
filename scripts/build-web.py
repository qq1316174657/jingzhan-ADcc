#!/usr/bin/env python3
"""
MirrorStation (镜站) Deterministic Modular Web Assembler
Builds design-final.html (build artifact, not stored in repo) from
web/src/{head.html, styles/*, body.html, modules/*}.
Zero third-party dependencies — works both standalone and via `npm run build`.
Modes: default writes design-final.html; --check assembles in memory only;
--verify compares an existing design-final.html against web/src.
"""
import hashlib
import json
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(ROOT, "web")
MANIFEST = os.path.join(WEB_DIR, "manifest.json")


def read_text(rel_to_web):
    path = os.path.join(WEB_DIR, rel_to_web)
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def assemble():
    with open(MANIFEST, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    head = read_text(cfg["head"])
    css = "".join(read_text(p) for p in cfg["styles"])
    body = read_text(cfg["body"])
    js = "".join(read_text(p) for p in cfg["modules"])

    html = (
        head
        + "<style>\n"
        + css
        + "</style>\n"
        + "</head>\n"
        + "<body>\n"
        + body
        + "<script>"
        + js
        + "</script>\n\n"
        + "</body>\n"
        + "</html>\n"
    )
    out_path = os.path.normpath(os.path.join(WEB_DIR, cfg["output"]))
    return out_path, html, cfg


def main():
    check_only = "--check" in sys.argv[1:]
    verify_only = "--verify" in sys.argv[1:]
    show_stats = "--stats" in sys.argv[1:]
    out_path, built, cfg = assemble()
    built_sha = hashlib.sha256(built.encode("utf-8")).hexdigest()

    if show_stats:
        print("=== MirrorStation Modular Web Breakdown ===")
        for grp in ("styles", "modules"):
            print(f"[{grp}] ({len(cfg[grp])} files)")
            for rel in cfg[grp]:
                txt = read_text(rel)
                print(f"  {rel:45s} {len(txt.splitlines()):6d} lines  {len(txt.encode('utf-8'))//1024:4d} KB")

    if check_only:
        # Assemble in memory only: design-final.html is a build artifact,
        # not stored in the repo. Proves web/src assembles deterministically.
        print(f"WEB CHECK OK: web/src assembles to {len(built)} chars (sha256={built_sha[:12]})")
        return

    if verify_only:
        if not os.path.isfile(out_path):
            print(f"ERROR: Missing {out_path}", file=sys.stderr)
            sys.exit(1)
        cur = open(out_path, "r", encoding="utf-8").read()
        cur_sha = hashlib.sha256(cur.encode("utf-8")).hexdigest()
        if cur_sha != built_sha:
            print(
                f"ERROR: {out_path} is out of sync with web/src (expected {built_sha[:12]}, got {cur_sha[:12]})",
                file=sys.stderr,
            )
            sys.exit(1)
        print(f"WEB VERIFY OK: {os.path.relpath(out_path, ROOT)} matches web/src ({built_sha[:12]})")
        return

    with open(out_path, "w", encoding="utf-8") as f:
        f.write(built)
    print(f"WEB BUILD OK: {os.path.relpath(out_path, ROOT)} ({len(built)} chars, sha256={built_sha[:12]})")


if __name__ == "__main__":
    main()
