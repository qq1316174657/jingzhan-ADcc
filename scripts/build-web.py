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
                if i + 1 < n and (src[i + 1].isalpha() or src[i + 1] in "_$"):
                    rem = src[i + 1:i + 20]
                    if not re.match(r"^(?:in|of|instanceof)\b", rem):
                        raise ValueError(f"{label}:{line}: unexpected identifier immediately after closing quote `{ch}` (unescaped quote inside string?)")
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
            if word == "else" and prev_tok in ("", "{", "("):
                raise ValueError(f"{label}:{line}: detected orphan `else` immediately after `{prev_tok or 'BOF'}` without preceding `if`")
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



NATIVE_DIR = os.path.join(WEB_DIR, "src", "native")
NATIVE_CORE = os.path.join(NATIVE_DIR, "checkin-page-core.js")
NATIVE_AUTOCK_ENTRY = os.path.join(NATIVE_DIR, "checkin-autock-entry.js")
NATIVE_ACT_ENTRY = os.path.join(NATIVE_DIR, "checkin-act-entry.js")
CLIENT_PROFILES_JSON = os.path.join(WEB_DIR, "src", "client-profiles.json")
LOGIN_ACTIVITY_JAVA = os.path.join(ROOT, "native-patch", "src", "com", "adcc", "relaypreview", "LoginActivity.java")
MAIN_ACTIVITY_JAVA = os.path.join(ROOT, "native-patch", "src", "com", "adcc", "relaypreview", "MainActivity.java")


def sync_or_verify_client_profiles(verify_only, check_only):
    """Verify (and on build, sync) official client UA/version constants from web/src/client-profiles.json (ADR-011)."""
    if not os.path.isfile(CLIENT_PROFILES_JSON):
        return
    prof = json.load(open(CLIENT_PROFILES_JSON, "r", encoding="utf-8"))
    rules = [
        ("rust-core/src/protocol.rs", [
            (r'(pub const CODEX_CLI_VERSION: &str = ")[^"]+(";)', prof["codexCliVer"]),
            (r'(pub const CODEX_CLI_UA: &str = ")[^"]+(";)', prof["codexCliUa"]),
            (r'(pub const CODEX_VSCODE_UA: &str = ")[^"]+(";)', prof["codexVscodeUa"]),
            (r'(pub const CLAUDE_CLI_UA: &str = ")[^"]+(";)', prof["claudeCliUa"]),
            (r'(pub const OPENCODE_UA: &str = ")[^"]+(";)', prof["opencodeUa"]),
            (r'(pub const CHERRY_STUDIO_UA: &str = ")[^"]+(";)', prof["cherryStudioUa"]),
            (r'(pub const OPENAI_JS_UA: &str = ")[^"]+(";)', prof["openaiJsUa"]),
            (r'(pub const CURSOR_UA: &str = ")[^"]+(";)', prof["cursorUa"]),
            (r'(pub const CLINE_UA: &str = ")[^"]+(";)', prof["clineUa"]),
            (r'(pub const ROO_CODE_UA: &str = ")[^"]+(";)', prof["rooCodeUa"]),
            (r'(pub const KILO_CODE_UA: &str = ")[^"]+(";)', prof["kiloCodeUa"]),
            (r'(pub const COPILOT_UA: &str = ")[^"]+(";)', prof["copilotUa"]),
            (r'(pub const GROK_CLI_UA: &str = ")[^"]+(";)', prof["grokCliUa"]),
            (r'(pub const TRAE_UA: &str = ")[^"]+(";)', prof["traeUa"]),
            (r'(pub const QODER_UA: &str = ")[^"]+(";)', prof["qoderUa"]),
            (r'("x-stainless-package-version"\.to_string\(\), Value::String\(")[^"]+("\.to_string\(\)\))', prof["anthropicSdkVer"]),
        ]),
        ("web/src/modules/05-connectivity-probe.js", [
            (r"(var CLAUDE_CLI_VER = ')[^']+(';)", prof["claudeCliVer"]),
            (r"(var CODEX_CLI_VER = ')[^']+(';)", prof["codexCliVer"]),
            (r"(h\['x-stainless-package-version'\] = ')[^']+(';)", prof["anthropicSdkVer"]),
            (r"(')opencode/[0-9]+\.[0-9]+\.[0-9]+(')", prof["opencodeUa"]),
            (r"(')OpenAI/JS [0-9]+\.[0-9]+\.[0-9]+(')", prof["openaiJsUa"]),
        ]),
        ("web/src/modules/01-core-bridge-state.js", [
            (r"(\{ name: 'Claude CLI',[\s\S]{0,60}'User-Agent': ')[^']+(')", prof["claudeCliUa"]),
            (r"(\{ name: 'Codex CLI',[\s\S]{0,60}'User-Agent': ')[^']+(')", prof["codexCliUa"]),
            (r"(\{ name: 'OpenCode',[\s\S]{0,60}'User-Agent': ')[^']+(')", prof["opencodeUa"]),
            (r"(\{ name: 'Cherry Studio',[\s\S]{0,60}'User-Agent': ')[^']+(')", prof["cherryStudioUa"]),
        ]),
        ("web/src/modules/02-views-render.js", [
            (r'("User-Agent":")claude-cli/[0-9]+\.[0-9]+\.[0-9]+ \(external, cli\)(")', prof["claudeCliUa"]),
        ]),
        ("web/src/modules/03-adapters-refresh.js", [
            (r"(')OpenAI/JS [0-9]+\.[0-9]+\.[0-9]+(')", prof["openaiJsUa"]),
        ]),
        ("web/src/core/connectivity.ts", [
            (r"(export const DEFAULT_CODEX_UA = ')[^']+(';)", prof["codexCliUa"]),
        ]),
    ]
    drifts = []
    for rel_path, patterns in rules:
        full_p = os.path.join(ROOT, rel_path)
        if not os.path.isfile(full_p):
            continue
        orig = open(full_p, "r", encoding="utf-8").read()
        updated = orig
        for pat, want_val in patterns:
            def _sub(m, wv=want_val):
                return m.group(1) + wv + m.group(2)
            updated, cnt = re.subn(pat, _sub, updated)
            if cnt == 0:
                raise ValueError(f"ClientProfiles SSOT pattern missing in {rel_path}: {pat}")
        if updated != orig:
            if verify_only or check_only:
                drifts.append(rel_path)
            else:
                with open(full_p, "w", encoding="utf-8") as wf:
                    wf.write(updated)
    if drifts:
        raise ValueError("ClientProfiles drift vs web/src/client-profiles.json in: " + ", ".join(drifts) + " (run scripts/build-web.py)")


