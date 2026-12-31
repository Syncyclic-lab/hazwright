import { useCallback, useEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from 'react';
import type { DragDropHint, LiveCtx } from './types';

export interface ConsequenceDragController {
  dragScenarioId: string | null;
  dropHint: DragDropHint | null;
  onPointerDownScenario: (event: ReactPointerEvent<HTMLElement>, scenarioId: string) => void;
}

/**
 * Pointer-event drag-and-drop state machine for reordering consequence sub-rows
 * within or across cause groups (Audit-3 Task 8 / H1).
 *
 * Uses pointer events instead of HTML5 `draggable` so Tauri WebView2 on Windows
 * never intercepts the gesture, with a 4px activation slack, edge auto-scroll,
 * and Escape cancellation.
 */
export function useConsequenceDrag(
  tableRef: MutableRefObject<HTMLTableElement | null>,
  ctxRef: MutableRefObject<LiveCtx>,
): ConsequenceDragController {
  const [dragScenarioId, setDragScenarioId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<DragDropHint | null>(null);
  const pointerDragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => pointerDragCleanupRef.current?.(), []);

  const onPointerDownScenario = useCallback(
    (event: ReactPointerEvent<HTMLElement>, scenarioId: string) => {
      if (event.button !== 0) return;
      event.preventDefault();
      // Leaving an active text box commits any typed wording before rows reorder.
      if (document.activeElement instanceof HTMLElement && document.activeElement !== event.currentTarget) {
        document.activeElement.blur();
      }
      const handle = event.currentTarget;
      const pointerId = event.pointerId;
      try {
        handle.setPointerCapture(pointerId);
      } catch {
        // Synthetic WebDriver pointers may not have an active capture target.
      }

      const SLACK = 4;
      const EDGE_ZONE = 48;
      const startX = event.clientX;
      const startY = event.clientY;
      let moving = false;
      let lastClientY = startY;
      let scrollRaf: number | null = null;
      let target: { causeId: string; scenarioId: string; index: number; edge: 'before' | 'after' } | null = null;

      const findScrollHost = (): HTMLElement | null => {
        const table = tableRef.current;
        if (!table) return null;
        let cur: HTMLElement | null = table.parentElement;
        while (cur) {
          const style = getComputedStyle(cur);
          if ((style.overflowY === 'auto' || style.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight) {
            return cur;
          }
          cur = cur.parentElement;
        }
        return table.closest<HTMLElement>('.sheet-scroll');
      };

      const updateTarget = (clientY: number) => {
        const table = tableRef.current;
        if (!table) return;
        const rows = [...table.querySelectorAll<HTMLTableRowElement>('tr[data-scenario]')];
        if (!rows.length) return;
        let picked: HTMLTableRowElement = rows[0]!;
        let bestDist = Infinity;
        for (const row of rows) {
          const rect = row.getBoundingClientRect();
          if (clientY >= rect.top && clientY <= rect.bottom) {
            picked = row;
            bestDist = 0;
            break;
          }
          const dist = clientY < rect.top ? rect.top - clientY : clientY - rect.bottom;
          if (dist < bestDist) {
            bestDist = dist;
            picked = row;
          }
        }
        const rect = picked.getBoundingClientRect();
        const targetCauseId = picked.dataset.cause ?? '';
        const targetScenarioId = picked.dataset.scenario ?? '';
        if (!targetCauseId || !targetScenarioId) return;
        const edge: 'before' | 'after' = clientY < rect.top + rect.height / 2 ? 'before' : 'after';
        const causeRows = [
          ...table.querySelectorAll<HTMLTableRowElement>(`tbody[data-cause="${CSS.escape(targetCauseId)}"] tr[data-scenario]`),
        ];
        const index = Math.max(0, causeRows.indexOf(picked));
        target = { causeId: targetCauseId, scenarioId: targetScenarioId, index, edge };
        setDropHint((prev) =>
          prev && prev.causeId === targetCauseId && prev.scenarioId === targetScenarioId && prev.edge === edge
            ? prev
            : { causeId: targetCauseId, scenarioId: targetScenarioId, edge },
        );
      };

      const stopEdgeScroll = () => {
        if (scrollRaf !== null) {
          cancelAnimationFrame(scrollRaf);
          scrollRaf = null;
        }
      };

      const tickEdgeScroll = () => {
        scrollRaf = null;
        if (!moving) return;
        const host = findScrollHost();
        if (!host) return;
        const rect = host.getBoundingClientRect();
        let delta = 0;
        if (lastClientY < rect.top + EDGE_ZONE) {
          delta = -Math.max(4, Math.round(((rect.top + EDGE_ZONE - lastClientY) / EDGE_ZONE) * 14));
        } else if (lastClientY > rect.bottom - EDGE_ZONE) {
          delta = Math.max(4, Math.round(((lastClientY - (rect.bottom - EDGE_ZONE)) / EDGE_ZONE) * 14));
        }
        if (delta !== 0) {
          host.scrollTop += delta;
          updateTarget(lastClientY);
          scrollRaf = requestAnimationFrame(tickEdgeScroll);
        }
      };

      const cleanup = () => {
        stopEdgeScroll();
        window.removeEventListener('pointermove', onMove, true);
        window.removeEventListener('pointerup', onUp, true);
        window.removeEventListener('pointercancel', onCancel, true);
        window.removeEventListener('keydown', onKey, true);
        try {
          if (handle.hasPointerCapture?.(pointerId)) handle.releasePointerCapture(pointerId);
        } catch {
          // ignore
        }
        pointerDragCleanupRef.current = null;
        setDragScenarioId(null);
        setDropHint(null);
      };

      const onMove = (ev: globalThis.PointerEvent) => {
        lastClientY = ev.clientY;
        if (!moving) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < SLACK) return;
          moving = true;
          setDragScenarioId(scenarioId);
        }
        ev.preventDefault();
        updateTarget(ev.clientY);
        if (scrollRaf === null) scrollRaf = requestAnimationFrame(tickEdgeScroll);
      };

      const onUp = () => {
        const committed = moving ? target : null;
        cleanup();
        if (!committed || committed.scenarioId === scenarioId || !ctxRef.current.edits.moveConsequence) return;
        let pos = committed.edge === 'after' ? committed.index + 1 : committed.index;
        const sourceEntry = ctxRef.current.entries.get(scenarioId);
        if (sourceEntry?.parent === committed.causeId) {
          const siblings = ctxRef.current.index.childrenOf(committed.causeId);
          const sourceIndex = siblings.findIndex((x) => x.id === scenarioId);
          if (sourceIndex >= 0 && sourceIndex < pos) pos -= 1;
          if (sourceIndex === pos) return;
        }
        ctxRef.current.edits.moveConsequence(scenarioId, committed.causeId, Math.max(0, pos));
      };

      const onCancel = () => cleanup();
      const onKey = (ev: globalThis.KeyboardEvent) => {
        if (ev.key === 'Escape') {
          ev.preventDefault();
          cleanup();
        }
      };

      pointerDragCleanupRef.current?.();
      pointerDragCleanupRef.current = cleanup;
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onCancel, true);
      window.addEventListener('keydown', onKey, true);
    },
    [ctxRef, tableRef],
  );

  return { dragScenarioId, dropHint, onPointerDownScenario };
}
