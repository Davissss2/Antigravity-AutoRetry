/**
 * CDPHandler — Chrome DevTools Protocol handler with auto port discovery.
 *
 * Instead of scanning a fixed port range, finds the actual ports the IDE
 * process is listening on, then tests each one for a CDP response.
 * Works with any Electron-based IDE regardless of which port it uses.
 */
import * as http from 'http';
import * as cp from 'child_process';
import * as os from 'os';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const WS = require('ws');

const WS_OPEN = 1; // WebSocket.OPEN constant

export interface CDPConfig {
  pollInterval?: number;
  bannedCommands?: string[];
  autoRunEnabled?: boolean;
}

export interface CDPStats {
  clicks: number;
  blocked: number;
  fileEdits: number;
  terminalCommands: number;
}

interface CDPConnection {
  ws: any;
  injected: boolean;
}

export type CDPLogCallback = (message: string, type: 'info' | 'success' | 'error' | 'warning') => void;

export class CDPHandler {
  private connections: Map<string, CDPConnection> = new Map();
  private isEnabled = false;
  private msgId = 1;
  private logCallback?: CDPLogCallback;
  private discoveredPort: number | null = null;

  setLogCallback(callback: CDPLogCallback): void {
    this.logCallback = callback;
  }

  private log(message: string, type: 'info' | 'success' | 'error' | 'warning' = 'info'): void {
    const ts = new Date().toISOString().split('T')[1].split('.')[0];
    console.log(`[${ts}] [CDP] ${message}`);
    this.logCallback?.(message, type);
  }

  // ─── Port auto-discovery ────────────────────────────────────────────────────

  /**
   * Get all TCP ports the IDE process is currently listening on.
   * Uses netstat on all platforms.
   */
  private async getIDEListeningPorts(): Promise<number[]> {
    return new Promise((resolve) => {
      const platform = os.platform();
      let cmd: string;
      let args: string[];

      if (platform === 'win32') {
        // netstat -ano gives us port + PID, filter for LISTENING
        cmd = 'netstat';
        args = ['-ano'];
      } else {
        // macOS / Linux
        cmd = 'netstat';
        args = ['-tlnp'];
      }

      const proc = cp.spawn(cmd, args, { shell: false });
      let output = '';
      proc.stdout?.on('data', (d: Buffer) => { output += d.toString(); });
      proc.on('close', () => {
        const ports = new Set<number>();
        const lines = output.split('\n');

        if (platform === 'win32') {
          // Find all Antigravity/Cursor/Code PIDs first
          const idePids = this.getIDEPids();
          for (const line of lines) {
            // Format: TCP    127.0.0.1:PORT    0.0.0.0:0    LISTENING    PID
            const match = line.match(/127\.0\.0\.1:(\d+)\s+0\.0\.0\.0:0\s+LISTENING\s+(\d+)/i);
            if (match) {
              const port = parseInt(match[1]);
              const pid = parseInt(match[2]);
              if (idePids.has(pid) || idePids.size === 0) {
                ports.add(port);
              }
            }
          }
          // If we couldn't filter by PID, add all localhost listening ports
          if (ports.size === 0) {
            for (const line of lines) {
              const match = line.match(/127\.0\.0\.1:(\d+)\s+.*LISTENING/i);
              if (match) ports.add(parseInt(match[1]));
            }
          }
        } else {
          // macOS/Linux: extract port numbers from tcp lines
          for (const line of lines) {
            const match = line.match(/127\.0\.0\.1:(\d+)|:::(\d+)/);
            if (match) ports.add(parseInt(match[1] || match[2]));
          }
        }

        resolve(Array.from(ports));
      });
      proc.on('error', () => resolve([]));
      setTimeout(() => { proc.kill(); resolve([]); }, 3000);
    });
  }

  /**
   * Get PIDs of known IDE processes (Antigravity, Cursor, VSCode)
   */
  private getIDEPids(): Set<number> {
    const pids = new Set<number>();
    try {
      const names = ['Antigravity IDE', 'Antigravity', 'Cursor', 'Code'];
      for (const name of names) {
        const result = cp.execSync(
          os.platform() === 'win32'
            ? `tasklist /FI "IMAGENAME eq ${name}.exe" /FO CSV /NH 2>nul`
            : `pgrep -f "${name}" 2>/dev/null`,
          { encoding: 'utf8', timeout: 2000 }
        );
        const matches = result.matchAll(/"[^"]+","(\d+)"/g);
        for (const m of matches) pids.add(parseInt(m[1]));
        // Linux/mac pgrep just returns PIDs
        if (os.platform() !== 'win32') {
          result.trim().split('\n').forEach(p => { if (p) pids.add(parseInt(p)); });
        }
      }
    } catch { /* ignore */ }
    return pids;
  }

