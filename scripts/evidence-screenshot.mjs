// Evidence screenshot: boots the local server (which serves the built SPA
// from dist/) and captures the page through Electron. Run under a virtual
// display:
//
//   xvfb-run -a npx electron --no-sandbox scripts/evidence-screenshot.mjs /tmp/evidence/after.png
//
// Usage: npx electron --no-sandbox scripts/evidence-screenshot.mjs <output.png> [--path /journal]
// Plain JS only: Electron's embedded Node does not strip TS types.
import { spawn } from 'node:child_process';
import { mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const thisScript = fileURLToPath(import.meta.url);

// Electron кладёт в process.argv ВСЕ аргументы CLI (включая --no-sandbox и
// путь к самому скрипту): вычитаем свои аргументы сами.
const userArgs = process.argv.filter(
  (arg, index) => index !== 0 && resolve(arg) !== thisScript,
);
const positionalArgs = userArgs.filter((arg) => !arg.startsWith('-'));
const outPath = positionalArgs[0] ?? '/tmp/evidence/screenshot.png';
const pathArgIndex = userArgs.indexOf('--path');
const pagePath = pathArgIndex !== -1 ? (userArgs[pathArgIndex + 1] ?? '/') : '/';
const port = Number(process.env.PORT ?? 3101);
const url = `http://127.0.0.1:${port}${pagePath}`;

// Аварийный выход через app.exit: process.exit в main-процессе Electron
// оставляет зомби-процессы, и xvfb-run никогда не возвращается.
function bail(message) {
  console.error(message);
  app.exit(1);
}

const ready = app.whenReady();

if (!existsSync(resolve(repoRoot, 'dist/index.html'))) {
  // Не bail: «до»-состояние репозитория (без собранного SPA) — тоже
  // валидный кадр для evidence, сервер тогда отдаёт только API.
  console.warn('dist/index.html not found — run `npm run build` first; capturing API-only state.');
}

ready
  .then(main)
  .then(() => {
    setTimeout(() => app.exit(process.exitCode ?? 0), 300);
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
    app.exit(1);
  });

// Внутри Electron process.execPath — сам Electron, а не Node: сервер
// нужно поднимать именно системным node.
function startServer() {
  return spawn(
    'node',
    [resolve(repoRoot, 'node_modules/tsx/dist/cli.mjs'), resolve(repoRoot, 'server/index.ts')],
    {
      cwd: repoRoot,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
      stdio: 'inherit',
    },
  );
}

async function waitForHealth(attempts = 60) {
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      // сервер ещё поднимается
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error('server did not become healthy in time');
}

async function main() {
  const server = startServer();
  try {
    await waitForHealth();
    mkdirSync(dirname(outPath), { recursive: true });

    const win = new BrowserWindow({ width: 1280, height: 800, show: false, useContentSize: true });
    await win.loadURL(url);
    await new Promise((resolve) => setTimeout(resolve, 1500)); // график/шрифты дорисовываются
    const image = await win.webContents.capturePage();
    writeFileSync(outPath, image.toPNG());
    console.log(`saved: ${outPath}`);
  } finally {
    server.kill('SIGTERM');
  }
}
