// Measures of a text selection on a page, shared by the e2e checks
// (selection.e2e.mjs, tabs.e2e.mjs).

/**
 * Compares screenshots of a page without and with a selection (PNG buffers).
 * On the pixels white without the selection, the highlight darkens them by a
 * fixed amount where it is painted once and about twice as much where it is
 * painted twice: `doubled` counts the pixels darkened clearly more than the
 * most frequent drop. `textKept` is the share of the page's dark (text)
 * pixels that stay dark under the selection: the text must stay readable.
 */
export async function highlightStats(page, before, after) {
  return page.evaluate(async ([a, b]) => {
    const load = async (b64) => {
      const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const ctx = c.getContext("2d");
      ctx.drawImage(bmp, 0, 0);
      return ctx.getImageData(0, 0, bmp.width, bmp.height).data;
    };
    const [pa, pb] = await Promise.all([load(a), load(b)]);
    const hist = new Array(256).fill(0);
    let tinted = 0, dark = 0, darkKept = 0, max = 0;
    for (let i = 0; i < pa.length; i += 4) {
      if (pa[i] < 80 && pa[i + 1] < 80 && pa[i + 2] < 80) {
        dark++;
        if (pb[i] < 100 && pb[i + 1] < 100 && pb[i + 2] < 100) darkKept++;
        continue;
      }
      if (pa[i] < 245 || pa[i + 1] < 245 || pa[i + 2] < 245) continue;
      const d = Math.max(pa[i] - pb[i], pa[i + 1] - pb[i + 1], pa[i + 2] - pb[i + 2]);
      if (d <= 6) continue;
      hist[d]++;
      tinted++;
      if (d > max) max = d;
    }
    const mode = hist.indexOf(Math.max(...hist));
    let doubled = 0;
    for (let d = Math.ceil(mode * 1.3 + 4); d < 256; d++) doubled += hist[d];
    return { tinted, doubled, mode, max, share: tinted ? doubled / tinted : 1, textKept: dark ? darkKept / dark : 1 };
  }, [before.toString("base64"), after.toString("base64")]);
}

/**
 * The text layers of the pages in `scope` (a CSS selector): how many each
 * page has, and how many spans repeat another one of the same page (same
 * text at the same place): a layer built twice would highlight twice.
 */
export async function textLayerStructure(page, scope = "body") {
  return page.evaluate((scope) => {
    const pages = [...document.querySelectorAll(`${scope} .page-wrapper`)];
    let layers = 0, extraLayers = 0, duplicates = 0, spans = 0;
    for (const w of pages) {
      const ls = w.querySelectorAll(".page-text-layer");
      layers += ls.length;
      if (ls.length > 1) extraLayers += ls.length - 1;
      const seen = new Set();
      for (const s of w.querySelectorAll(".page-text-layer span")) {
        spans++;
        const key = `${s.textContent}|${s.style.left}|${s.style.top}|${s.style.fontSize}`;
        if (seen.has(key)) duplicates++;
        seen.add(key);
      }
    }
    return { pages: pages.length, layers, extraLayers, duplicates, spans };
  }, scope);
}