def assemble_native_checkin_bundles():
    if not (os.path.isfile(NATIVE_CORE) and os.path.isfile(NATIVE_AUTOCK_ENTRY) and os.path.isfile(NATIVE_ACT_ENTRY)):
        return None
    core_txt = open(NATIVE_CORE, "r", encoding="utf-8").read()
    sec_map = {}
    for m in re.finditer(r"// ==SECTION-BEGIN:([A-Za-z0-9_]+)==\n([\s\S]*?)\n// ==SECTION-END:\1==", core_txt):
        sec_map[m.group(1)] = m.group(2)

    def expand(entry_path):
        raw = open(entry_path, "r", encoding="utf-8").read()
        def repl(m):
            k = m.group(1)
            if k not in sec_map:
                raise ValueError(f"Missing CheckinPageEngine core section: {k}")
            return sec_map[k]
        return re.sub(r"/\* ==CHECKIN-CORE:([A-Za-z0-9_]+)== \*/", repl, raw)

    return {"autock": expand(NATIVE_AUTOCK_ENTRY), "act": expand(NATIVE_ACT_ENTRY)}


def _format_java_js_chunks(var_prefix, visibility, js_text, split_bytes=48000):
    b_all = js_text.encode("utf-8")
    if len(b_all) <= split_bytes:
        p1, p2 = js_text, ""
    else:
        approx = int(len(js_text) * (split_bytes / len(b_all)))
        split_at = js_text.rfind("function ", 0, approx)
        if split_at < len(js_text) // 4:
            split_at = approx
        p1, p2 = js_text[:split_at], js_text[split_at:]

    def emit_var(name, s):
        lines = [f"    {visibility}String {name} ="]
        step = 1800
        parts = []
        i = 0
        while i < len(s):
            j = min(len(s), i + step)
            if j < len(s):
                nl = s.rfind("\n", i, j)
                if nl > i + 200:
                    j = nl + 1
            parts.append(s[i:j])
            i = j
        if not parts:
            parts = [""]
        for idx, chunk in enumerate(parts):
            pfx = "            " if idx == 0 else "            + "
            sfx = ";" if idx == len(parts) - 1 else ""
            lines.append(pfx + json.dumps(chunk, ensure_ascii=False) + sfx)
        return "\n".join(lines)

    return emit_var(var_prefix + "_1", p1) + "\n" + emit_var(var_prefix + "_2", p2)


