import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const modDir = path.join(ROOT, 'web/src/modules');
const files = fs.readdirSync(modDir).filter((f) => f.endsWith('.js')).sort();

const sources = files.map((f) => ({ file: f, src: fs.readFileSync(path.join(modDir, f), 'utf8') }));
const allSrc = sources.map((s) => s.src).join('\n');

// Collect all declared functions, vars, and window.<name> exports across all web modules
const declared = new Set([
  // Standard JS / Web / Browser globals
  'Object', 'Array', 'Function', 'String', 'Number', 'Boolean', 'Symbol', 'BigInt', 'Math', 'Date', 'RegExp', 'Error',
  'Map', 'Set', 'WeakMap', 'WeakSet', 'Promise', 'Proxy', 'Reflect', 'JSON', 'Intl', 'URL', 'URLSearchParams',
  'TextEncoder', 'TextDecoder', 'Blob', 'File', 'FileReader', 'FormData', 'Headers', 'Request', 'Response', 'AbortController',
  'Event', 'CustomEvent', 'MutationObserver', 'IntersectionObserver', 'ResizeObserver', 'PerformanceObserver',
  'fetch', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask',
  'requestAnimationFrame', 'cancelAnimationFrame', 'requestIdleCallback', 'cancelIdleCallback',
  'structuredClone', 'atob', 'btoa', 'getComputedStyle', 'matchMedia', 'crypto', 'SubtleCrypto',
  'HTMLElement', 'Element', 'Node', 'Document', 'Window', 'XMLHttpRequest', 'WebSocket', 'Worker',
  'CSS', 'Notification', 'SpeechSynthesisUtterance', 'AudioContext', 'webkitAudioContext',
  'eval', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURI', 'decodeURI', 'encodeURIComponent', 'decodeURIComponent',
  // Common local parameter/variable names checked with typeof x === 'function'
  'fn', 'cb', 'callback', 'handler', 'listener', 'resolve', 'reject', 'onDone', 'onFinish', 'onError', 'onProgress',
  'onSuccess', 'onFail', 'onCancel', 'onClose', 'onClick', 'onConfirm', 'onOk', 'onSelect', 'onChange', 'onResult',
  'predicate', 'filter', 'mapper', 'getter', 'setter', 'runner', 'loader', 'fetcher', 'render', 'next', 'done', 'ok',
  'cleanup', 'abort', 'cancel', 'isAborted', 'shouldAbort', 'emit', 'log', 'notify', 'update', 'refresh', 'action',
  'x', 'y', 'v', 'f', 'g', 'h', 'p', 'r', 't', 'val', 'opt', 'opts', 'item', 'el', 'target', 'orig', 'prev', 'cur',
  'task', 'job', 'step', 'hook', 'check', 'verify', 'parse', 'format', 'compare', 'sort', 'match', 'test', 'init',
  'start', 'stop', 'open', 'close', 'show', 'hide', 'apply', 'run', 'exec', 'send', 'post', 'get', 'put', 'del',
  'custom', 'fallback', 'override', 'wrap', 'unwrap', 'build', 'create', 'make', 'factory', 'ctor', 'cls',
  'onTick', 'onChunk', 'onDelta', 'onData', 'onEnd', 'onMsg', 'onEvent', 'onOpen', 'onReady', 'onUpdate', 'onState',
  'onRetry', 'onStep', 'onItem', 'onRow', 'onCard', 'onTab', 'onPage', 'onSwitch', 'onSave', 'onLoad', 'onDelete',
  'onBefore', 'onAfter', 'after', 'before', 'then', 'catch', 'finally', 'toString', 'valueOf',
]);

for (const re of [
  /\bfunction\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\(/g,
  /\b(?:var|let|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/g,
  /\bwindow\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=/g,
  /\bself\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=/g,
]) {
  let m;
  while ((m = re.exec(allSrc)) !== null) {
    declared.add(m[1]);
  }
}

// Also collect function parameter names per file to avoid flagging local parameters
function collectLocalParams(src) {
  const locals = new Set();
  const fnRe = /function(?:\s+[A-Za-z_$][A-Za-z0-9_$]*)?\s*\(([^)]*)\)/g;
  let m;
  while ((m = fnRe.exec(src)) !== null) {
    for (const part of m[1].split(',')) {
      const name = part.replace(/\/\*[\s\S]*?\*\//g, '').replace(/=.*$/, '').trim();
      if (/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name)) locals.add(name);
    }
  }
  return locals;
}

const deadGuards = [];
const guardRe = /\btypeof\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:===?|!==?)\s*['"]function['"]/g;

for (const { file, src } of sources) {
  const localParams = collectLocalParams(src);
  // Strip comments and string literals? Just skip single-line // comments cleanly line-by-line
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*\/\//.test(line) || /^\s*\*/.test(line)) continue;
    guardRe.lastIndex = 0;
    let m;
    while ((m = guardRe.exec(line)) !== null) {
      const ident = m[1];
      if (!declared.has(ident) && !localParams.has(ident)) {
        deadGuards.push(`${file}:${i + 1} -> typeof ${ident} === 'function'`);
      }
    }
  }
}

assert.deepEqual(
  deadGuards,
  [],
  `Found dead typeof function guards referencing undefined identifiers:\n  ${deadGuards.join('\n  ')}`
);

console.log(`dead-typeof-guard: PASS (${files.length} modules scanned, 0 dead typeof guards)`);
