// The projector window. It only displays what the worksheet sends it. The team
// can hold the picture still (Freeze), switch between light and dark, and look
// back at what was recorded earlier (Recorded.tsx).
import { useCallback, useEffect, useReducer, useState } from 'react';
import { Recorded } from './Recorded';
import { api, room } from './api';
import { BLANK, THEME_KEY, nextScreen, readTheme } from './projector';
import type { RoomField } from './model';
import { Button } from './ui';
import './projector.scss';

const BUILT_IN = ['consequence', 'safeguards', 'recommendations'];

export function Room() {
  const [screen, dispatch] = useReducer(nextScreen, BLANK);
  const [theme, setTheme] = useState(() => readTheme(localStorage.getItem(THEME_KEY)));
  const [drawer, setDrawer] = useState(true);
  const [fullscreen, setFullscreen] = useState(false);
  const frozen = screen.held !== null;
  const { data, history } = screen.held ?? screen.live;

  const toggleFullscreen = useCallback(async (next?: boolean) => {
    const target = next ?? !fullscreen;
    try {
      const actual = await api.setRoomFullscreen(target);
      setFullscreen(actual);
    } catch {
      // ignore if window does not support fullscreen
    }
  }, [fullscreen]);

  useEffect(() => {
    void api.getRoomFullscreen().then(setFullscreen).catch(() => {});
  }, []);

  useEffect(() => {
    const listening = Promise.all([
      room.onShow((show) => dispatch({ show })),
      room.onHistory((history) => dispatch({ history })),
      room.onToggleFreeze(() => dispatch('freeze')),
    ]);
    listening.then(room.ready); // ask for the current state once we can hear the answer
    return () => void listening.then((stops) => stops.forEach((stop) => stop()));
  }, []);

  // The worksheet's status bar says whether the picture is held.
  useEffect(() => void room.frozen(frozen), [frozen]);

  // Ctrl+Shift+P freezes from this window; F11 toggles true OS fullscreen; Escape exits fullscreen.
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
      if (!event.ctrlKey || !event.shiftKey || event.key.toLowerCase() !== 'p') return;
      event.preventDefault(); // otherwise Windows offers to print
      dispatch('freeze');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullscreen, toggleFullscreen]);

  const switchTheme = () => {
    const next = theme === 'light' ? 'dark' : 'light';
    localStorage.setItem(THEME_KEY, next); // this computer's choice, not the study's
    setTheme(next);
  };

  if (!data) {
    return (
      <main className="room waiting" data-theme={theme}>
        Waiting for the worksheet…
      </main>
    );
  }

  const cause = data.fields.find((f) => f.id === 'cause');
  const ratings = data.fields.filter((f) => f.type === 'risk');
  const words = data.fields.filter((f) => f.id !== 'cause' && f.type !== 'risk');
  // The usual columns get a card each. The team's own are usually short (an owner,
  // a status), so they share one line and leave the height to the history below.
  const cards = words.filter((f) => BUILT_IN.includes(f.id));
  const own = words.filter((f) => !BUILT_IN.includes(f.id));
  const percent = data.deviationCount ? Math.round((100 * data.deviationsDone) / data.deviationCount) : 0;

  return (
    <main className={drawer ? 'room' : 'room alone'} data-theme={theme}>
      <header>
        <div className="where">
          <strong>{data.title}</strong>
          <span>
            {data.node} · {data.deviation}
          </span>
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
        <Button aria-expanded={drawer} onClick={() => setDrawer(!drawer)}>
          {drawer ? 'Hide history' : 'Show history'}
        </Button>
      </header>
      {/* Near the top: the bottom of a window is the first thing to fall off a screen. */}
      <p className="typing" aria-live="off">
        <strong>Scribe</strong> {data.typing}
      </p>
      <div className="now">
        <div>
          <div className="headline">
            <h2>
              {cause?.name ?? 'Cause'} {data.causeCount > 0 && `${data.causeNumber} of ${data.causeCount}`}
            </h2>
            {ratings.length > 0 && (
              <ul className="ratings">
                {ratings.map((rating) => (
                  <li key={rating.id}>
                    {rating.name}
                    <strong style={{ background: rating.color, color: rating.ink }}>
                      {rating.lines[0] ?? 'Not rated'}
                    </strong>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {cause && <p className="big">{cause.lines[0] ?? '—'}</p>}
          <div className="cards">
            {cards.map((field) => (
              <Card key={field.id} field={field} />
            ))}
          </div>
          {own.length > 0 && (
            <dl className="own">
              {own.map((field) => (
                <div key={field.id}>
                  <dt>{field.name}</dt>
                  <dd>{field.lines[0] ?? '—'}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        <aside>
          <h2>Design intent</h2>
          <p>{data.intent || '—'}</p>
          {data.nodeFields.map((field, i) => (
            <div key={i}>
              <h2>{field.name}</h2>
              <p>{field.value || '—'}</p>
            </div>
          ))}
          <h2>Progress in this node</h2>
          <p>
            {data.deviationsDone} of {data.deviationCount} deviations started ({percent}%)
          </p>
          <progress aria-label="Deviations started" value={data.deviationsDone} max={data.deviationCount || 1} />
        </aside>
      </div>
      {drawer && <Recorded history={history} deviationId={data.deviationId} causeId={data.causeId} />}
    </main>
  );
}

/** One column of the current cause. The consequence takes the full width. */
function Card({ field }: { field: RoomField }) {
  const numbered = field.id === 'safeguards' || field.id === 'recommendations';
  return (
    <section className={field.id === 'consequence' ? 'card wide' : 'card'}>
      <h2>
        {field.name} {numbered && field.lines.length > 0 && `(${field.lines.length})`}
      </h2>
      {field.lines.length === 0 ? (
        <p className="none">{numbered ? 'None yet' : '—'}</p>
      ) : numbered ? (
        <ol>
          {field.lines.map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ol>
      ) : (
        field.lines.map((line, i) => <p key={i}>{line}</p>)
      )}
    </section>
  );
}
