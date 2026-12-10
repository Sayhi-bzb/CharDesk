import { spawn } from 'node:child_process';
import { BridgeError, cancelled, isWrite, unknownExecution } from './protocol.mjs';

export function callLocal(name, input, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(cancelled()); return; }
    const { canvasId, ...parameters } = input;
    const child = spawn(process.env.CHARDESK_BINARY || 'chardesk', ['canvas', name.replace(/^canvas_/, ''), ...(canvasId ? ['--session', canvasId] : []), '--json'], { stdio: ['pipe', 'pipe', 'pipe'], signal });
    const failure = (message, wasCancelled = false) => child.pid && isWrite(name, input)
      ? unknownExecution(message)
      : wasCancelled ? cancelled() : new BridgeError('local_operation_failed', message);
    let output = '', size = 0;
    child.stdout.on('data', data => { size += data.length; if(size > 1024*1024) child.kill(); else output += data; });
    child.stderr.resume();
    child.on('error', (error) => reject(failure(error.message, signal?.aborted)));
    child.on('close', () => {
      try {
        const result = JSON.parse(output);
        if (!result || typeof result !== 'object' || Array.isArray(result) || size > 1024*1024) throw new Error();
        resolve(result);
      } catch {
        reject(failure('Local CharDesk is unavailable or returned an invalid result. Check CHARDESK_BINARY.', signal?.aborted));
      }
    });
    child.stdin.on('error', () => {});
    child.stdin.end(JSON.stringify(parameters));
  });
}
