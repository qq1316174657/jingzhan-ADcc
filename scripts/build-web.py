#!/usr/bin/env python3
"""
MirrorStation (镜站) Deterministic Modular Web Assembler
Builds design-final.html (build artifact, not stored in repo) from
web/src/{head.html, styles/*, body.html, modules/*}.
Zero third-party dependencies — works both standalone and via `npm run build`.
Modes: default writes design-final.html; --check assembles in memory only;
--verify compares an existing design-final.html against web/src.
Runs `node --check` on every module & the bundled `<script>` when `node` is present;
falls back to a lightweight JS lexical balance + hazard check with an explicit warning.
"""
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
WEB_DIR = os.path.join(ROOT, "web")
MANIFEST = os.path.join(WEB_DIR, "manifest.json")

_HAZARD_ASYNC_RE = re.compile(r"\basync\s+(?:var|let|const|if|for|while|switch|try|return|class)\b")
_HAZARD_VOID_FN_RE = re.compile(r"\bvoid\s+function\s*\(\s*;")


def read_text(rel_to_web):
    path = os.path.join(WEB_DIR, rel_to_web)
    with open(path, "r", encoding="utf-8") as f:
        return f.read()


def check_js_lexical_and_hazards(label, src):
    """Lightweight zero-dependency JS bracket/string/template/regex balance + known hazard check.
    Does NOT replace a full JS parser (`node --check`)."""
    i, n = 0, len(src)
    stack = []
    tpl_expr_depths = []
    line = 1
    in_str = None
    in_lc = False
    in_bc = False
    prev_tok = ""
    code_line_buf = []
    pairs = {")": "(", "]": "[", "}": "{"}
    kw_before_re = ("return", "typeof", "in", "of", "case", "throw", "else", "new", "delete", "void")

    def flush_code_line(ln_no):
        if not code_line_buf:
            return
        code_txt = "".join(code_line_buf)
        code_line_buf.clear()
        if _HAZARD_VOID_FN_RE.search(code_txt):
            raise ValueError(f"{label}:{ln_no}: detected corrupted `void function (;` syntax hazard")
        if _HAZARD_ASYNC_RE.search(code_txt):
            raise ValueError(f"{label}:{ln_no}: detected illegal dangling `async <keyword>` hazard")

    while i < n:
        ch = src[i]
        nxt = src[i + 1] if i + 1 < n else ""
        if ch == "\n":
            flush_code_line(line)
            line += 1
            in_lc = False
            i += 1
            continue
        if in_lc:
            i += 1
            continue
        if in_bc:
            if ch == "*" and nxt == "/":
                in_bc = False
                i += 2
            else:
                i += 1
            continue
        if in_str:
            if ch == "\\":
                i += 2
                continue
            if in_str == "`" and ch == "$" and nxt == "{":
                tpl_expr_depths.append(len(stack))
                stack.append(("{", line))
                in_str = None
                prev_tok = "{"
                i += 2
                continue
            if ch == in_str:
                in_str = None
                prev_tok = "STR"
            i += 1
            continue
        if ch == "/" and nxt == "/":
            in_lc = True
            i += 2
            continue
        if ch == "/" and nxt == "*":
            in_bc = True
            i += 2
            continue
        if ch in ('"', "'", "`"):
            in_str = ch
            code_line_buf.append(" ")
            i += 1
            continue
        if ch == "/" and prev_tok in ("", "(", "[", "{", ",", ";", ":", "=", "!", "&", "|", "?", "RETURN", "OP"):
            j = i + 1
            in_cls = False
            while j < n and src[j] != "\n":
                if src[j] == "\\":
                    j += 2
                    continue
                if src[j] == "[":
                    in_cls = True
                elif src[j] == "]":
                    in_cls = False
                elif src[j] == "/" and not in_cls:
                    j += 1
                    while j < n and src[j].isalpha():
                        j += 1
                    break
                j += 1
            i = j
            prev_tok = "RE"
            code_line_buf.append(" ")
            continue
        if ch in "([{":
            stack.append((ch, line))
            prev_tok = ch
            code_line_buf.append(ch)
            i += 1
            continue
        if ch in ")]}":
            if not stack or stack[-1][0] != pairs[ch]:
                top = stack[-1] if stack else None
                raise ValueError(f"{label}:{line}: mismatched '{ch}' (stack top={top})")
            stack.pop()
            if ch == "}" and tpl_expr_depths and len(stack) == tpl_expr_depths[-1]:
                tpl_expr_depths.pop()
                in_str = "`"
                prev_tok = "STR"
                i += 1
                continue
            prev_tok = ch
            code_line_buf.append(ch)
            i += 1
            continue
        if ch.isalnum() or ch in ("_", "$"):
            j = i
            while j < n and (src[j].isalnum() or src[j] in ("_", "$")):
                j += 1
            word = src[i:j]
            prev_tok = "RETURN" if word in kw_before_re else "ID"
            code_line_buf.append(word)
            i = j
            continue
        if not ch.isspace():
            prev_tok = ch if ch in ",;:=!&|?" else "OP"
        code_line_buf.append(ch)
        i += 1

    flush_code_line(line)
    if stack or in_str or in_bc or tpl_expr_depths:
        raise ValueError(f"{label}: unclosed token(s) stack={stack[-3:]} str={in_str} block_comment={in_bc}")


def verify_js_syntax(cfg, bundled_js):
    for rel in cfg["modules"]:
        check_js_lexical_and_hazards(rel, read_text(rel))
    node_bin = shutil.which("node")
    if node_bin:
        for rel in cfg["modules"]:
            p = os.path.join(WEB_DIR, rel)
            res = subprocess.run([node_bin, "--check", p], capture_output=True, text=True)
            if res.returncode != 0:
                raise ValueError(f"node --check failed for {rel}:\n{res.stderr.strip()}")
        with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
            tf.write(bundled_js)
            tmp_js = tf.name
        try:
            res_b = subprocess.run([node_bin, "--check", tmp_js], capture_output=True, text=True)
            if res_b.returncode != 0:
                raise ValueError(f"node --check failed for bundled design-final.html <script>:\n{res_b.stderr.strip()}")
        finally:
            try:
                os.unlink(tmp_js)
            except OSError:
                pass
    else:
        print("WARN: `node` not found; ran lightweight lexical balance check only (full JS syntax verification requires `node --check` in CI).", file=sys.stderr)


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
    return out_path, html, cfg, js


def main():
    check_only = "--check" in sys.argv[1:]
    verify_only = "--verify" in sys.argv[1:]
    show_stats = "--stats" in sys.argv[1:]
    skip_syntax = "--no-syntax-check" in sys.argv[1:]
    out_path, built, cfg, bundled_js = assemble()
    built_sha = hashlib.sha256(built.encode("utf-8")).hexdigest()

    if not skip_syntax:
        try:
            verify_js_syntax(cfg, bundled_js)
        except ValueError as e:
            print(f"ERROR: JS syntax gate failed: {e}", file=sys.stderr)
            sys.exit(1)

    if show_stats:
        print("=== MirrorStation Modular Web Breakdown ===")
        for grp in ("styles", "modules"):
            print(f"[{grp}] ({len(cfg[grp])} files)")
            for rel in cfg[grp]:
                txt = read_text(rel)
                print(f"  {rel:45s} {len(txt.splitlines()):6d} lines  {len(txt.encode('utf-8'))//1024:4d} KB")

    if check_only:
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
