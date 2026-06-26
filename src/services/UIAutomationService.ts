/**
 * UIAutomationService — finds and clicks Retry buttons using Windows UI Automation.
 *
 * This replaces the CDP approach entirely for IDEs that don't expose CDP
 * (like Antigravity IDE which ignores --remote-debugging-port).
 *
 * Uses PowerShell + System.Windows.Automation to find buttons by name
 * in the IDE window and click them via InvokePattern.
 *
 * Platform: Windows only. On macOS/Linux, falls back to CDP.
 */
import * as cp from 'child_process';
import * as os from 'os';

export type UIALogCallback = (message: string, type: 'info' | 'success' | 'error' | 'warning') => void;

export interface UIAStats {
  clicks: number;
  scans: number;
}

export class UIAutomationService {
  private isEnabled = false;
  private pollTimer?: ReturnType<typeof setInterval>;
  private logCallback?: UIALogCallback;
  private stats: UIAStats = { clicks: 0, scans: 0 };
  private processName: string;
  private pollIntervalMs: number;

  constructor(processName = 'Antigravity IDE', pollIntervalMs = 5000) {
    this.processName = processName;
    this.pollIntervalMs = pollIntervalMs;
  }

  setLogCallback(callback: UIALogCallback): void {
    this.logCallback = callback;
  }

  private log(msg: string, type: 'info' | 'success' | 'error' | 'warning' = 'info'): void {
    console.log(`[UIA] ${msg}`);
    this.logCallback?.(msg, type as any);
  }

  isRunning(): boolean {
    return this.isEnabled;
  }

  getStats(): UIAStats {
    return { ...this.stats };
  }

  /**
   * Start polling for Retry buttons
   */
  async start(pollIntervalMs?: number): Promise<boolean> {
    if (os.platform() !== 'win32') {
      this.log('UI Automation only supported on Windows', 'warning');
      return false;
    }

    this.isEnabled = true;
    if (pollIntervalMs) this.pollIntervalMs = pollIntervalMs;

    this.log(`Started — scanning for Retry button every ${this.pollIntervalMs / 1000}s`, 'success');

    // Immediate first scan
    await this.scan();

    // Periodic polling
    this.pollTimer = setInterval(() => {
      if (this.isEnabled) this.scan();
    }, this.pollIntervalMs);

    return true;
  }

  stop(): void {
    this.isEnabled = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    this.log('Stopped', 'info');
  }

  /**
   * Run one scan — find any visible "Retry" button in the IDE window and click it
   */
  private async scan(): Promise<void> {
    this.stats.scans++;
    try {
      const result = await this.runFindAndClick();
      if (result === 'CLICKED') {
        this.stats.clicks++;
        this.log(`✅ Clicked Retry! (Total: ${this.stats.clicks})`, 'success');
      }
      // NOT_FOUND is silent (normal state)
    } catch (e: any) {
      this.log(`Scan error: ${e.message}`, 'error');
    }
  }

  /**
   * PowerShell script using Windows UIAutomation to find and click Retry button
   */
  private runFindAndClick(): Promise<string> {
    const script = `
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes

$procName = "${this.processName.replace(/"/g, '')}"
$proc = Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowTitle -ne '' -and ($_.ProcessName -like "*Antigravity*" -or $_.ProcessName -like "*antigravity*" -or $_.ProcessName -like "*cursor*" -or $_.ProcessName -like "*code*") } | Select-Object -First 1

if (-not $proc) { Write-Output "NO_PROCESS"; exit }

$desktop = [System.Windows.Automation.AutomationElement]::RootElement
$cond = New-Object System.Windows.Automation.PropertyCondition(
    [System.Windows.Automation.AutomationElement]::ProcessIdProperty, [int]$proc.Id)
$window = $desktop.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)

if (-not $window) { Write-Output "NO_WINDOW"; exit }

# Search for button named exactly "Retry"
$btnCond = New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Button)),
    (New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::NameProperty, "Retry"))
)

$btn = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $btnCond)

if (-not $btn) {
    # Also try searching by text content in any control
    $allCond = New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::NameProperty, "Retry")
    $btn = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $allCond)
}

if (-not $btn) { Write-Output "NOT_FOUND"; exit }

# Check if enabled and visible
$enabled = $btn.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::IsEnabledProperty)
if (-not $enabled) { Write-Output "DISABLED"; exit }

try {
    $invoke = $btn.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
    $invoke.Invoke()
    Write-Output "CLICKED"
} catch {
    # Fallback: use mouse click at element center
    $rect = $btn.GetCurrentPropertyValue([System.Windows.Automation.AutomationElement]::BoundingRectangleProperty)
    $cx = [int]($rect.Left + $rect.Width / 2)
    $cy = [int]($rect.Top + $rect.Height / 2)
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point($cx, $cy)
    $sig = '[DllImport("user32.dll")] public static extern void mouse_event(int flags, int dx, int dy, int data, int extraInfo);'
    $t = Add-Type -MemberDefinition $sig -Name "NativeMethods" -Namespace "WinAPI" -PassThru -ErrorAction SilentlyContinue
    if ($t) { $t::mouse_event(0x0002, 0, 0, 0, 0); $t::mouse_event(0x0004, 0, 0, 0, 0) }
    Write-Output "CLICKED_MOUSE"
}
`;

    return new Promise((resolve) => {
      const proc = cp.spawn('powershell', [
        '-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', script
      ], { shell: false });

      let output = '';
      proc.stdout?.on('data', (d: Buffer) => { output += d.toString(); });
      proc.on('close', () => resolve(output.trim().split('\n').pop()?.trim() || 'ERROR'));
      proc.on('error', () => resolve('ERROR'));

      // Kill if takes too long
      setTimeout(() => { proc.kill(); resolve('TIMEOUT'); }, 8000);
    });
  }
}