def _extract_java_region_js(java_src, begin_mk, end_mk):
    s = java_src.index(begin_mk)
    e = java_src.index(end_mk, s + len(begin_mk))
    sub = java_src[s:e]
    cut = sub.find("static String actJs()")
    if cut >= 0:
        sub = sub[:cut]
    return "".join(json.loads(l) for l in re.findall(r'"(?:\\.|[^"\\])*"', sub))


def sync_or_verify_native_checkin_js(verify_only, check_only, skip_syntax):
    bundles = assemble_native_checkin_bundles()
    if bundles is None:
        return
    if not skip_syntax:
        node_bin = shutil.which("node")
        for label, code in (("native/AUTOCK_JS", bundles["autock"]), ("native/ACT_JS", bundles["act"])):
            check_js_lexical_and_hazards(label, code)
            if node_bin:
                with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
                    tf.write(code)
                    tmp_p = tf.name
                try:
                    res = subprocess.run([node_bin, "--check", tmp_p], capture_output=True, text=True)
                    if res.returncode != 0:
                        raise ValueError(f"node --check failed for {label}:\n{res.stderr.strip()}")
                finally:
                    try:
                        os.unlink(tmp_p)
                    except OSError:
                        pass
    if check_only:
        return
    targets = [
        (LOGIN_ACTIVITY_JAVA, "// ==AUTOCK-JS-BEGIN==", "// ==AUTOCK-JS-END==", "AUTOCK_JS", "private static ", bundles["autock"], ""),
        (MAIN_ACTIVITY_JAVA, "// ==ACT-JS-BEGIN==", "// ==ACT-JS-END==", "ACT_JS", "static ", bundles["act"],
         "\n    static String actJs() { return ACT_JS_1 + ACT_JS_2; }\n    static String loginJs() { return LOGIN_JS; }\n    static String loginPwJs() { return LOGIN_PW_JS; }"),
    ]
    for jpath, bmk, emk, vpref, vis, expected_js, tail_java in targets:
        jsrc = open(jpath, "r", encoding="utf-8").read()
        cur_js = _extract_java_region_js(jsrc, bmk, emk)
        if verify_only:
            if cur_js != expected_js:
                raise ValueError(f"{os.path.relpath(jpath, ROOT)} {vpref} is out of sync with web/src/native/checkin-page-core.js (run scripts/build-web.py)")
        else:
            if cur_js != expected_js:
                s = jsrc.index(bmk) + len(bmk)
                e = jsrc.index(emk, s)
                gen_block = "\n" + _format_java_js_chunks(vpref, vis, expected_js) + tail_java + "\n    "
                with open(jpath, "w", encoding="utf-8") as jf:
                    jf.write(jsrc[:s] + gen_block + jsrc[e:])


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
    try:
        sync_or_verify_client_profiles(verify_only=verify_only, check_only=check_only)
    except ValueError as e:
        print(f"ERROR: ClientProfiles SSOT gate failed: {e}", file=sys.stderr)
        sys.exit(1)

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

    try:
        sync_or_verify_native_checkin_js(verify_only=verify_only, check_only=check_only, skip_syntax=skip_syntax)
    except ValueError as e:
        print(f"ERROR: Native CheckinPageEngine gate failed: {e}", file=sys.stderr)
        sys.exit(1)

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
