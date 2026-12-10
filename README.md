<div align="center">
  <img src="assets/droply-icon.png" width="96" height="96" alt="Droply app icon">

  <h1>Droply</h1>
  <p><strong>Send files and folders directly to friends.</strong></p>
  <p>Pair with a device code or QR code and share over an encrypted connection.</p>

  <a href="https://github.com/dev-howl/Droply/releases/download/v1.0.0/Droply-1.0.0-universal.dmg"><img alt="Download for macOS" src="https://img.shields.io/badge/Download-macOS-334155?style=for-the-badge&amp;logo=apple"></a>
  <a href="https://github.com/dev-howl/Droply/releases/download/v1.0.0/Droply-Setup-1.0.0.exe"><img alt="Download for Windows" src="https://img.shields.io/badge/Download-Windows-2563eb?style=for-the-badge"></a>
  <a href="https://github.com/dev-howl/Droply/releases/download/v1.0.0/Droply-Android-1.0.0.apk"><img alt="Download the Android APK" src="https://img.shields.io/badge/Download-Android%20APK-15803d?style=for-the-badge&amp;logo=android&amp;logoColor=white"></a>
  <a href="https://dev-howl.github.io/Droply/app/"><img alt="Open Droply Web" src="https://img.shields.io/badge/Open-Droply%20Web-6d28d9?style=for-the-badge"></a>

  <p><a href="https://github.com/dev-howl/Droply/releases/latest">Latest release</a> · <a href="#features">Features</a> · <a href="#build-from-source">Build from source</a></p>
</div>

---

<div align="center">
  <img src="docs/screenshots/main-window.png" width="640" alt="Droply main window with a friend online and the Drop files to send area">
</div>

## Features

| | |
| --- | --- |
| **Direct, encrypted transfers** | Send files or whole folders over WebRTC. Droply preserves the folder structure for files you send. |
| **Device codes and QR pairing** | Add friends using a device code or QR code. Setup requires no account, email address, or phone number. |
| **Receive on your terms** | Approve incoming transfers and pick a save location or set a default folder. |
| **Live transfer details** | See progress, speed, connection status, and history. Retry a failed send while the app is open. |
| **Online friends at a glance** | Hover over the counter on your profile picture to see how many friends are online. |
| **Desktop controls** | Choose light or dark mode, configure notifications and sounds, and control when app updates install. |

## Get started

1. Open Droply and choose a display name. You can add a profile photo.
2. In **Add friend**, enter a device code or scan a QR code. Your friend accepts the request on their device.
3. Select your friend and drop in a file or folder. Your friend approves the transfer and chooses where to save it.

## Screenshots

| Set up your profile | Add a friend |
| --- | --- |
| <img src="docs/screenshots/welcome-setup.png" width="420" alt="Welcome screen where you choose a username, add a photo and see your device code"> | <img src="docs/screenshots/add-friend.png" width="420" alt="Add a friend dialog with your device code, QR code options and a field for a friend's code"> |

| Friend requests | Settings |
| --- | --- |
| <img src="docs/screenshots/friend-requests.png" width="420" alt="Friend requests panel with Received and Sent tabs"> | <img src="docs/screenshots/settings-profile.png" width="420" alt="Settings window on the Profile page"> |

| Approve an incoming transfer | Transfer complete |
| --- | --- |
| <img src="docs/screenshots/incoming-transfer.png" width="420" alt="Incoming files prompt with Decline and Accept buttons"> | <img src="docs/screenshots/transfer-received.png" width="420" alt="Finished transfer showing Received and a Show in folder link"> |

## Downloads

