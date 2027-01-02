import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const J = path.join(ROOT, 'native-patch/src/com/adcc/relaypreview');
const read = (p) => fs.readFileSync(p, 'utf8');

let pass = 0;
function ok(cond, msg) {
  assert.ok(cond, msg);
  pass++;
}

for (const cls of ['VaultDelegate.java', 'GatewayDelegate.java', 'WebLoginDelegate.java', 'SyncBackupDelegate.java']) {
  ok(fs.existsSync(path.join(J, cls)), `Wave2 delegate exists: ${cls}`);
}

const ma = read(path.join(J, 'MainActivity.java'));
const br = read(path.join(J, 'BridgeRegistry.java'));
const wk = read(path.join(J, 'WorkspaceKit.java'));

ok(ma.includes('VaultDelegate.putStore(') && ma.includes('GatewayDelegate.isSupportedCommand(')
  && ma.includes('WebLoginDelegate.isSessionWorkFresh(') && ma.includes('SyncBackupDelegate.isDecryptedBackupOversize('),
  'MainActivity delegates core logic to all 4 internal delegates');

for (const dead of ['shellRun', 'sandboxRunJs', 'sandboxRunPy', 'openNativePreview', 'wsWriteFile', 'wsDeleteFile', 'netWebSearchEx', 'httpStreamStart']) {
  ok(!ma.includes(`public void ${dead}(`) && !br.includes(`"MainActivity.${dead}"`),
    `Retired high-risk bridge removed from MainActivity & BridgeRegistry: ${dead}`);
}

ok(wk.includes('isDisallowedHostLiteral') && wk.includes('listAllWorkspaceArchivesForMigration') && wk.includes('listChatDraftsJson'),
  'WorkspaceKit SSRF guards and legacy SQLite migration helpers preserved');

console.log(`wave2-native-delegates ${pass}/${pass}`);
