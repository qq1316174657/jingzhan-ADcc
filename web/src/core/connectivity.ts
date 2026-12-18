import { buildClientHeadersViaRust } from './protocol';

export const DEFAULT_CODEX_UA = 'codex_cli_rs/0.178.0 (Linux 6.6.0; aarch64) xterm-256color';
export const DEFAULT_CLAUDE_UA = 'claude-cli/2.1.337 (external, cli)';
export const DEFAULT_OPENCODE_UA = 'opencode/2.4.1';

export function resolveHeadersForProbe(
  ua: string,
  shape: 'chat' | 'responses' | 'messages' | 'gemini',
  sessionId = '',
  stripBeta = false,
  uid = '',
  veloera = false
): Record<string, string> {
  const rustHeaders = buildClientHeadersViaRust(ua, shape, sessionId, stripBeta, uid, veloera);
  if (rustHeaders) return rustHeaders;
  return ua ? { 'User-Agent': ua } : {};
}
