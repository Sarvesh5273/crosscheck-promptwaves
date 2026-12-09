# Accessibility check: public filing review

**9 December 2026 · Chrome for Testing 159.0.8154.6 on macOS.** The production Next.js `/` page and the static public export were served over loopback. Both were tested with browser keyboard input, the accessibility tree, rendered screenshots and computed styles. To repeat on the export: run `npm run export:public`, serve the printed directory locally and open its `index.html`.

| Check | Observed result |
| --- | --- |
| Keyboard and labels | Tab reached the quarter disclosure, half-year disclosure, primary exhibit link, accession link and confirming exhibit link, in that order. Shift+Tab retraced the order. The three underlined links had distinct accessible names. Enter requested the corresponding SEC URLs; the requests were intercepted locally. There are no public form fields. |
| Disclosures and focus | Enter opened each disclosure and Space closed it, keeping focus on the summary. Chrome exposed the expanded state and a stable name, without the decorative plus/minus. Calculation terms and definitions entered the accessibility tree only when expanded. The focused summary now has a complete inset ring; previously only the top edge was visible when collapsed. |
| Structure | The document language was English and its title was “Crosscheck · Infosys filing review”. The tree contained a banner, one main landmark, one level-one heading and four named regions with level-two headings. Both native tables had distinct period captions, four column headers and four row headers each. |
| Contrast | The lowest observed normal-text ratio was **5.76:1** (muted text `#52635b` on `#f3f4ee`); source links were **10.24:1**. The 3 CSS-pixel focus outline was **4.04:1** on the card and **3.69:1** inside a hovered disclosure. These exceed the AA checks used here: 4.5:1 for normal text and 3:1 for the visible focus indicator. |
| Reflow and zoom | With both calculations open, a 1280-pixel-wide window had layout widths of 1280, 640 and 320 CSS pixels at native browser zoom of 100%, 200% and 400%. Document scroll width matched the viewport in each case and at separate 390- and 320-pixel widths. Table text stayed within its cells, source links wrapped, and the “Public filings” masthead label remained visible. |

## Optional private desk

Source inspection found labels for the feed fields, pressed states on the mode buttons, status/error announcements, and a native modal source reader with a named close button. Isolated blank controls using the release stylesheet reproduced two contrast issues: the citation focus ring on the dark panel improved from **2.67:1 to 8.75:1**, and the input/textarea border against its surrounding card from **1.70:1 to 3.92:1**.

The two remaining source findings were corrected: the wide comparison region in `app/sensitivity-detail.tsx` now has a keyboard tab stop and accessible name, and the observations table in `app/portfolio-detail.tsx` now has a caption and explicit row/column header scopes. These private-only changes were source-reviewed; private workflows, screen-reader speech and external documents were not tested end to end. This is a scoped audit, not WCAG certification.
