import { DismissablesService } from 'services/dismissables';
import { remote } from 'webdriverio';

import { getApiClient } from '../api-client';
import { closeWindow, focusChild, focusMain, waitForLoader } from '../modules/core';
import { sleep } from '../sleep';

import { ChromedriverProcess } from './chromedriver-process';
import {
  initializeTasks,
  ITestExecutionContext,
  killElectronInstances,
  testFn,
  waitForElectronInstancesExist,
  waitForLogFileHandlesReleased,
} from './runner-utils';

export const test = testFn; // the overridden "test" function

// Enable for verbose debugging output. This does two things:
// Enable Chromedriver logging to chromedriver.log
// Enable Webdriver logging to test output
const CHROMEDRIVER_DEBUG = process.env.CHROMEDRIVER_DEBUG === '1';

class Application {
  client: WebdriverIO.Browser;
  private driver?: ChromedriverProcess;

  constructor(public options: Parameters<typeof remote>[0]) { }

  async start(cacheDir: string, chromedriverLogging = false) {
    if (this.driver) return;
    const chromedriverArgs: string[] = [];

    if (CHROMEDRIVER_DEBUG) {
      chromedriverArgs.push('--verbose');
      chromedriverArgs.push('--log-path=chromedriver.log');
    } else if (chromedriverLogging) {
      chromedriverArgs.push('--log-path=chromedriver.log');
    }

    this.driver = new ChromedriverProcess(undefined, chromedriverArgs);
    try {
      await this.driver.start(require(path.join(__dirname, '..', '..', '..', '..', 'bin', 'e2e-environment'))
        .createE2eEnvironment(process.env, cacheDir));
      this.client = await remote({
        ...this.options,
        hostname: '127.0.0.1',
        port: this.driver.port,
        // A failed session may leave Electron alive. Never retry against the same profile
        // until the owned process tree has been stopped.
        connectionRetryCount: 0,
      });
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  async stop() {
    if (!this.driver) return;
    await this.driver.stop();
    this.driver = undefined;
  }
}

const path = require('path');
const fs = require('fs');
const os = require('os');

const afterStartCallbacks: ((t: TExecutionContext) => any)[] = [];
export function afterAppStart(cb: (t: TExecutionContext) => any) {
  afterStartCallbacks.push(cb);
}

let testContext: TExecutionContext;
export function setContext(t: TExecutionContext) {
  testContext = t;
}
export function getContext(): TExecutionContext {
  return testContext;
}
export function getApp() {
  return getContext().context.app;
}

interface ITestRunnerOptions {
  skipOnboarding?: boolean;
  restartAppAfterEachTest?: boolean;
  appArgs?: string;
  implicitTimeout?: number;
  chromeDriverLogging?: boolean;

  /**
   * Called after cache directory is created but before
   * the app is started.  This is useful for setting up
   * some known state in the cache directory before the
   * app starts up and loads it.
   */
  beforeAppStartCb?(t: any): Promise<any>;
}

const DEFAULT_OPTIONS: ITestRunnerOptions = {
  skipOnboarding: true,
  restartAppAfterEachTest: true,
  implicitTimeout: 1000, // テスト時間短縮のために 2000 -> 1000 にしてみたが、問題が出たら戻す
} as const;

export interface ITestContext {
  cacheDir: string;
  app: Application;
}

export type TExecutionContext = ITestExecutionContext;

let startAppFn: (t: TExecutionContext, reuseCache?: boolean) => Promise<any>;
let stopAppFn: (t: TExecutionContext, clearCache?: boolean) => Promise<any>;

export async function startApp(t: TExecutionContext, reuseCache = false) {
  return startAppFn(t, reuseCache);
}

export async function stopApp(t: TExecutionContext, clearCache?: boolean) {
  return stopAppFn(t, clearCache);
}

export async function restartApp(t: TExecutionContext): Promise<Application> {
  await stopAppFn(t, false);
  return await startAppFn(t, true);
}

export function useWebdriver(options: ITestRunnerOptions = {}) {
  options = Object.assign({}, DEFAULT_OPTIONS, options);
  let appIsRunning = false;
  // let context: any = null;
  let app: Application;
  let testPassed = false;
  let failMsg = '';
  let lastCacheDir: string;

  startAppFn = async function startApp(
    t: TExecutionContext,
    reuseCache = false,
  ): Promise<Application> {
    if (!reuseCache) {
      lastCacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'n-air-test'));
    }
    t.context.cacheDir = lastCacheDir;
    const appArgs = options.appArgs ? options.appArgs.split(' ') : [];

    app = t.context.app = new Application({
      logLevel: CHROMEDRIVER_DEBUG ? 'debug' : 'silent',
      capabilities: {
        browserName: 'chrome',
        // Electron's ChromeDriver does not provide a stable WebDriver BiDi
        // session while application windows are being created and replaced.
        'wdio:enforceWebDriverClassic': true,
        'goog:chromeOptions': {
          binary: require('electron'),
          args: [
            ...appArgs,
            '--app=test-main.js',
            `--user-data-dir=${path.join(t.context.cacheDir, 'nair-client')}`,
          ],
        },
      },
    });
    setContext(t);

    if (options.beforeAppStartCb) await options.beforeAppStartCb(t);

    await t.context.app.start(t.context.cacheDir, options.chromeDriverLogging);

    // Disable CSS transitions while running tests to allow for eager test clicks
    const disableTransitionsCode = `
      const disableAnimationsEl = document.createElement('style');
      disableAnimationsEl.textContent =
        '*{ transition: none !important; transition-property: none !important; animation: none !important }';
      document.head.appendChild(disableAnimationsEl);
    `;
    await focusMain();

    // await t.context.app.webContents.executeJavaScript(disableTransitionsCode);
    await app.client.execute(disableTransitionsCode);
    await focusMain();

    // Wait up to 2 seconds before giving up looking for an element.
    // This will slightly slow down negative assertions, but makes
    // the tests much more stable, especially on slow systems.
    // t.context.app.client.timeouts('implicit', 2000);
    await t.context.app.client.setTimeout({ implicit: options.implicitTimeout });

    // await sleep(100000);

    // Pretty much all tests except for onboarding-specific
    // tests will want to skip this flow, so we do it automatically.
    await waitForLoader();
    if (options.skipOnboarding) {
      await t.context.app.client.$('.onboarding-step').waitForExist({ timeout: 10000 });
      await t.context.app.client.$('[data-test="Skip"]').click();

      // This will only show up if OBS is installed
      if (await t.context.app.client.$('[data-test="Skip"]').isExisting()) {
        await t.context.app.client.$('[data-test="Skip"]').click();
      }
    } else {
      // Wait for the connect screen before moving on
      await t.context.app.client.$('[data-test="NiconicoSignup"]').isExisting();
    }

    // disable the popups that prevents context menu to be shown
    const client = await getApiClient();
    const dismissablesService = client.getResource<DismissablesService>('DismissablesService');
    dismissablesService.dismissAll();

    // disable animations in the child window
    await focusChild();

    // await t.context.app.webContents.executeJavaScript(disableTransitionsCode);
    await app.client.execute(disableTransitionsCode);
    await focusMain();

    // context = t.context;
    appIsRunning = true;

    for (const callback of afterStartCallbacks) {
      await callback(t);
    }

    return app;
  };

