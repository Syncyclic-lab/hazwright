// The pages of the report, exactly as the PDF has them: the PDF is built, then
// drawn here by pdf.js (the PDF reader inside Firefox).
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { useEffect, useRef, useState } from 'react';

GlobalWorkerOptions.workerSrc = workerUrl;

/** One page, drawn when it is scrolled near, so that a long report stays quick. */
function Sheet({ pdf, number, ratio }: { pdf: PDFDocumentProxy; number: number; ratio: number }) {
  const holder = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [pageRatio, setPageRatio] = useState(ratio);

  useEffect(() => {
    setPageRatio(ratio);
  }, [ratio]);

  useEffect(() => {
    const watch = new IntersectionObserver(([entry]) => setNear(!!entry?.isIntersecting), { rootMargin: '600px' });
    watch.observe(holder.current!);
    return () => watch.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    let stopped = false;
    let renderTask: { cancel: () => void } | undefined;
    let loadedPage: { cleanup: () => void } | undefined;
    void (async () => {
      const page = await pdf.getPage(number);
      loadedPage = page;
      if (stopped || !holder.current) {
        page.cleanup();
        return;
      }
      const base = page.getViewport({ scale: 1 });
      const actualRatio = base.width / Math.max(1, base.height);
      setPageRatio(actualRatio);
      const isPortrait = actualRatio < 1;
      const targetCssWidth = Math.min(holder.current.clientWidth || (isPortrait ? 660 : 900), isPortrait ? 680 : 900);
      const width = Math.max(120, targetCssWidth) * window.devicePixelRatio;
      const viewport = page.getViewport({ scale: width / base.width });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const task = page.render({ canvas, viewport });
      renderTask = task;
      await task.promise;
      // The old drawing stays until the new one is ready, so nothing flickers.
      if (!stopped && holder.current) holder.current.replaceChildren(canvas);
    })()
      .catch(() => {}) // the report changed while this page was being drawn
      .finally(() => {
        if (stopped) loadedPage?.cleanup();
      });
    return () => {
      stopped = true;
      renderTask?.cancel();
      loadedPage?.cleanup();
    };
  }, [pdf, number, near]);

  const orientation = pageRatio < 1 ? 'portrait' : 'landscape';

  return (
    <div
      ref={holder}
      className={`report-sheet is-${orientation}`}
      data-orientation={orientation}
      style={{ aspectRatio: pageRatio }}
      role="img"
      aria-label={`Page ${number}`}
    />
  );
}

export function Preview({ bytes, ratio }: { bytes: Uint8Array | undefined; ratio: number }) {
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [error, setError] = useState('');

  useEffect(() => {
    if (!bytes) return;
    let stopped = false;
    // pdf.js takes the bytes it is given for itself, so it gets a copy.
    const task = getDocument({ data: bytes.slice() });
    task.promise.then(
      (opened) => {
        if (stopped) return void task.destroy();
        setError('');
        setPdf(opened);
      },
      (reason) => !stopped && setError(String(reason)),
    );
    return () => void (stopped = true);
  }, [bytes]);

  // The document on screen is closed once another has taken its place.
  useEffect(() => () => void pdf?.loadingTask.destroy(), [pdf]);

  if (error) return <p className="hint">The preview could not be drawn: {error}</p>;
  if (!pdf) return <p className="hint">Drawing the pages…</p>;
  return (
    <>
      {Array.from({ length: pdf.numPages }, (_, i) => (
        <Sheet key={i} pdf={pdf} number={i + 1} ratio={ratio} />
      ))}
    </>
  );
}
