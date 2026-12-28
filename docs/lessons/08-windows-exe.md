# 8. Build the Windows exe

**Goal.** An installer anyone can run.

**Files.** `.github/workflows/build.yml`.

On your PC:

```
npm ci
npm run build:exe
```

**You should see**
- `target\release\hazwright.exe`, which runs as it is, and
- `target\release\bundle\nsis\Hazwright_0.1.0_x64-setup.exe`, the installer. It
  installs for one person, without administrator rights.

GitHub does the same on every pull request and offers both files for download.

**Not done yet:** code signing. Until you buy a certificate, Windows SmartScreen will
warn people who run the installer.
