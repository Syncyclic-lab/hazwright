// Opening a file by dragging it from Windows onto the window.
import { useEffect, useRef, useState } from 'react';
import { api } from '../study/api';

/** Calls `dropped` with the files let go over the window. True while they are held over it. */
export function useFileDrop(dropped: (paths: string[]) => void): boolean {
  const [over, setOver] = useState(false);
  // We start listening once, but must always call the newest function.
  const latest = useRef(dropped);
  latest.current = dropped;

  useEffect(() => {
    const listening = api.onFileDrop(setOver, (paths) => latest.current(paths));
    return () => void listening.then((stop) => stop());
  }, []);

  return over;
}

/** Shown while a file is held over the window. */
export function DropHint() {
  return (
    <div className="drop-hint">
      <p>Drop to open the study</p>
    </div>
  );
}
