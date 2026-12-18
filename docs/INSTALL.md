# Installing Paper Reader

Paper Reader is a website that installs itself as an app. You put the app's **code** online once (free, on GitHub Pages). After that, your phone and Mac keep a full copy and work **without internet**.
Your books, notes and bookmarks are never uploaded. They stay on each device.

---

## 1. Put the app online (once)

You need a free GitHub account: <https://github.com/signup>.

1. **Create a repository**
   - On GitHub, click **+** (top right) → **New repository**.
   - Name it `paper-reader`.
   - Choose **Public**, because free GitHub Pages needs a public repository. Only the app's code is published, never your books.
   - Click **Create repository**.

2. **Upload the app files.** Upload the **contents of the `paper-reader` folder**, not the Books folder.
   - **Easiest: ask Claude** to publish it for you. Claude uses the `gh` command and needs your GitHub login once.
   - **Without the command line:** install **GitHub Desktop** (<https://desktop.github.com>).
     1. Choose *File → Add Local Repository →* the `paper-reader` folder. Say yes to "create a repository" if asked.
     2. Click **Publish repository**. Untick *Keep this code private*.
   - The web page's "upload files" button is not a good fit here: it allows only 100 files at a time, and the app has about 270.

3. **Turn on GitHub Pages**
   - In the repository, open **Settings → Pages**.
   - Under *Build and deployment*, set *Source* to **Deploy from a branch**, *Branch* to **main**, and the folder to **/ (root)**. Click **Save**.
   - Wait 1–2 minutes. Your app address is **`https://YOUR-USER-NAME.github.io/paper-reader/`**.

> ⚠️ **Keep this address forever.** Each device stores your library under the app's address. If you rename the repository, change your user name or move the app elsewhere, the app at the new address starts with an **empty library**. If you must move it, first make a backup (see step 5), then import the backup and your book files at the new address.

---

## 2. Install on your Android phone (Chrome)

1. Open **Chrome** and go to your app address.
2. Wait a few seconds until the message **"Ready to work offline"** appears. The whole app is now on the phone.
3. Tap **⋮** (top right) → **Install app** (on some phones: **Add to Home screen → Install**).
4. Paper Reader is now on your home screen and in your app list. It opens full-screen, like any app.

**Adding books on the phone**
- In the app: tap **+ / Import** and pick files. EPUB, PDF, TXT, Markdown, Word (.docx), HTML and FB2 all work.
- From another app (Files, Drive, Downloads, Telegram, e-mail…): long-press or open the file → **Share → Paper Reader**. The app opens and imports it.

**Turn on flight mode and open the app: it should still work.** That's the offline check.

---

## 3. Install on your Mac (Chrome)

1. Open **Chrome** and go to your app address.
2. Wait until **"Ready to work offline"** appears.
3. Click the **install icon** at the right end of the address bar: a small screen with a down-arrow.
   Or use **⋮ → Cast, save and share → Install page as app…** Then click **Install**.
4. Paper Reader now appears in Launchpad, in Applications (in a "Chrome Apps" folder) and in the Dock while it's open. You can keep it in the Dock: right-click the icon → *Options → Keep in Dock*.

**Adding books on the Mac**
- Drag files onto the app window, or click **Import**.
- In **Finder**, right-click a book → **Open With → Paper Reader**. The first time you may need *Open With → Other…*, and Chrome may ask whether Paper Reader may open files: choose **Allow**.

**Firefox:** the app works in Firefox too, also offline once loaded. Firefox on Mac can't *install* it as an app, so there's no Dock icon and no Finder *Open With*. Firefox and Chrome each keep their **own separate library**, so pick one browser as your main one (Chrome is recommended).

---

## 4. Updates

- When a new version is published, the app downloads it quietly the next time you open it **with internet**.
- You then see **"New version available · Reload"**. Tap **Reload**, or ignore it and keep reading. The update is used the next time the app starts.
- Updates **never touch your library**: books, notes, bookmarks and settings stay as they are.

**For whoever publishes an update** (Claude or you):
1. Run `python3 tools/build-sw.py` in the `paper-reader` folder. It refreshes the list of files the app keeps offline and the version number. **Without this step, installed apps won't notice the update or may miss new files.**
2. Upload or push the changed files to the same repository.

---

## 5. Backups, and moving between phone and Mac

There is no server, so the phone and the Mac don't sync by themselves.

- **Make a backup:** *Settings → Storage & backup → Export backup*. This saves one small file with your notes, bookmarks, highlights, reading positions, shelves and settings. Book files aren't included, so it stays small.
- **Restore or carry over:** move the backup file to the other device (AirDrop, Google Drive, e-mail to yourself, cable). Then use *Settings → Storage & backup → Import backup*. Where both devices changed the same thing, the newest edit wins.
- **Books** are imported separately on each device. Import the same file and the app recognises it: your restored position and notes attach to it.
- **Keep my library safe** (in Settings) asks the browser never to clear the app's storage. Installed apps usually get this automatically.
- **Warning:** uninstalling the app or clearing Chrome's site data for the app address **deletes that device's library**. Export a backup first.

---

## Troubleshooting

| Problem | Fix |
|---|---|
| No "Install app" option | Make sure you're in Chrome (not an in-app browser), wait for "Ready to work offline", and reload once. |
| "Paper Reader" missing from the Share menu | The app must be installed first (step 2). Some apps hide less-used share targets under *More*. |
| App shows an old version | Open it with internet, wait for "New version available", and tap **Reload**. Or close the app completely and open it again. |
| Library is empty after moving the app | The address changed (see the warning in step 1). Import your backup and the book files. |