  /**
   * Auto-discover the active CDP port by testing all IDE listening ports.
   * Returns the first port that responds to /json/list with page data.
   */
  async discoverCDPPort(): Promise<number | null> {
    // First try previously discovered port
    if (this.discoveredPort) {
      try {
        const pages = await this.getPages(this.discoveredPort);
        if (pages.length > 0) return this.discoveredPort;
      } catch { /* port changed */ }
      this.discoveredPort = null;
    }

    // Try well-known CDP ports first (fast path)
    const wellKnown = [9222, 9229, 9230, 31905, 31906, 31907, 5229, 8315];
    for (const port of wellKnown) {
      try {
        const pages = await this.getPages(port);
        if (pages.length > 0) {
          this.log(`CDP found on well-known port ${port}`, 'success');
          this.discoveredPort = port;
          return port;
        }
      } catch { /* try next */ }
    }

    // Scan all ports the IDE is actually listening on
    this.log('Scanning IDE process ports...', 'info');
    const ports = await this.getIDEListeningPorts();
    this.log(`Found ${ports.length} listening ports to test`, 'info');

    for (const port of ports) {
      if (wellKnown.includes(port)) continue; // already tried
      if (port < 1024 || port > 65535) continue;
      try {
        const pages = await this.getPages(port);
        if (pages.length > 0) {
          this.log(`CDP auto-discovered on port ${port}`, 'success');
          this.discoveredPort = port;
          return port;
        }
      } catch { /* not CDP */ }
    }

    return null;
  }

  /**
   * Check if CDP is available anywhere
   */
  async isCDPAvailable(): Promise<boolean> {
    const port = await this.discoverCDPPort();
    return port !== null;
  }

  // ─── Connection management ───────────────────────────────────────────────

  async start(config?: CDPConfig): Promise<boolean> {
    this.isEnabled = true;

    // Clean dead connections
    for (const [id, conn] of this.connections) {
      if (conn.ws.readyState !== WS_OPEN) this.connections.delete(id);
    }

    const port = await this.discoverCDPPort();
    if (!port) {
      this.log('No CDP endpoint found on any port', 'warning');
      return false;
    }

    let newConnections = 0;
    try {
      const pages = await this.getPages(port);
      for (const page of pages) {
        const id = `${port}:${page.id}`;
        if (!this.connections.has(id)) {
          const ok = await this.connect(id, page.webSocketDebuggerUrl);
          if (ok) newConnections++;
        }
        await this.inject(id, config);
      }
    } catch (e) { /* port issue */ }

    if (this.connections.size > 0) {
      this.log(`Connected to ${this.connections.size} page(s) on port ${port}`, 'success');
      return true;
    }

    this.log('No pages to connect to', 'warning');
    return false;
  }

  async stop(): Promise<void> {
    this.isEnabled = false;
    for (const [id, conn] of this.connections) {
      try {
        await this.evaluate(id, 'if(window.__autoAcceptStop) window.__autoAcceptStop()');
        conn.ws.close();
      } catch { /* ignore */ }
    }
    this.connections.clear();
    this.log('CDP handler stopped', 'info');
  }

  getConnectionCount(): number { return this.connections.size; }
  isRunning(): boolean { return this.isEnabled && this.connections.size > 0; }

  // ─── Internal ────────────────────────────────────────────────────────────

  private async getPages(port: number): Promise<any[]> {
    return new Promise((resolve) => {
      const req = http.get(
        { hostname: '127.0.0.1', port, path: '/json/list', timeout: 1500 },
        (res) => {
          let body = '';
          res.on('data', (c: any) => body += c);
          res.on('end', () => {
            try {
              const pages = JSON.parse(body);
              resolve(pages.filter((p: any) =>
                p.webSocketDebuggerUrl &&
                (p.type === 'page' || p.type === 'webview' || p.type === 'other')
              ));
            } catch { resolve([]); }
          });
        }
      );
      req.on('error', () => resolve([]));
      req.on('timeout', () => { req.destroy(); resolve([]); });
    });
  }

  private async connect(id: string, url: string): Promise<boolean> {
    return new Promise((resolve) => {
      try {
        const ws = new WS(url);
        ws.on('open', () => {
          this.connections.set(id, { ws, injected: false });
          this.log(`Connected to page ${id}`, 'success');
          resolve(true);
        });
        ws.on('error', (err: any) => { this.log(`WS error ${id}: ${err.message}`, 'error'); resolve(false); });
        ws.on('close', () => { this.connections.delete(id); });
        setTimeout(() => resolve(false), 5000);
      } catch { resolve(false); }
    });
  }

  private async inject(id: string, config?: CDPConfig): Promise<void> {
    const conn = this.connections.get(id);
    if (!conn) return;
    try {
      if (!conn.injected) {
        await this.evaluate(id, this.getInjectScript());
        conn.injected = true;
        this.log(`Script injected into ${id}`, 'success');
      }
      await this.evaluate(id, `if(window.__autoAcceptStart) window.__autoAcceptStart(${JSON.stringify(config || {})})`);
    } catch (e: any) {
      this.log(`Injection failed ${id}: ${e.message}`, 'error');
      if (conn) conn.injected = false;
    }
  }

