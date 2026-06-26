<div align="center">

<img src="resources/icons/icon.png" width="120" alt="Antigravity Retry Logo" />

# ⚡ Antigravity Retry

**Auto-clicks the Retry button so you don't have to.**  
Zero config. Zero babysitting. One click.

[![License](https://img.shields.io/badge/License-Source_Available-blueviolet?style=flat-square)](./LICENSE)
[![Version](https://img.shields.io/badge/version-2.0.0-6366f1?style=flat-square)](./CHANGELOG.md)
[![Platform](https://img.shields.io/badge/platform-Antigravity_%7C_Cursor_%7C_VSCode-06b6d4?style=flat-square)](#)
[![Author](https://img.shields.io/badge/by-Davissss2-a855f7?style=flat-square)](https://github.com/Davissss2)

</div>

---

## What is this?

When an AI coding agent hits an error, it shows a **Retry** button and waits.  
This extension watches for that button and clicks it — automatically, every 5 seconds.

Your agent keeps running. You keep doing other things.

---

## How it works

```
Install → Click status bar button → Done
```

```
First run only:
  ┌─────────────────────────────────────────┐
  │  "Auto Retry needs to restart once      │
  │   to enable. Restart now?"              │
  │                                         │
  │           [ Restart & Enable ]          │
  └─────────────────────────────────────────┘
  → IDE relaunches automatically with CDP
  → Auto Retry starts on its own
  → Never asks again
```

---

## Install

1. Download `antigravity-retry-x.x.x.vsix`
2. In Antigravity/Cursor/VSCode: `Extensions → ⋯ → Install from VSIX`
3. Click **`⟳ Auto Retry`** in the bottom status bar

That's it.

---

## Status bar

| State | Display |
|-------|---------|
| Off | `⟳ Auto Retry` |
| On | `⟳ Auto Retry: ON` (amber) |

Click to toggle.

---

## Settings

All optional. Defaults work out of the box.

| Setting | Default | What it does |
|---------|---------|--------------|
| `antigravitySync.autoStartRetry` | `false` | Start automatically on IDE launch |
| `antigravitySync.autoRunEnabled` | `false` | Also auto-click **Run** for terminal commands |
| `antigravitySync.cdpPort` | `31905` | CDP port (don't touch unless you know why) |
| `antigravitySync.autoRetryInterval` | `5` | Seconds between scans |

---

## Supported IDEs

- Antigravity IDE
- Cursor
- VS Code
- Any Electron-based editor

---

## License

Source available. Fork it, modify it, use it — just don't sell it.  
See [LICENSE](./LICENSE) for full terms.

---

<div align="center">

Made by [Davissss2](https://github.com/Davissss2)

</div>
