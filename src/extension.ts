/**
 * Antigravity Retry — VS Code Extension
 *
 * Strategy (automatic, no setup required):
 *  1. Try CDP with auto port discovery (works on Cursor, VSCode, some Antigravity builds)
 *  2. If CDP unavailable → use Windows UI Automation (works on any Windows IDE)
 *  3. Status bar button to toggle on/off
 */
import * as vscode from 'vscode';
import * as os from 'os';
import { CDPHandler } from './services/CDPHandler';
import { UIAutomationService } from './services/UIAutomationService';

let cdpHandler: CDPHandler | undefined;
let uiaService: UIAutomationService | undefined;
let statusBarItem: vscode.StatusBarItem;
let outputChannel: vscode.OutputChannel;
let isActive = false;
let activeMethod: 'cdp' | 'uia' | null = null;

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  outputChannel = vscode.window.createOutputChannel('Antigravity Retry');

  const logCallback = (message: string, type: 'info' | 'success' | 'error' | 'warning') => {
    const prefix = type === 'error' ? '❌' : type === 'success' ? '✅' : type === 'warning' ? '⚠️' : 'ℹ️';
    outputChannel.appendLine(`${prefix} ${message}`);
  };

  cdpHandler = new CDPHandler();
  cdpHandler.setLogCallback(logCallback);

  uiaService = new UIAutomationService();
  uiaService.setLogCallback(logCallback);

  // Status bar button
  statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  statusBarItem.command = 'antigravityRetry.toggle';
  setStatusBar(false);
  statusBarItem.show();

  context.subscriptions.push(
    vscode.commands.registerCommand('antigravityRetry.toggle', toggle),
    vscode.commands.registerCommand('antigravityRetry.start', () => start()),
    vscode.commands.registerCommand('antigravityRetry.stop', stop),
    vscode.commands.registerCommand('antigravityRetry.showLog', () => outputChannel.show()),
    // Legacy aliases
    vscode.commands.registerCommand('antigravityAutoRetry.start', () => start()),
    vscode.commands.registerCommand('antigravityAutoRetry.stop', stop),
    vscode.commands.registerCommand('antigravityAutoRetry.toggle', toggle),
    vscode.commands.registerCommand('antigravityAutoRetry.showLog', () => outputChannel.show()),
    statusBarItem,
    outputChannel
  );

  // Auto-start if configured
  const config = vscode.workspace.getConfiguration('antigravitySync');
  if (config.get('autoStartRetry', false)) {
    outputChannel.appendLine('ℹ️ Auto-starting...');
    setTimeout(() => start(true), 2000);
  }
}

export function deactivate(): void {
  cdpHandler?.stop();
  uiaService?.stop();
}

function setStatusBar(active: boolean, method?: 'cdp' | 'uia'): void {
  if (active) {
    const tag = method === 'cdp' ? ' [CDP]' : method === 'uia' ? ' [UIA]' : '';
    statusBarItem.text = `$(sync~spin) Auto Retry: ON${tag}`;
    statusBarItem.tooltip = 'Antigravity Retry is active — click to stop';
    statusBarItem.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
  } else {
    statusBarItem.text = '$(sync-ignored) Auto Retry';
    statusBarItem.tooltip = 'Click to start Auto Retry';
    statusBarItem.backgroundColor = undefined;
  }
}

async function toggle(): Promise<void> {
  isActive ? await stop() : await start();
}

/**
 * Start auto-retry.
 * Tries CDP first (auto port discovery), then UIAutomation on Windows.
 * No user configuration required.
 */
async function start(silent = false): Promise<void> {
  if (!cdpHandler || !uiaService || isActive) return;

  outputChannel.appendLine('--- Antigravity Retry: Starting ---');

  const pollMs = (vscode.workspace.getConfiguration('antigravitySync').get<number>('autoRetryInterval', 5)) * 1000;

  // ── Step 1: Try CDP with auto port discovery ──────────────────────────────
  outputChannel.appendLine('ℹ️ Attempting CDP connection (auto port scan)...');
  const cdpAvailable = await cdpHandler.isCDPAvailable();

  if (cdpAvailable) {
    const started = await cdpHandler.start({ pollInterval: pollMs, autoRunEnabled: false });
    if (started) {
      isActive = true;
      activeMethod = 'cdp';
      setStatusBar(true, 'cdp');
      if (!silent) vscode.window.showInformationMessage('✅ Auto Retry active via CDP!');
      outputChannel.appendLine('✅ Running via CDP');

      // Re-inject on page reloads
      setInterval(() => {
        if (isActive && activeMethod === 'cdp') {
          cdpHandler!.start({ pollInterval: pollMs, autoRunEnabled: false });
        }
      }, 60000);
      return;
    }
  }

  outputChannel.appendLine('⚠️ CDP not available. Trying UI Automation...');

  // ── Step 2: Try UI Automation (Windows) ───────────────────────────────────
  if (os.platform() === 'win32') {
    const uiaStarted = await uiaService.start(pollMs);
    if (uiaStarted) {
      isActive = true;
      activeMethod = 'uia';
      setStatusBar(true, 'uia');
      if (!silent) vscode.window.showInformationMessage('✅ Auto Retry active via UI Automation!');
      outputChannel.appendLine('✅ Running via UI Automation');
      return;
    }
  }

  // ── Step 3: Nothing worked ─────────────────────────────────────────────────
  outputChannel.appendLine('❌ Could not start. No CDP port found and UI Automation unavailable.');
  if (!silent) {
    const choice = await vscode.window.showErrorMessage(
      'Auto Retry could not start. Check the log for details.',
      'Show Log'
    );
    if (choice === 'Show Log') outputChannel.show();
  }
}

async function stop(): Promise<void> {
  if (activeMethod === 'cdp') await cdpHandler?.stop();
  if (activeMethod === 'uia') uiaService?.stop();
  isActive = false;
  activeMethod = null;
  setStatusBar(false);
  vscode.window.showInformationMessage('Auto Retry stopped.');
}
