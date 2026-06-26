# Changelog

## [2.0.0] - 2026-06-26

### ✨ New
- Status bar button — one click to toggle auto-retry on/off
- No panels, no dashboard, no setup wizard: just a button
- Retry scan interval now defaults to 5 seconds

### 🐛 Fixed
- `WebSocket.OPEN` was `undefined` at call time → replaced with constant `1`
- `ws` module bundled correctly (was missing from VSIX, crashing on activate)
- Retry button detection made more reliable for Antigravity/Cursor DOM
- Injection errors now reset `injected` flag so next poll retries correctly
- Added visibility/disabled guard before clicking buttons

---

## [1.1.0] - Previous

### Changed
- Rebranded from "Antigravity Sync" to "Antigravity Auto Retry"
- Removed Git sync, side panel and related dependencies
- Switched from Yarn to npm

## [0.3.3] - Legacy
- Original Git sync versions
