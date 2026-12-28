// The projector window. It only displays what the worksheet sends it.
import { useEffect, useState } from 'react';
import { Recorded } from './Recorded';
import { room } from './api';
import type { RoomData } from './model';
import { NOTHING, type History } from './lookback';

export function Room() {
  const [data, setData] = useState<RoomData | null>(null);

  const [history, setHistory] = useState<History>(NOTHING);

  useEffect(() => {
    const listening = Promise.all([room.onShow(setData), room.onHistory(setHistory)]);
    listening.then(room.ready); // ask for the current state once we can hear the answer
    return () => void listening.then((stops) => stops.forEach((stop) => stop()));
  }, []);

  if (!data) return <main className="room">Waiting for the worksheet…</main>;

  const list = (title: string, words: string[]) => (
    <section>
      <h2>{title}</h2>
      {words.length ? words.map((w, i) => <p key={i}>{w}</p>) : <p className="none">None yet</p>}
    </section>
  );

  return (
    <main className="room">
      <header>
        <strong>{data.title}</strong>
        <span>
          {data.node}. {data.deviation}
        </span>
      </header>
      {/* Near the top: the bottom of a window is the first thing to fall off a screen. */}
      <p className="typing" aria-live="off">
        <strong>Scribe</strong> {data.typing}
      </p>
      <div className="columns">
        <div>
          <h2>Cause {data.causeCount > 0 && `${data.causeNumber} of ${data.causeCount}`}</h2>
          <p className="big">{data.cause || '—'}</p>
          {data.ratings.length > 0 && (
            <ul className="ratings">
              {data.ratings.map((rating) => (
                <li key={rating.stage}>
                  {rating.stage}
                  <strong style={{ background: rating.color, color: rating.ink }}>{rating.text}</strong>
                </li>
              ))}
            </ul>
          )}
          <section>
            <h2>Consequence</h2>
            <p>{data.consequence || '—'}</p>
          </section>
          {list('Safeguards', data.safeguards)}
          {list('Recommendations', data.recommendations)}
        </div>
        <aside>
          <h2>Design intent</h2>
          <p>{data.intent || '—'}</p>
          <h2>Progress in this node</h2>
          <p>
            {data.deviationsDone} of {data.deviationCount} deviations started
          </p>
        </aside>
      </div>
      <Recorded history={history} deviationId={data.deviationId} causeId={data.causeId} />
    </main>
  );
}
