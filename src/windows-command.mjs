import { exec, spawnSync } from 'node:child_process';
import path from 'node:path';

// Embedded in standalone generated verifiers as well as used by verify-hook.
// Terminate the command tree before cmd.exe can orphan processes on timeout.
export function runWindowsCommand(cmd, cwd, timeout, maxBuffer, env = process.env) {
  return new Promise((resolve) => {
    let timedOut = false;
    const child = exec(cmd, {
      cwd, windowsHide: true, maxBuffer, env,
    }, (error, stdout, stderr) => {
      clearTimeout(timer);
      if (timedOut) error = { code: 'ETIMEDOUT', message: 'Command timed out' };
      else if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') error.code = 'ENOBUFS';
      resolve({ status: timedOut ? null : child.exitCode, signal: child.signalCode, error, stdout, stderr });
    });
    child.stdin.end();
    const timer = timeout > 0 && setTimeout(() => {
      if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
      timedOut = true;
      const taskkill = path.join(process.env.SystemRoot, 'System32', 'taskkill.exe');
      const result = spawnSync(taskkill, ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true, timeout: 5000, stdio: 'ignore',
      });
      if (result.status !== 0) child.kill();
    }, timeout);
  });
}