  private async evaluate(id: string, expression: string): Promise<any> {
    const conn = this.connections.get(id);
    if (!conn || conn.ws.readyState !== WS_OPEN) return;
    return new Promise((resolve, reject) => {
      const msgId = this.msgId++;
      const timeout = setTimeout(() => reject(new Error('CDP Timeout')), 5000);
      const onMsg = (data: any) => {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.id === msgId) {
            conn.ws.off('message', onMsg);
            clearTimeout(timeout);
            resolve(msg.result);
          }
        } catch { /* ignore */ }
      };
      conn.ws.on('message', onMsg);
      conn.ws.send(JSON.stringify({
        id: msgId, method: 'Runtime.evaluate',
        params: { expression, userGesture: true, awaitPromise: true }
      }));
    });
  }

  async getStats(): Promise<CDPStats> {
    const stats: CDPStats = { clicks: 0, blocked: 0, fileEdits: 0, terminalCommands: 0 };
    for (const [id] of this.connections) {
      try {
        const res = await this.evaluate(id, 'JSON.stringify(window.__autoAcceptGetStats ? window.__autoAcceptGetStats() : {})');
        if (res?.result?.value) {
          const s = JSON.parse(res.result.value);
          stats.clicks += s.clicks || 0;
          stats.blocked += s.blocked || 0;
        }
      } catch { /* ignore */ }
    }
    return stats;
  }

  async resetStats(): Promise<CDPStats> {
    const stats = await this.getStats();
    for (const [id] of this.connections) {
      try { await this.evaluate(id, 'if(window.__autoAcceptResetStats) window.__autoAcceptResetStats()'); } catch { /* ignore */ }
    }
    return stats;
  }

  // ─── Inject script ───────────────────────────────────────────────────────

  private getInjectScript(): string {
    return `
(function() {
  if (window.__autoRetryLoaded) return;
  window.__autoRetryLoaded = true;

  let stats = { clicks: 0, blocked: 0, fileEdits: 0, terminalCommands: 0 };
  let config = { pollInterval: 5000, autoRunEnabled: false, bannedCommands: ['rm -rf /', 'rm -rf ~', 'format c:', 'del /f /s /q', ':(){:|:&};:', 'dd if=', 'mkfs.', '> /dev/sda', 'chmod -R 777 /'] };
  let isProcessing = false;
  let pollTimer = null;

  function isDangerousCommand(text) {
    return config.bannedCommands.some(cmd => text.toLowerCase().includes(cmd.toLowerCase()));
  }

  function clickButtonsInDocument(doc) {
    const buttons = doc.querySelectorAll('button, [role="button"]');
    for (const btn of buttons) {
      const text = (btn.textContent || '').trim();
      if (text !== 'Retry') continue;
      if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
      const style = window.getComputedStyle ? window.getComputedStyle(btn) : null;
      if (style && (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0')) continue;
      btn.click();
      stats.clicks++;
      console.log('[Antigravity Retry] \u2705 Clicked Retry! (Total: ' + stats.clicks + ')');
    }
  }

  function clickRunButtonsInDocument(doc) {
    if (!config.autoRunEnabled) return;
    const buttons = doc.querySelectorAll('button, [role="button"]');
    for (const btn of buttons) {
      const spans = btn.querySelectorAll('span.truncate');
      const btnText = spans.length > 0 ? (spans[0].textContent || '').trim() : (btn.textContent || '').trim();
      if (btnText !== 'Run') continue;
      const dialog = btn.closest('[class*="rounded"], [class*="border"]');
      if (dialog) {
        const cmd = (dialog.querySelector('pre') || dialog).textContent || '';
        if (isDangerousCommand(cmd)) { stats.blocked++; continue; }
      }
      btn.click();
      stats.clicks++;
    }
  }

  function findAndClickButtons() {
    if (isProcessing) return;
    isProcessing = true;
    try {
      clickButtonsInDocument(document);
      clickRunButtonsInDocument(document);
      for (const iframe of document.querySelectorAll('iframe')) {
        try {
          const d = iframe.contentDocument || iframe.contentWindow?.document;
          if (d) { clickButtonsInDocument(d); clickRunButtonsInDocument(d); }
        } catch { }
      }
    } catch (e) { console.error('[Antigravity Retry]', e); }
    isProcessing = false;
  }

  function setupObserver(doc) {
    try {
      new MutationObserver(() => setTimeout(findAndClickButtons, 100))
        .observe(doc.body, { childList: true, subtree: true });
    } catch { }
  }

  window.__autoAcceptStart = function(cfg) {
    if (cfg) config = { ...config, ...cfg };
    findAndClickButtons();
    setupObserver(document);
    document.querySelectorAll('iframe').forEach(f => {
      try { const d = f.contentDocument || f.contentWindow?.document; if (d?.body) setupObserver(d); } catch { }
    });
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(findAndClickButtons, config.pollInterval);
    console.log('[Antigravity Retry] \u2705 Started, interval: ' + config.pollInterval + 'ms');
  };

  window.__autoAcceptStop = function() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  };

  window.__autoAcceptGetStats = function() { return stats; };
  window.__autoAcceptResetStats = function() { stats = { clicks: 0, blocked: 0, fileEdits: 0, terminalCommands: 0 }; };

  console.log('[Antigravity Retry] \u2705 Loaded');
})();`;
  }
}
