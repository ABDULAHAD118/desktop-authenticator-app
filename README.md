# Desktop Authenticator

2-step verification codes (TOTP/HOTP) for macOS and Windows, with phone transfer-QR import/export
and optional encrypted Google Drive sync. App lock uses the computer's own authentication
(Touch ID on Mac, Windows Hello on Windows) with a selectable auto-lock time.
Website: https://authenticator.abdulahadhussain.tech

## Run from source

```bash
npm install
cp src/google-oauth.example.json src/google-oauth.json   # then fill in your Google OAuth "Desktop app" client
npm test
npm start
```

## Uninstalling

Your data lives outside the app (encrypted with the OS keychain), so it is not part of
the app bundle:

- **macOS:** open the gear → **Uninstall Desktop Authenticator…** and type `DELETE`. It
  deletes every account, the settings and the encrypted Google Drive backup (when signed
  in), then moves the app itself to the Trash. If the app is dragged to the Trash while it
  is still running, it asks whether to delete the data too.
- **Windows:** uninstalling the app also removes `%APPDATA%\Desktop Authenticator`.
- **Delete the accounts but keep the app:** gear → **Delete all data…**.
- Dragging a `.app` to the Trash on macOS runs no code, so it cannot delete anything by
  itself; `~/Library/Application Support/Desktop Authenticator` has to be removed first
  (the Uninstall action does it) or by hand.

## Release

1. Bump `version` in `package.json` and commit.
2. Push a matching tag, e.g. `git tag v1.0.1 && git push origin v1.0.1`.
3. The **Release** workflow builds the Mac (`.dmg`, `.zip`) and Windows (`.exe`) installers and publishes them to GitHub Releases.
4. Installed apps check Releases every 6 hours: Windows updates itself; macOS shows a download prompt
   (silent Mac updates need an Apple Developer ID signature).

The workflow needs two repository secrets: `CLIENTID` and `CLIENTSECRET` (the Google OAuth client ID and secret).

---

Built by [Abdulahad Hussain](https://abdulahadhussain.com), full stack software engineer. See more of my work at [abdulahadhussain.com](https://abdulahadhussain.com).
