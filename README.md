# Krisha

A local AI companion for Windows: persistent memory, voice with a wake word,
screen vision, computer use (mouse/keyboard), browser automation, file and
application operations, and a layered security system (screen privacy
firewall, local credential vault, execution gate, threat containment).
Brain: Gemini via `@google/genai`. See [ARCHITECTURE.md](ARCHITECTURE.md) for
the full integration map.

> **Krisha can control your mouse, keyboard, files and apps.** Those powers are
> denied by default and gated, but you should read
> [Safety stop and recovery](#safety-stop-and-recovery) before using them.

## Requirements

| Requirement | Notes |
|---|---|
| Windows 10/11 (64-bit) | **Windows only.** The native layer uses PowerShell workers, DPAPI, WMI and Windows OCR. Other platforms are not supported, and the security features fail closed there. |
| Node.js 22 or newer | Browser control uses Node's built-in WebSocket. |
| PowerShell 5.1+ | Ships with Windows. Used by the tray host and the mouse/keyboard/OCR workers. |
| Chrome or Edge | Used for the app-mode window and for the Krisha-owned headless browser (browser automation). Your own browser profile is never touched. |
| A Windows OCR language pack | Needed for screenshot inspection. English is normally preinstalled. Add others in *Settings → Time & language → Language & region*. If OCR is unavailable, screenshots are **blocked from leaving your machine** (fail closed). |
| A Gemini API key | Create one in [Google AI Studio](https://aistudio.google.com/apikey). |

## Quick start

1. Install dependencies:

   ```bat
   npm install
   ```

2. Create a `.env` file in the project root:

   ```
   GEMINI_API_KEY=your_key_here
   ```

   Never commit this file.

3. Start Krisha:

   ```bat
   Krisha.bat
   ```

`Krisha.bat` starts the native layer: it launches the Krisha server
(`npm run dev`, port 3000, loopback only), opens the Krisha window in an
app-mode browser window, and sits resident in the system tray. From then on,
Krisha is always one hotkey away.

Manual equivalent: `npm run dev`, then open http://127.0.0.1:3000.

## Safety stop and recovery

**What the safety stop does.** It cancels active tasks, revokes temporary
permissions, and blocks every new side-effecting action (clicks, typing, file
changes, app launches, vault operations). Read-only features keep working.

**Three ways to trigger it**

| How | Notes |
|---|---|
| `Ctrl+Alt+X` | Global hotkey, registered by the tray process. |
| Tray menu → *Safety stop* | Works if the hotkey is taken by another app. |
| Command line | `Invoke-RestMethod -Method Post http://127.0.0.1:3000/api/safety/stop/activate` (the same endpoint the tray calls). Useful when the tray is not running. |

**Know its limits**

- The hotkey is registered by a **non-elevated** process, so it will **not**
  fire while an elevated (Run as Administrator) window has focus. If Krisha is
  acting in an elevated window, use the tray menu or the command line instead.
- The hotkey and tray menu depend on the tray process being alive. The command
  line route only needs the server.
- Last resort: stop the Krisha server process. Its child workers exit on their
  own (see `src/server/runtimeShutdown.ts`). "Exit tray" does **not** stop the
  server or any running task.

**Recovery.** The stop deliberately has no HTTP "resume". Once a stop is
active, Krisha stays locked until you run:

```bat
npm run recovery
```

Recovery is operator-only and requires the recovery credential. This is why
the corner failsafe is off by default: a false trigger locks Krisha until you
recover. Threat containment uses a *separate* approval credential, enrolled
through the same recovery channel (see ARCHITECTURE.md §25 and §40).

**Default permissions.** Browser, file *reading*, app launch, location and
memory are granted. Screen capture, mouse, keyboard, terminal, camera,
microphone and file *writing* are denied by default and enabled only for tasks
that need them (ARCHITECTURE.md §9, §25). Screen capture additionally needs the
browser's interactive consent.

## Privacy: what leaves your machine

Krisha is local-first, but the brain is Gemini, so some data does go to Google.

| Data | Where it goes |
|---|---|
| Chat messages (recent history) and relevant recalled memories | Gemini |
| Text to be spoken (when Gemini TTS is used; otherwise the browser speaks locally) | Gemini |
| Audio for transcription | Gemini |
| Screenshots, **only** when you use screen vision or a computer-use task | Gemini, after local inspection (below) |
| Location lookups | Google Maps geocoding, then OpenStreetMap Nominatim as a fallback |
| Web research queries and page fetches | Public search engines (DuckDuckGo, Bing), fetched by the local server |

**Screen Privacy Firewall (SPF).** Every outbound request from the server is
screened. Screenshots are OCR'd locally, regions that look like passwords,
OTPs, card or bank numbers, API keys, or national IDs are blacked out
irreversibly, and the result is OCR'd again before it is sent. If a screenshot
cannot be verified clean, it is blocked. OCR is not perfect: very small, low
contrast or stylized text may be missed, so don't leave secrets on screen
while using screen vision.

**Stays on your machine:** memories, goals, learned skills, the file index,
audit logs, and the credential vault. The vault is encrypted with a key wrapped
by Windows DPAPI, is never sent to Gemini, and secrets are never returned to
the model. The model can only request a fill, and you approve it.

## Native Windows layer (`windows/`)

| Piece | What it does |
|---|---|
| `krisha-tray.ps1` | Tray-resident host: hotkeys, server lifecycle, window management |
| `Krisha.bat` | One-click start (double-click) |
| `install-autostart.ps1` | Install/remove the "start with Windows" shortcut |
| `tray-config.json` | Port + hotkey + failsafe configuration |
| `selftest-hotkey.ps1` | End-to-end hotkey test (sends a synthetic Ctrl+Alt+K, expects the window to toggle twice) |
| `tray.log` | Tray event log |

### Hotkeys (global, work in any app)

| Keys | Action |
|---|---|
| `Ctrl+Alt+K` | Summon / hide the Krisha window (toggle) |
| `Ctrl+Alt+X` | **Safety stop**, see [above](#safety-stop-and-recovery) |

Tray menu: Open Krisha · Safety stop · Stop Krisha Server (only when the tray
started the server) · Start with Windows · Exit tray (server keeps running,
it is a background runtime by design).

### Corner failsafe (opt-in)

The classic "slam the mouse into a screen corner to abort" kill switch is
implemented in the tray (`cornerFailsafe: true` in `tray-config.json`, with a
2-second dwell in any screen corner so window-snapping never trips it).
Default: **off**. Use `Ctrl+Alt+X` instead.

### Autostart

Either toggle **Start with Windows** in the tray menu, or:

```bat
powershell -NoProfile -ExecutionPolicy Bypass -File windows\install-autostart.ps1
```

Remove with `-Remove`. The shortcut launches the tray host hidden at boot.

### Configuration

`windows/tray-config.json`:

```json
{
  "port": 3000,
  "summonHotkey": "ctrl+alt+k",
  "stopHotkey": "ctrl+alt+x",
  "cornerFailsafe": false,
  "cornerDwellSeconds": 2
}
```

Hotkeys are parsed as `modifier+modifier+key` (`ctrl`, `alt`, `shift`, `win`).
If a hotkey is already taken by another app, the tray logs it and continues
without that hotkey (check `windows/tray.log`).

### Notes & limitations

- The server binds `127.0.0.1` only (no LAN exposure unless `KRISHA_BIND` is
  explicitly overridden). Do not override it on a network you don't trust.
- Global hotkeys registered by a non-elevated process do not fire while an
  **elevated** window has focus: standard Windows integrity-level behavior.
- "Stop Krisha Server" is abrupt (`taskkill /T`); the runtime's children
  self-exit via the parent-PID probe documented in
  `src/server/runtimeShutdown.ts`. Restarting is always safe: the port bind
  is the single-instance lock.
- Krisha's security layer is permission-gated and path-guarded, **not**
  sandboxed, and it cannot defend against malware running as your own Windows
  user. Windows Defender remains your real antivirus.

## Troubleshooting

| Symptom | Likely cause / fix |
|---|---|
| Hotkey does nothing | Taken by another app (see `windows/tray.log`), or an elevated window has focus. Use the tray menu. |
| Krisha refuses every action and mentions a stop | A safety stop is active. Run `npm run recovery`. |
| Replies sound generic / "in character" but shallow | Gemini quota is exhausted or the key is missing. Krisha falls back to local replies. Check `GEMINI_API_KEY` in `.env`. |
| Screen vision is blocked | OCR language pack missing, or the screenshot could not be verified clean (fail closed). |
| Port 3000 already in use | Another Krisha instance is running (the port bind is the single-instance lock), or another app owns the port. Change `port` in `tray-config.json`. |
| Browser automation unavailable | Chrome or Edge not found. Desktop-level interaction is used as a fallback. |

## Testing

Phase tests are deterministic and safe to run:

```bat
npx tsx scripts/test-recovery-phase11.ts
```

The same pattern applies to the other `scripts/test-*.ts` files.

**`scripts/real-machine-check-*.ts` are different.** They need the local server
running and perform real actions: launching apps, typing, moving the cursor.
Don't touch the machine while they run, and don't run them on a desktop with
unsaved work. Test servers that spawn themselves must use temporary
`KRISHA_SANDBOX_DIR` and `KRISHA_FS_ROOTS` directories so your real protected
store is left untouched.

## Repo map

- `server.ts`: Express server: Gemini waterfall, TTS, vision, computer
  mouse/keyboard endpoints, browser control, fs agent, safety/security stack
- `src/agent/`: agent core: planner, tool registry, computer use, vision,
  memory, learning, planning, routing, safety, containment, exec gate,
  incidents, recovery
- `src/`: React SPA (avatar, chat, modals, utilities)
- `scripts/`: phase tests (`test-*.ts`) and real-machine checks
- `windows/`: native Windows layer
