// Shared by every test that drives the real program: finds the exe, starts the browser
// driver, opens a study, takes screenshots, and cleans up.
//
// Each test gets its own ports, its own settings folder and its own study folder, and only
// ever stops the program it started. That is what lets run-app-tests.mjs run them side by side.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Builder } from 'selenium-webdriver';

export const windows = process.platform === 'win32';
const suffix = windows ? '.exe' : '';
export const exe = resolve(process.argv[2] ?? `target/release/hazwright${suffix}`);

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const freePort = () =>
  new Promise((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });

const answers = (url) => fetch(url).then((r) => r.ok, () => false);

const waitFor = async (what, ready, limit = 60000) => {
  for (const end = Date.now() + limit; Date.now() < end; await sleep(50)) if (await ready()) return;
  throw new Error(`${what} did not start within ${limit / 1000} s`);
};

/** Everything one app test needs. `name` labels its folder. */
export async function appTest(name) {
  const folder = mkdtempSync(join(tmpdir(), `hazwright-${name}-`));
  const shots = process.env.SHOTS ?? '';
  const [port, inner] = [await freePort(), await freePort()];
  const settings = join(folder, 'settings');
  mkdirSync(settings);
  // The program's own settings (recent studies, row spacing) stay inside this test's folder.
  // On Windows the driver reaches the program people download through a debugging port. A machine
  // setting asks for that port (see "Let the tests reach the program" in build.yml), because
  // WebView2 ignores the environment variable for it. Each run then writes down which port it got.
  const env = windows
    ? { ...process.env, WEBVIEW2_USER_DATA_FOLDER: settings }
    : { ...process.env, XDG_DATA_HOME: settings, XDG_CONFIG_HOME: settings, XDG_CACHE_HOME: settings };
  const driverProcess = windows
    ? spawn(process.env.NATIVE_DRIVER ?? 'msedgedriver.exe', [`--port=${port}`], { stdio: 'ignore' })
    : spawn(join(homedir(), '.cargo/bin/tauri-driver'), ['--port', `${port}`, '--native-port', `${inner}`], {
        stdio: 'ignore',
        env,
      });
  const portFile = join(settings, 'EBWebView', 'DevToolsActivePort');
  let debugging = '';
  let app;

  // Every test shares one desktop on Windows, and each window that opens takes the focus from
  // the others, which closes their menus. This tells the page that it always has the focus.
  const keepFocus = async () => {
    const session = (await test.driver.getSession()).getId();
    const answer = await fetch(`http://127.0.0.1:${port}/session/${session}/ms/cdp/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cmd: 'Emulation.setFocusEmulationEnabled', params: { enabled: true } }),
    });
    if (!answer.ok) throw new Error(`The page could not be told to keep the focus: ${await answer.text()}`);
  };

  const test = {
    folder,
    shots,
    driver: undefined,

    /** Makes a made-up study with one of hazwright-core's examples. */
    sample(file, example = 'sample') {
      const path = join(folder, file);
      const built = resolve(`target/release/examples/${example}${suffix}`);
      if (process.env.EXAMPLES_BUILT && existsSync(built)) execFileSync(built, [path]);
      else execFileSync('cargo', ['run', '-q', '--release', '-p', 'hazwright-core', '--example', example, '--', path]);
      return path;
    },

    /** Starts the program, with a study or without, and returns the driver. */
    async open(file) {
      const args = file ? [file] : [];
      if (windows) {
        rmSync(portFile, { force: true });
        app = spawn(exe, args, { stdio: 'ignore', env });
        await waitFor('Hazwright, or its debugging port,', async () => {
          try {
            debugging = `127.0.0.1:${readFileSync(portFile, 'utf8').split('\n')[0].trim()}`;
          } catch {
            return false; // not there yet, or still being written
          }
          const pages = await fetch(`http://${debugging}/json/list`).then((r) => r.json(), () => []);
          return pages.some((p) => p.type === 'page');
        });
      }
      await waitFor('The browser driver', () => answers(`http://127.0.0.1:${port}/status`));
      test.driver = await new Builder()
        .usingServer(`http://127.0.0.1:${port}`)
        .withCapabilities(
          windows
            ? { browserName: 'webview2', 'ms:edgeOptions': { debuggerAddress: debugging } }
            : { browserName: 'wry', 'tauri:options': { application: exe, args } },
        )
        .build();
      if (windows) await keepFocus();
      return test.driver;
    },

    /** Waits a moment, and then for as long as the program is still saving. A busy machine
     *  can take seconds over a save, so a fixed wait alone fails now and then. */
    async pause(ms) {
      await sleep(ms);
      const working = () =>
        test.driver.executeScript('return "working" in document.documentElement.dataset').catch(() => false);
      const end = Date.now() + 15000;
      // Twice in a row, because one save can start the next.
      for (let quiet = 0; quiet < 2 && Date.now() < end; await sleep(25)) quiet = (await working()) ? 0 : quiet + 1;
    },

    /** Types a path into the native file box that has just opened, and accepts it. Linux only. */
    async answerFileBox(path) {
      const xdotool = (...args) => execFileSync('xdotool', args);
      await test.pause(1500);
      // With no window manager under xvfb, the box has to be given the keyboard.
      xdotool('search', '--sync', '--onlyvisible', '--name', '^(Open|Save) File$', 'windowfocus', '--sync');
      xdotool('key', 'ctrl+l', 'ctrl+a');
      xdotool('type', '--delay', '5', path);
      await test.pause(500);
      xdotool('key', 'Return');
      await test.pause(500);
    },

    /** Stops this test's program as if the power had gone, and no one else's. */
    kill() {
      try {
        if (windows) execFileSync('taskkill', ['/F', '/T', '/PID', `${app?.pid}`], { stdio: 'ignore' });
        else execFileSync('pkill', ['-9', '-f', `^${exe} ${folder}`]);
      } catch {
        // already closed
      }
    },

    async shot(name) {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      writeFileSync(join(shots, `${name}.png`), await test.driver.takeScreenshot(), 'base64');
    },

    async close() {
      // What the window showed at the end, which is what matters when a test failed.
      await test.shot('last').catch(() => {});
      if (windows) test.kill();
      await test.driver?.quit().catch(() => {});
      test.kill();
      driverProcess.kill();
      if (process.env.KEEP) return;
      try {
        rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch {
        // Windows may briefly keep the study open while the program exits.
      }
    },
  };
  return test;
}
