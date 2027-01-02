// The projector / conference-room window (Gate 2 overhaul: A11–A15b).
// Supports live in-place updates as the scribe types, multi-screen awareness (HAZOP, LOPA,
// Checklists, Setup), P&ID and Risk Matrix full/split views, global & per-section text sizing,
// multi-consequence grouping in history, and Spotlight mode for word-heavy scenarios.
import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { Recorded } from './Recorded';
import { RoomMatrixPanel } from './RoomMatrixPanel';
import { RoomPidPanel } from './RoomPidPanel';
import { quietControls } from './quiet-controls';
import { api, room } from '../study/api';
import {
  BLANK,
  ROOM_FONT_SCALE_KEY,
  ROOM_LAYOUT_KEY,
  ROOM_SECTION_SCALES_KEY,
  THEME_KEY,
  activeRoomFieldId,
  applyLiveEdit,
  clampRoomScale,
  estimateScenarioWords,
  matchesRoomField,
  nextScreen,
  readRoomFontScale,
  readRoomLayout,
  readRoomSectionScales,
  readTheme,
  resolveRoomView,
  type RoomLayout,
} from './projector';
import type { RoomChecklistScreen, RoomData, RoomField, RoomLopaScreen } from '../study/model';
import { Button } from '../shared/ui';
import './projector.scss';

const BUILT_IN = ['consequence', 'safeguards', 'recommendations'];

const LAYOUT_BUTTONS: readonly { id: RoomLayout; label: string; title: string }[] = [
  { id: 'sheet', label: 'Sheet', title: 'Standard HAZOP / active screen view' },
  { id: 'spotlight', label: 'Spotlight', title: 'Focus active section for word-heavy scenarios' },
  { id: 'split-pid', label: 'Split + P&ID', title: 'Side-by-side worksheet and highlighted P&ID' },
  { id: 'pid', label: 'P&ID', title: 'Full-screen highlighted P&ID' },
  { id: 'split-matrix', label: 'Split + Matrix', title: 'Side-by-side worksheet and Risk Matrix' },
  { id: 'matrix', label: 'Matrix', title: 'Full-screen Risk Matrix' },
];

