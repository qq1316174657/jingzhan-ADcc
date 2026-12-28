#!/usr/bin/env python3
"""J-03 bridge registry regression: every @JavascriptInterface method must be
registered in BridgeRegistry.java with a policy category; SENSITIVE methods
must contain a lock guard (direct, rejectIfLockedWs, or delegate to a guarded
entry). Unregistered = default-deny at runtime and FAIL here.
Run: python3 scripts/test-bridge-registry.py [root]"""
import pathlib, re, sys

root = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else pathlib.Path(__file__).resolve().parent.parent
reg_path = root / "native-patch/src/com/adcc/relaypreview/BridgeRegistry.java"
if not reg_path.is_file():
    print("FAIL: BridgeRegistry.java missing (default-deny registry not implemented)")
    sys.exit(1)
reg = reg_path.read_text(encoding="utf-8")
registered = {}
for m in re.finditer(r'put\("([^"]+)",\s*(PUBLIC|CLEANUP|LOCK_CONTROL|SENSITIVE|INTERNAL_NONCE)\)', reg):
    registered[m.group(1)] = m.group(2)
if not registered:
    print("FAIL: registry empty")
    sys.exit(1)

# Delegates whose target performs the lock check / callback delivery.
DELEGATES = {
    "httpFetch": "fetchInternal", "httpFetchEx": "fetchInternal",
    "sessionFetch": "fetchInternal", "sessionFetchEx": "fetchInternal",
    "sessionFetchEx2": "fetchInternal", "webAct": "webActEx",
    "webLogin": "webLoginEx", "webLoginEx": "webLoginEx2",
    "openWeb": "openWebEx", "openWebEx": "openWebAcct",
    "netWebSearch": "netWebSearchEx", "connApiFetch": "connApiFetchEx",
    "downloadUrlToDownloads": "downloadUrlToDownloadsEx",
    "wsPickAttachFiles": "wsPickAttachFilesEx",
    "gatewayInvokeAsync": "gatewayInvoke",
    "saveWebDavConfig": "saveWebDavConfigEx",
    "exportBackupFile": "exportBackupFileEx",
}
errors = []
seen = set()
for java in sorted((root / "native-patch/src").rglob("*.java")):
    text = java.read_text(encoding="utf-8")
    cls = java.stem
    parts = re.split(r"@JavascriptInterface", text)
    for part in parts[1:]:
        m = re.search(r"public\s+([\w<>\[\]]+)\s+(\w+)\s*\(", part)
        if not m:
            continue
        name = m.group(2)
        key = f"{cls}.{name}"
        seen.add(key)
        cat = registered.get(key)
        if cat is None:
            errors.append(f"UNREGISTERED bridge method {key} (default-deny would block it)")
            continue
        if cat == "SENSITIVE":
            body = part[:4000]
            guarded = ("isSensitiveActionBlockedByLock" in body or "rejectIfLocked" in body
                       or "bridgeAllowed" in body
                       or (name in DELEGATES and DELEGATES[name] in body))
            if not guarded:
                errors.append(f"SENSITIVE bridge {key} has no lock guard")
for key in sorted(set(registered) - seen):
    errors.append(f"STALE registry entry {key} (no such bridge method)")
if errors:
    print("FAIL bridge registry:")
    for e in errors:
        print(" -", e)
    sys.exit(1)
print(f"OK bridge registry: {len(seen)} bridge methods registered, "
      f"{sum(1 for v in registered.values() if v=='SENSITIVE')} sensitive all guarded")
