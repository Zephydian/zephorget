import { spawn } from 'node:child_process';

export function openInBrowser(url: string) {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]] as const
    : process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] as const
      : ['xdg-open', [url]] as const;
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref();
}
