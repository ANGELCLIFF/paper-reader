# Low-CPU check (Chrome DevTools)

Goal from PLAN §7: **about 0% CPU while idle on a page**. A page turn is one cheap transform with no re-layout.
Run this on Chrome for Mac. Repeat it with a phone-sized window (DevTools device toolbar, ~390×800). For a real phone, connect it over USB and use `chrome://inspect`.

Open the app, import a long book (a few hundred pages), and open it in the reader at a normal page.

## 1. Idle numbers (Performance monitor)

1. DevTools → ⋮ → **More tools → Performance monitor**.
2. Leave the reader **untouched for 30 s**: mouse outside the window, no selection, menus closed.
3. Expected:

| Metric | Pass |
|---|---|
| CPU usage | **0%** (brief blips under 1% are OK) |
| Layouts / sec | **0** |
| Style recalcs / sec | **0** |
| JS heap size | flat (not climbing) |
| DOM Nodes | flat |
| JS event listeners | flat |

4. Repeat with the header **clock on**. Expect exactly one small blip per minute and nothing in between.
5. Repeat on the **homepage** (library grid) and in the **Notes** and **Bookmarks** views. Expected: all zeros.

Scripted variant (headless Chrome, no DevTools window): start Chrome with `--remote-debugging-port=9347`, open the app, then run `node tools/idle-check.mjs`. It prints the layout, style and script counts over 10 s of idle. All of them should be 0.

## 2. Nothing repaints at rest (Rendering panel)

1. DevTools → ⋮ → **More tools → Rendering**.
2. Tick **Paint flashing** and **Layout Shift Regions**.
3. Idle on a reader page for 10 s. Expect **no green flashes**.
4. Turn one page. Expect one flash of the text area only, with no flashing header, footer or whole screen.
5. Tick **Frame Rendering Stats**. While idle the frame counter must not run (no rAF loop).

## 3. Page turn cost with a 4× slower CPU (Performance panel)

1. DevTools → **Performance** → ⚙ → **CPU: 4× slowdown**. Use 6× to mimic a mid-range phone.
2. Click **Record**, turn 10 pages (arrow key or tap), then stop.
3. Expected for each page turn:
   - **no "Layout" or "Recalculate Style" event** with more than a few elements (≤ 1 ms each);
   - total main-thread work **under 16 ms**, ideally under 4 ms;
   - no long tasks (red corner) during turns.
4. Record the first open of a chapter and a font-size change. These *do* lay out; with the 4× throttle they should finish in **under ~300 ms** for a ~50k-character chapter.

## 4. Background work stays in the worker

1. Performance panel, CPU 4×. Record while importing a PDF.
2. Expected: the heavy work shows on the **worker** track. The **Main** track stays responsive (no long tasks over 50 ms apart from the final save), and scrolling the library during import stays smooth.

## 5. Quick grep (code review)

Run in the `paper-reader` folder. Each hit needs a reason:

```
grep -rnE "setInterval|requestAnimationFrame|backdrop-filter|filter:\s*blur|will-change" js css
```

Allowed: the minute-aligned clock `setTimeout` while the clock is shown; one-shot `requestAnimationFrame` for a single layout read; `will-change` only during an active slide animation.

## 6. Offline (related, same session)

Pass: DevTools → **Application → Service workers** shows *activated and running*. **Cache storage → paper-reader-app-…** holds as many entries as `PRECACHE` in `sw.js`. With **Network → Offline** ticked, reloading still shows the homepage, an open book still reads, and a new PDF import still converts.
