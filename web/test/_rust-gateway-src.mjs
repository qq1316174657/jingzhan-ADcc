import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * Reads the complete Rust gateway module source regardless of whether it is
 * stored as a directory module (rust-core/src/gateway/*.rs) or legacy single file.
 */
export function readRustGatewaySource() {
  const dir = path.join(ROOT, 'rust-core/src/gateway');
  if (fs.existsSync(dir) && fs.statSync(dir).isDirectory()) {
    return fs.readdirSync(dir)
      .filter((f) => f.endsWith('.rs'))
      .sort()
      .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))
      .join('\n');
  }
  return fs.readFileSync(path.join(ROOT, 'rust-core/src/gateway.rs'), 'utf8');
}