  stopAppFn = async function stopApp(t: TExecutionContext, clearCache = true) {
    try {
      await closeWindow('main');
      await waitForElectronInstancesExist();
    } catch (e) {
      fail('Crash on shutdown');
      console.error(e);
    } finally {
      await app.stop();
      appIsRunning = false;
    }
    await killElectronInstances();

    // Wait for obs_backend.exe to exit before attempting cleanup.
    // This ensures its private stderr log is closed
    // before fs.rmSync attempts deletion.
    await waitForLogFileHandlesReleased();

    appIsRunning = false;

    if (!clearCache) return;

    // Retry logic for cleanup to handle locked files
    const maxRetries = 30;
    const retryDelay = 100;
    for (let i = 0; i < maxRetries; i++) {
      try {
        fs.rmSync(lastCacheDir, { recursive: true, force: true });
        break;
      } catch (e) {
        if (i === maxRetries - 1) throw e;
        await sleep(retryDelay);
      }
    }
  };

  test.beforeEach(async (t) => {
    testPassed = false;

    t.context.app = app;
    if (options.restartAppAfterEachTest || !appIsRunning) {
      await initializeTasks();
      try {
        await startApp(t);
      } catch (error) {
        appIsRunning = false;
        const cleanupSteps = [
          () => app.stop(),
          killElectronInstances,
          waitForElectronInstancesExist,
          waitForLogFileHandlesReleased,
        ];
        for (const cleanup of cleanupSteps) {
          try {
            await cleanup();
          } catch (cleanupError) {
            console.error('Failed to clean up after application startup failure:', cleanupError);
          }
        }
        throw error;
      }
    } else {
      // Set the cache dir to what it previously was, since we are re-using it
      t.context.cacheDir = lastCacheDir;
    }
  });

  test.afterEach.always(async (t) => {
    testPassed = !t.failed;

    // wrap in try/catch for the situation when we have a crash
    // so we still can read the logs after the crash
    try {
      if (options.restartAppAfterEachTest) {
        if (appIsRunning) {
          try {
            const client = await getApiClient();
            try {
              await client.unsubscribeAll();
            } finally {
              client.disconnect();
            }
          } finally {
            await stopAppFn(t, !t.failed);
            if (t.failed) console.error('Failed test profile retained locally:', t.context.cacheDir);
          }
        }
      }
    } catch (e) {
      fail('Test finalization failed');
      console.error(e);
    }

    if (!t.failed && !testPassed) {
      fail();
      t.fail(failMsg);
    }
  });

  test.after.always(async (t) => {
    if (appIsRunning) await stopAppFn(t);
  });

  /**
   * mark tests as failed
   */
  function fail(msg?: string) {
    testPassed = false;
    if (msg) failMsg = msg;
  }
}