export function Room() {
  const [screen, dispatch] = useReducer(nextScreen, BLANK);
  const [theme, setTheme] = useState(() => readTheme(localStorage.getItem(THEME_KEY)));
  const [layout, setLayoutState] = useState<RoomLayout>(() => readRoomLayout(localStorage.getItem(ROOM_LAYOUT_KEY)));
  const [fontScale, setFontScaleState] = useState(() => readRoomFontScale(localStorage.getItem(ROOM_FONT_SCALE_KEY)));
  const [sectionScales, setSectionScalesState] = useState<Record<string, number>>(() =>
    readRoomSectionScales(localStorage.getItem(ROOM_SECTION_SCALES_KEY)),
  );
  const [spotlightField, setSpotlightField] = useState<string>('consequence');
  const [drawer, setDrawer] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const [quiet, setQuiet] = useState(true);

  const frozen = screen.held !== null;
  const { data: rawData, history } = screen.held ?? screen.live;
  const data = useMemo(() => (rawData ? applyLiveEdit(rawData) : null), [rawData]);

  const setLayout = useCallback((next: RoomLayout) => {
    localStorage.setItem(ROOM_LAYOUT_KEY, next);
    setLayoutState(next);
  }, []);

  const stepGlobalScale = useCallback((delta: number) => {
    setFontScaleState((prev) => {
      const next = clampRoomScale(prev + delta);
      localStorage.setItem(ROOM_FONT_SCALE_KEY, String(next));
      return next;
    });
  }, []);

  const resetGlobalScale = useCallback(() => {
    localStorage.setItem(ROOM_FONT_SCALE_KEY, '1');
    setFontScaleState(1);
  }, []);

  const stepSectionScale = useCallback((sectionId: string, delta: number) => {
    setSectionScalesState((prev) => {
      const nextVal = clampRoomScale((prev[sectionId] ?? 1) + delta, 0.7, 1.8);
      const next = { ...prev, [sectionId]: nextVal };
      localStorage.setItem(ROOM_SECTION_SCALES_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const resetSectionScale = useCallback((sectionId: string) => {
    setSectionScalesState((prev) => {
      const next = { ...prev };
      delete next[sectionId];
      localStorage.setItem(ROOM_SECTION_SCALES_KEY, JSON.stringify(next));
      return next;
    });
  }, []);

  const toggleFullscreen = useCallback(
    async (next?: boolean) => {
      const target = next ?? !fullscreen;
      try {
        const actual = await api.setRoomFullscreen(target);
        setFullscreen(actual);
      } catch {
        // ignore if window does not support fullscreen
      }
    },
    [fullscreen],
  );

  useEffect(() => {
    void api.getRoomFullscreen().then(setFullscreen).catch(() => {});
  }, []);

  useEffect(() => {
    const listening = Promise.all([
      room.onShow((show) => dispatch({ show })),
      room.onHistory((hist) => dispatch({ history: hist })),
      room.onToggleFreeze(() => dispatch('freeze')),
    ]);
    listening.then(room.ready);
    return () => void listening.then((stops) => stops.forEach((stop) => stop()));
  }, []);

  useEffect(() => void room.frozen(frozen), [frozen]);

  useEffect(() => {
    const controls = quietControls(setQuiet);
    window.addEventListener('pointermove', controls.moved);
    window.addEventListener('pointerdown', controls.wake);
    return () => {
      controls.stop();
      window.removeEventListener('pointermove', controls.moved);
      window.removeEventListener('pointerdown', controls.wake);
    };
  }, []);

  // Follow the scribe's active or selected field in Spotlight mode and auto-scroll it into view (A11, A15b).
  const activeFieldId = activeRoomFieldId(data);
  const matchedSpotlightFieldId = useMemo(() => {
    if (!data || !activeFieldId) return null;
    const match = data.fields.find((f) => f.type !== 'risk' && matchesRoomField(f, activeFieldId));
    return match?.id ?? null;
  }, [data, activeFieldId]);

  useEffect(() => {
    if (matchedSpotlightFieldId) {
      setSpotlightField(matchedSpotlightFieldId);
    }
    if (!activeFieldId) return;
    const el =
      document.querySelector<HTMLElement>('.room [data-live-field="true"]') ??
      document.querySelector<HTMLElement>('.room [data-selected-field="true"]');
    el?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [activeFieldId, matchedSpotlightFieldId, data?.causeId]);

  // Keep the active scenario row in "Recorded so far" scrolled into view when switching rows or deviations.
  useEffect(() => {
    if (!data?.causeId) return;
    document.querySelector<HTMLElement>('.recorded tr[aria-current="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [data?.causeId, data?.deviationId, history]);

  // Keyboard shortcuts: F11 fullscreen, Escape exit fullscreen, Ctrl+Shift+P freeze, Ctrl+=/-/0 text zoom.
  useEffect(() => {
    if (location.hash !== '#room') return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'F11') {
        event.preventDefault();
        void toggleFullscreen();
        return;
      }
      if (event.key === 'Escape' && fullscreen) {
        event.preventDefault();
        void toggleFullscreen(false);
        return;
      }
      if (event.ctrlKey && !event.shiftKey && !event.altKey) {
        if (event.key === '=' || event.key === '+') {
          event.preventDefault();
          stepGlobalScale(0.1);
          return;
        }
        if (event.key === '-') {
          event.preventDefault();
          stepGlobalScale(-0.1);
          return;
        }
        if (event.key === '0') {
          event.preventDefault();
          resetGlobalScale();
          return;
        }
      }
      if (!event.ctrlKey || !event.shiftKey || event.key.toLowerCase() !== 'p') return;
      event.preventDefault();
      dispatch('freeze');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen, toggleFullscreen, stepGlobalScale, resetGlobalScale]);

  const switchTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light';
    localStorage.setItem(THEME_KEY, next);
    setTheme(next);
  };

  if (!data) {
    return (
      <main className="room waiting" data-theme={theme}>
        Waiting for the worksheet…
      </main>
    );
  }

  const plan = resolveRoomView(layout, data, drawer);
  const isSplit = plan.splitPanel !== null;
  const isFullSide = plan.fullPanel !== null;
  const showHistory = plan.showHistory;
  const wordCount = estimateScenarioWords(data);
  const showTypingBanner = Boolean(
    data.typing && (!data.liveEdit || data.liveEdit.fieldId === 'add-cause'),
  );

  const rootClass = [
    'room',
    !showHistory ? 'alone' : '',
    isSplit ? 'is-split' : '',
    isFullSide ? 'is-full-panel' : '',
    layout === 'spotlight' ? 'is-spotlight' : '',
    quiet ? 'is-quiet' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const renderPrimary = () => {
    if (plan.primary === 'lopa' && data.lopaScreen) {
      return <LopaRoomView screen={data.lopaScreen} />;
    }
    if (plan.primary === 'checklists' && data.checklistScreen) {
      return <ChecklistRoomView screen={data.checklistScreen} />;
    }
    return (
      <HazopRoomView
        data={data}
        spotlight={layout === 'spotlight'}
        spotlightField={spotlightField}
        onPickSpotlight={setSpotlightField}
        sectionScales={sectionScales}
        onStepSection={stepSectionScale}
        onResetSection={resetSectionScale}
        compact={isSplit}
        wordCount={wordCount}
        onSuggestSpotlight={() => setLayout('spotlight')}
      />
    );
  };

  return (
    <main
      className={rootClass}
      data-theme={theme}
      data-layout={layout}
      data-view={data.activeView ?? 'hazop'}
      data-selected-field={activeFieldId ?? undefined}
      data-badge-style={data.appearance?.badgeStyle}
      style={{
        ['--room-scale' as string]: String(fontScale),
        ...(data.appearance?.fontStack ? { fontFamily: data.appearance.fontStack } : {}),
        ...(theme === 'light' && data.appearance?.accentColor ? { ['--hw-accent' as string]: data.appearance.accentColor } : {}),
      }}
    >
      <header>
        <div className="where" title={`${data.title} — ${data.node} · ${data.deviation}`}>
          <strong className="where-title">{data.title}</strong>
          <span className="where-node">
            {data.node} · {data.deviation}
          </span>
          {data.activeView && data.activeView !== 'hazop' && (
            <span className="view-pill">{data.activeViewLabel || data.activeView.toUpperCase()}</span>
          )}
        </div>
        <div className="room-layout-group" role="group" aria-label="Room view layout">
          {LAYOUT_BUTTONS.map((btn) => (
            <Button
              key={btn.id}
              kind="subtle"
              className="layout-btn"
              title={btn.title}
              aria-pressed={layout === btn.id}
              onClick={() => setLayout(btn.id)}
            >
              {btn.label}
            </Button>
          ))}
        </div>
        <div className="room-zoom-group" role="group" aria-label="Global text size">
          <Button kind="subtle" title="Decrease text size (Ctrl+-)" aria-label="Decrease text size" onClick={() => stepGlobalScale(-0.1)}>
            A−
          </Button>
          <Button kind="subtle" className="zoom-readout" title="Reset text size (Ctrl+0)" onClick={resetGlobalScale}>
            {Math.round(fontScale * 100)}%
          </Button>
          <Button kind="subtle" title="Increase text size (Ctrl+=)" aria-label="Increase text size" onClick={() => stepGlobalScale(0.1)}>
            A+
          </Button>
        </div>
        <span className={frozen ? 'state frozen' : 'state'} role="status">
          {frozen ? 'Screen frozen' : 'Following scribe'}
        </span>
        <Button title="Ctrl+Shift+P" onClick={() => dispatch('freeze')}>
          {frozen ? 'Unfreeze' : 'Freeze screen'}
        </Button>
        <Button title="F11" aria-pressed={fullscreen} onClick={() => void toggleFullscreen()}>
          {fullscreen ? 'Exit full screen' : 'Full screen'}
        </Button>
        <Button onClick={switchTheme}>{theme === 'light' ? 'Dark' : 'Light'}</Button>
        {plan.canToggleHistory && (
          <Button aria-expanded={drawer} onClick={() => setDrawer(!drawer)}>
            {drawer ? 'Hide history' : 'Show history'}
          </Button>
        )}
      </header>
      {showTypingBanner && (
        <p className="typing" aria-live="off">
          <strong>Scribe</strong> {data.typing}
        </p>
      )}
      {plan.fullPanel === 'pid' ? (
        <div className="room-full-pane">
          <RoomPidPanel context={data.pidContext} />
        </div>
      ) : plan.fullPanel === 'matrix' ? (
        <div className="room-full-pane">
          <RoomMatrixPanel context={data.matrixContext} />
        </div>
      ) : plan.splitPanel !== null ? (
        <div className="room-split-body">
          <div className="room-split-left">{renderPrimary()}</div>
          <div className="room-split-right">
            {plan.splitPanel === 'pid' ? (
              <RoomPidPanel context={data.pidContext} compact />
            ) : (
              <RoomMatrixPanel context={data.matrixContext} compact />
            )}
          </div>
        </div>
      ) : (
        renderPrimary()
      )}
      {showHistory && (
        <Recorded
          history={history}
          deviationId={data.deviationId}
          causeId={data.causeId}
          fontScale={sectionScales.history ?? 1}
          onScaleChange={(d) => stepSectionScale('history', d)}
          onScaleReset={() => resetSectionScale('history')}
        />
      )}
    </main>
  );
}

function SectionSizer({
  label,
  scale,
  onStep,
  onReset,
}: {
  label: string;
  scale: number;
  onStep: (delta: number) => void;
  onReset: () => void;
}) {
  return (
    <span className="section-size" aria-label={`${label} text size`}>
      <button type="button" title={`Smaller ${label} text`} aria-label={`Smaller ${label} text`} onClick={() => onStep(-0.15)}>
        −
      </button>
      {scale !== 1 && (
        <button type="button" className="reset" title={`Reset ${label} text size`} onClick={onReset}>
          {Math.round(scale * 100)}%
        </button>
      )}
      <button type="button" title={`Larger ${label} text`} aria-label={`Larger ${label} text`} onClick={() => onStep(0.15)}>
        +
      </button>
    </span>
  );
}

function HazopRoomView({
  data,
  spotlight,
  spotlightField,
  onPickSpotlight,
  sectionScales,
  onStepSection,
  onResetSection,
  compact,
  wordCount,
  onSuggestSpotlight,
}: {
  data: RoomData;
  spotlight: boolean;
  spotlightField: string;
  onPickSpotlight: (id: string) => void;
  sectionScales: Record<string, number>;
  onStepSection: (id: string, delta: number) => void;
  onResetSection: (id: string) => void;
  compact: boolean;
  wordCount: number;
  onSuggestSpotlight: () => void;
}) {
  const cause = data.fields.find((f) => f.id === 'cause');
  const ratings = data.fields.filter((f) => f.type === 'risk');
  const words = data.fields.filter((f) => f.id !== 'cause' && f.type !== 'risk');
  const cards = words.filter((f) => BUILT_IN.includes(f.id));
  const own = words.filter((f) => !BUILT_IN.includes(f.id));
  const { progress } = data;
  const liveFieldId = data.liveEdit?.fieldId ?? null;
  const activeFieldId = activeRoomFieldId(data);
  const causeLive = Boolean(cause && matchesRoomField(cause, liveFieldId));
  const causeSelected = Boolean(cause && matchesRoomField(cause, activeFieldId));
  const causeScale = sectionScales.cause ?? 1;
  const detailScale = sectionScales.details ?? 1;

  if (spotlight) {
    const focusable = [cause, ...cards, ...own].filter((f): f is RoomField => Boolean(f));
    const focused = focusable.find((f) => f.id === spotlightField) ?? focusable[0];
    const focusScale = focused ? (sectionScales[focused.id] ?? 1) : 1;
    const numbered = focused && (focused.id === 'safeguards' || focused.id === 'recommendations');
    const focusedLive = Boolean(focused && matchesRoomField(focused, liveFieldId));
    const focusedSelected = Boolean(focused && matchesRoomField(focused, activeFieldId));
    return (
      <div className="now spotlight-now">
        <div className="spotlight-header">
          <div className="headline">
            <h2>
              {cause?.name ?? 'Cause'} {data.causeCount > 0 && `${data.causeNumber} of ${data.causeCount}`}
              {causeLive ? (
                <span className="live-badge">Live</span>
              ) : causeSelected ? (
                <span className="selected-badge">Selected</span>
              ) : null}
            </h2>
            {ratings.length > 0 && (
              <ul className="ratings">
                {ratings.map((rating) => {
                  const ratingLive = matchesRoomField(rating, liveFieldId);
                  const ratingSelected = matchesRoomField(rating, activeFieldId);
                  const ratingClass = [ratingLive ? 'is-live' : '', ratingSelected ? 'is-selected' : '']
                    .filter(Boolean)
                    .join(' ');
                  return (
                    <li
                      key={rating.id}
                      data-field={rating.id}
                      data-live-field={ratingLive ? 'true' : undefined}
                      data-selected-field={ratingSelected ? 'true' : undefined}
                      className={ratingClass || undefined}
                    >
                      {rating.name}
                      <strong style={{ background: rating.color, color: rating.ink }}>{rating.lines[0] ?? 'Not rated'}</strong>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
          {cause && (
            <p
              className={['big', 'spotlight-cause', causeLive ? 'is-live' : '', causeSelected ? 'is-selected' : '']
                .filter(Boolean)
                .join(' ')}
              data-field="cause"
              data-live-field={causeLive ? 'true' : undefined}
              data-selected-field={causeSelected ? 'true' : undefined}
              style={causeScale !== 1 ? { fontSize: `${1.25 * causeScale}em` } : undefined}
            >
              {cause.lines[0] ?? '—'}
              {causeLive && <span className="live-dot" aria-label="Editing live" />}
            </p>
          )}
          <div className="spotlight-tabs" role="tablist" aria-label="Scenario sections">
            {focusable.map((f) => {
              const tabLive = matchesRoomField(f, liveFieldId);
              const tabSelected = matchesRoomField(f, activeFieldId);
              return (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={focused?.id === f.id}
                  className={tabSelected ? 'is-selected' : undefined}
                  data-field={f.id}
                  data-live-field={tabLive ? 'true' : undefined}
                  data-selected-field={tabSelected ? 'true' : undefined}
                  onClick={() => onPickSpotlight(f.id)}
                >
                  <span>{f.name}</span>
                  {f.lines.length > 0 && <small>{f.lines.length}</small>}
                </button>
              );
            })}
          </div>
        </div>
        {focused && (
          <section
            className={['spotlight-stage', focusedLive ? 'is-live' : '', focusedSelected ? 'is-selected' : '']
              .filter(Boolean)
              .join(' ')}
            data-field={focused.id}
            data-live-field={focusedLive ? 'true' : undefined}
            data-selected-field={focusedSelected ? 'true' : undefined}
            style={focusScale !== 1 ? { fontSize: `${focusScale}em` } : undefined}
          >
            <div className="card-head">
              <h2>
                {focused.name}
                {focusedLive ? (
                  <span className="live-badge">Live</span>
                ) : focusedSelected ? (
                  <span className="selected-badge">Selected</span>
                ) : null}
              </h2>
              <SectionSizer
                label={focused.name}
                scale={focusScale}
                onStep={(d) => onStepSection(focused.id, d)}
                onReset={() => onResetSection(focused.id)}
              />
            </div>
            {focused.lines.length === 0 ? (
              <p className="none">{numbered ? 'None yet' : '—'}</p>
            ) : numbered ? (
              <ol>
                {focused.lines.map((line, i) => (
                  <li key={i} className={focused.liveIndex === i ? 'live-line' : undefined}>
                    {line}
                  </li>
                ))}
              </ol>
            ) : (
              focused.lines.map((line, i) => (
                <p key={i} className={focused.liveIndex === i ? 'live-line' : undefined}>
                  {line}
                </p>
              ))
            )}
          </section>
        )}
      </div>
    );
  }

  return (
    <div className={compact ? 'now is-compact' : 'now'}>
      <div>
        <div className="headline">
          <div className="headline-left">
            <h2>
              {cause?.name ?? 'Cause'} {data.causeCount > 0 && `${data.causeNumber} of ${data.causeCount}`}
              {causeLive ? (
                <span className="live-badge">Live</span>
              ) : causeSelected ? (
                <span className="selected-badge">Selected</span>
              ) : null}
            </h2>
            <SectionSizer
              label="Cause"
              scale={causeScale}
              onStep={(d) => onStepSection('cause', d)}
              onReset={() => onResetSection('cause')}
            />
          </div>
          {ratings.length > 0 && (
            <ul className="ratings">
              {ratings.map((rating) => {
                const ratingLive = matchesRoomField(rating, liveFieldId);
                const ratingSelected = matchesRoomField(rating, activeFieldId);
                const ratingClass = [ratingLive ? 'is-live' : '', ratingSelected ? 'is-selected' : '']
                  .filter(Boolean)
                  .join(' ');
                return (
                  <li
                    key={rating.id}
                    data-field={rating.id}
                    data-live-field={ratingLive ? 'true' : undefined}
                    data-selected-field={ratingSelected ? 'true' : undefined}
                    className={ratingClass || undefined}
                  >
                    {rating.name}
                    <strong style={{ background: rating.color, color: rating.ink }}>{rating.lines[0] ?? 'Not rated'}</strong>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        {cause && (
          <p
            className={['big', causeLive ? 'is-live' : '', causeSelected ? 'is-selected' : ''].filter(Boolean).join(' ')}
            data-field="cause"
            data-live-field={causeLive ? 'true' : undefined}
            data-selected-field={causeSelected ? 'true' : undefined}
            style={causeScale !== 1 ? { fontSize: `${1.3 * causeScale}em` } : undefined}
          >
            {cause.lines[0] ?? '—'}
          </p>
        )}
        {wordCount >= 75 && (
          <div className="word-heavy-hint">
            <span>Word-heavy scenario ({wordCount} words)</span>
            <Button kind="subtle" onClick={onSuggestSpotlight}>
              Switch to Spotlight
            </Button>
          </div>
        )}
        {data.allConsequences && data.allConsequences.length > 1 && (
          <div className="sibling-consequences" aria-label="All consequences for this cause">
            {data.allConsequences.map((sib) => (
              <span
                key={sib.id}
                className={sib.id === data.causeId ? 'sib-chip is-current' : 'sib-chip'}
              >
                <strong>{sib.letter}.</strong> {sib.detail || '(Blank consequence)'}
                {sib.rating && (
                  <em style={sib.color ? { background: sib.color, color: sib.ink } : undefined}>{sib.rating}</em>
                )}
              </span>
            ))}
          </div>
        )}
        <div className="cards">
          {cards.map((field) => (
            <Card
              key={field.id}
              field={field}
              isLive={matchesRoomField(field, liveFieldId)}
              isSelected={matchesRoomField(field, activeFieldId)}
              scale={sectionScales[field.id] ?? 1}
              onStep={(d) => onStepSection(field.id, d)}
              onReset={() => onResetSection(field.id)}
            />
          ))}
        </div>
        {own.length > 0 && (
          <dl className="own">
            {own.map((field) => {
              const ownLive = matchesRoomField(field, liveFieldId);
              const ownSelected = matchesRoomField(field, activeFieldId);
              const ownClass = [ownLive ? 'is-live' : '', ownSelected ? 'is-selected' : ''].filter(Boolean).join(' ');
              return (
                <div
                  key={field.id}
                  className={ownClass || undefined}
                  data-field={field.id}
                  data-live-field={ownLive ? 'true' : undefined}
                  data-selected-field={ownSelected ? 'true' : undefined}
                >
                  <dt>{field.name}</dt>
                  <dd>{field.lines[0] ?? '—'}</dd>
                </div>
              );
            })}
          </dl>
        )}
      </div>
      {!compact && (
        <aside style={detailScale !== 1 ? { fontSize: `${0.85 * detailScale}em` } : undefined}>
          <div className="card-head">
            <h2>Design intent</h2>
            <SectionSizer
              label="Node details"
              scale={detailScale}
              onStep={(d) => onStepSection('details', d)}
              onReset={() => onResetSection('details')}
            />
          </div>
          <p
            data-live-field={liveFieldId === 'intent' ? 'true' : undefined}
            data-selected-field={activeFieldId === 'intent' ? 'true' : undefined}
          >
            {data.intent || '—'}
          </p>
          {data.nodeFields.map((field, i) => (
            <div key={i}>
              <h2>{field.name}</h2>
              <p>{field.value || '—'}</p>
            </div>
          ))}
          {progress && (
            <>
              <h2>Progress in this node</h2>
              <p>
                {progress.words} ({progress.total ? Math.round((100 * progress.done) / progress.total) : 0}%)
              </p>
              <progress aria-label="Progress in this node" value={progress.done} max={progress.total || 1} />
            </>
          )}
        </aside>
      )}
    </div>
  );
}

/** One column of the current cause. The consequence takes the full width. */
function Card({
  field,
  isLive,
  isSelected,
  scale,
  onStep,
  onReset,
}: {
  field: RoomField;
  isLive: boolean;
  isSelected: boolean;
  scale: number;
  onStep: (delta: number) => void;
  onReset: () => void;
}) {
  const numbered = field.id === 'safeguards' || field.id === 'recommendations';
  const cls = [
    'card',
    field.id === 'consequence' ? 'wide' : '',
    isLive ? 'is-live' : '',
    isSelected ? 'is-selected' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <section
      className={cls}
      data-field={field.id}
      data-live-field={isLive ? 'true' : undefined}
      data-selected-field={isSelected ? 'true' : undefined}
      style={scale !== 1 ? { fontSize: `${scale}em` } : undefined}
    >
      <div className="card-head">
        <h2>
          {field.name} {numbered && field.lines.length > 0 && `(${field.lines.length})`}
          {isLive ? <span className="live-badge">Live</span> : isSelected ? <span className="selected-badge">Selected</span> : null}
        </h2>
        <SectionSizer label={field.name} scale={scale} onStep={onStep} onReset={onReset} />
      </div>
      {field.lines.length === 0 ? (
        <p className="none">{numbered ? 'None yet' : '—'}</p>
      ) : numbered ? (
        <ol>
          {field.lines.map((line, i) => (
            <li key={i} className={field.liveIndex === i ? 'live-line' : undefined}>
              {line}
            </li>
          ))}
        </ol>
      ) : (
        field.lines.map((line, i) => (
          <p key={i} className={field.liveIndex === i ? 'live-line' : undefined}>
            {line}
          </p>
        ))
      )}
    </section>
  );
}

function LopaRoomView({ screen }: { screen: RoomLopaScreen }) {
  return (
    <div className="room-module-view room-lopa-view" aria-label="Active LOPA sheet">
      <div className="headline">
        <div>
          <h2>LOPA Sheet</h2>
          <p className="big">{screen.title}</p>
        </div>
        <span className={`lopa-verdict-chip is-${screen.verdictState}`}>{screen.verdictText}</span>
      </div>
      {(screen.verdictNote || screen.independenceWarnings?.length) && (
        <div className="card room-lopa-warning" role="status">
          {screen.verdictNote && <p><strong>{screen.verdictNote}</strong></p>}
          {screen.independenceWarnings?.map((w, i) => (
            <p key={i}>{w}</p>
          ))}
        </div>
      )}
      <div className="lopa-summary-grid">
        <div className="card">
          <h2>Initiating Event</h2>
          <p>{screen.initiatingEvent || '—'}</p>
          <p className="meta">Frequency: <strong>{screen.initiatingFrequency}</strong></p>
        </div>
        <div className="card">
          <h2>Mitigated vs. Target</h2>
          <p>Mitigated: <strong>{screen.mitigatedFrequency}</strong></p>
          <p>Target: <strong>{screen.targetFrequency}</strong></p>
        </div>
      </div>
      <section className="card">
        <h2>Independent Protection Layers ({screen.layers.length})</h2>
        {screen.layers.length === 0 ? (
          <p className="none">No protection layers added yet.</p>
        ) : (
          <ol>
            {screen.layers.map((l, i) => (
              <li key={i} className={!l.counted ? 'is-uncounted' : undefined}>
                {l.name} — <strong>{l.pfd}</strong> {!l.counted && <em>(not counted)</em>}
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

function ChecklistRoomView({ screen }: { screen: RoomChecklistScreen }) {
  const pct = screen.total ? Math.round((100 * screen.done) / screen.total) : 0;
  return (
    <div className="room-module-view room-checklist-view" aria-label="Active Checklist">
      <div className="headline">
        <div>
          <h2>Checklist</h2>
          <p className="big">{screen.title}</p>
        </div>
        <span className="checklist-progress-chip">
          {screen.done} / {screen.total} answered ({pct}%)
        </span>
      </div>
      <table className="room-checklist-table">
        <thead>
          <tr>
            <th>Section</th>
            <th>Question</th>
            <th>Status</th>
            <th>Notes</th>
          </tr>
        </thead>
        <tbody>
          {screen.items.map((item, i) => (
            <tr key={i}>
              <td>{item.section}</td>
              <td>{item.prompt}</td>
              <td><span className={`chk-badge is-${item.status}`}>{item.status}</span></td>
              <td>{item.notes || '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