| Platform | Installer | Requirements |
| --- | --- | --- |
| macOS | [Universal DMG](https://github.com/dev-howl/Droply/releases/download/v1.0.0/Droply-1.0.0-universal.dmg) | macOS 12+, Apple silicon or Intel |
| Windows | [Windows installer](https://github.com/dev-howl/Droply/releases/download/v1.0.0/Droply-Setup-1.0.0.exe) | Windows 10+, 64-bit |
| Android | [Signed APK](https://github.com/dev-howl/Droply/releases/download/v1.0.0/Droply-Android-1.0.0.apk) | Android 10+ |
| Web | [Open Droply Web](https://dev-howl.github.io/Droply/app/) | Browser preview |

The macOS installer may require manual Gatekeeper approval. On Android, the APK appears as **Droply** and uses a separate device identity from the legacy app.

## Droply Web

Use device codes, friend requests, and peer-to-peer transfers directly in your browser. Chrome and Edge can stream incoming files to a folder you choose. Browsers that use the in-memory download fallback have a 64 MiB limit per transfer. [Open Droply Web](https://dev-howl.github.io/Droply/app/) · [Browser compatibility and local development](web/README.md)

## Privacy and security

- File contents travel directly between the two devices over WebRTC; the signaling server is used to connect devices and share presence and connection details, not to store or relay file contents.
- The receiver approves every incoming transfer. WebRTC encrypts the peer-to-peer connection automatically; there is no extra code to compare before sending.
- Device credentials are generated per installation and encrypted using Electron `safeStorage` before they are saved. The renderer does not receive the credential; the server stores a hash.
- The signaling service shares names, photos and online status only between devices that have mutually accepted each other as friends. Friend-code lookup reveals only the matched device ID to the person who entered the code.
- Desktop configuration contains public connection settings only. Server administrator tokens and database credentials belong only in the server host's secret environment and must never be committed or packaged with the desktop app.
- Device codes are identifiers. Share them with people you intend to connect with, and do not share administrator recovery invitations.

See [Device access and security](ACCESS_ROLLOUT.md) and [signaling server documentation](server/README.md) for implementation and deployment details.

## Build from source

### Requirements

- Node.js 22 (used by the desktop build workflow).
- npm.
- Windows or macOS to create the corresponding installer.

### Run the desktop app

```sh
git clone https://github.com/dev-howl/Droply.git
cd Droply
npm ci
```

Create the local runtime configuration from the example and set `SERVER_URL` to a WebSocket URL for a compatible Droply signaling server. The example uses a placeholder address:

```sh
cp config.example.js config.js
```

Then start the app:

```sh
npm start
```

`config.js` is local runtime configuration and is not committed. It must contain only the public signaling URL and ICE server configuration; never put `ADMIN_TOKEN`, database passwords, or other server secrets in it.

### Architecture

- **Desktop app:** Electron main process handles saved profile data, OS-protected device credentials, local file operations, notifications, and updates. The interface is built with HTML, CSS, and JavaScript.
- **Signaling service:** Node.js HTTP and WebSocket service handles registration, online presence, friend signaling, and WebRTC connection negotiation. PostgreSQL holds registered-device credential hashes and recovery invitations.
- **File transfer:** WebRTC data channels carry files directly between sender and receiver. The signaling service does not relay file contents.

### Tests and packaging

```sh
npm test              # desktop tests
npm run check-config  # validate runtime configuration
npm run dist          # package for the current operating system
```

The signaling server has a separate test suite:

```sh
cd server
npm ci
npm test
```

Or run it from the repository root after installing server dependencies:

```sh
npm --prefix server ci
npm run server:test
```

## Signaling server

The server enables device registration, friend presence, and WebRTC signaling. It does not relay the file payload. For local setup, required environment variables, Render deployment, database configuration, and operational limits, see [server/README.md](server/README.md).

Production deployments need a persistent PostgreSQL database and server-side secrets such as `DATABASE_URL` and `ADMIN_TOKEN`. Do not use ephemeral local files as the production identity store. Preserve the existing production database and environment when changing deployment settings.

## Administrator device recovery

Recovery is for exceptional cases where an existing device identity is on the server but its local credential is missing or unusable. It is not part of normal friend setup.

With Node.js installed and a clone of this repository, run `Start-Droply-Recovery.cmd` on Windows. From the repository root on another platform, run:

```sh
npm run recovery-tool
```

Enter the affected device code and the private server `ADMIN_TOKEN` in the local page. The tool creates a one-use replacement invitation that expires after 15 minutes. Enter that invitation on the affected device under **Settings → Device access**. Keep the token and invitation private, and close the tool when finished. The tool does not save or print the administrator token.

## Updates and releases

Installed builds check for stable updates after launch and every four hours. You can also check from **Settings → Updates & About**. Droply asks before downloading and restarting; an active or pending transfer postpones a restart.

The new release series starts at **1.0.0**. Each release contains one Universal macOS DMG, one Windows NSIS EXE, and one signed Android APK. The workflow attaches Windows update metadata and checksums alongside the installers. The macOS updater uses the Universal DMG.

Desktop copies on 2.x treat 1.0.0 as an older version. To move to the new series, download and install 1.0.0 from the release page. Android keeps a higher internal version code so existing copies signed with the same key can upgrade in place.

To prepare a release, keep `package.json` and `package-lock.json` in sync, then push the matching tag (for example, `v1.0.0`). The [build workflow](.github/workflows/build.yml) runs the Windows, macOS, and Android jobs in the same run, verifies the packages, and stages a single draft release. Review the draft before publishing it and marking it as the latest release.

See the [release notes](RELEASE_NOTES.md).

## Contributing

Issues and pull requests are welcome. Please include the operating system, app version, and steps to reproduce for bug reports. Do not include device credentials, administrator tokens, database URLs, private logs, or personal files in an issue. Run the relevant desktop or server tests before submitting a change.

## License

This project is licensed under the MIT License. See [LICENSE](LICENSE) for the full text.
