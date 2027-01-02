// Sign-off: who approves the study, what each of them decided, and what is still unfinished.
import { Fragment, useEffect, useMemo, useRef } from 'react';
import { sectionState } from '../reports/section-state';
import { BufferedInput } from '../shared/BufferedInput';
import { Button } from '../shared/ui';
import type { Action } from '../study/api';
import { newId } from '../study/columns';
import type { Entries, Index } from '../study/model';
import { reportOf } from '../study/report';
import {
  addSignerAction, addTeamAction, CHANGED_SINCE, changedSince, decideAction, DECISIONS, removeSignerAction, setSignerAction,
  signersOf, teamNotListed, type Decision,
} from '../study/sign-off';
import { unfinishedIn, type Unfinished } from './unfinished';
import './sign-off.scss';

type Props = {
  entries: Entries;
  index: Index;
  hasHazop: boolean;
  /** Errors and warnings, or null while the checks are still running. */
  qualityCount: number | null;
  /** `said` is a note to show once it is saved, with an Undo button. */
  onChange: (build: (latest: Entries) => Action, said?: string) => void;
  onOpen: (place: Unfinished['open'] | 'report') => void;
};

export function SignOffScreen({ entries, index, hasHazop, qualityCount, onChange, onOpen }: Props) {
  const people = useMemo(() => signersOf(entries), [entries]), missing = useMemo(() => teamNotListed(entries), [entries]);
  const unfinished = useMemo(() => unfinishedIn(entries, index, qualityCount ?? 0, hasHazop), [entries, index, qualityCount, hasHazop]);
  const section = reportOf(entries).sections.find((s) => s.kind === 'signoff');
  const printed = section && sectionState(section, entries, index).on;

  const added = useRef('');
  useEffect(() => {
    if (!added.current) return;
    const box = document.querySelector<HTMLElement>(`[data-signer="${CSS.escape(added.current)}"] input`);
    if (box) { added.current = ''; box.focus(); }
  }, [people]);
  const addPerson = () => {
    const id = newId();
    added.current = id;
    onChange((cur) => addSignerAction(cur, id));
  };

  return (
    <div className="body no-side-list">
      <main className="setup-page sign-off">
        <header className="setup-head">
          <div>
            <h1>Sign-off</h1>
            <p>Record who approves this study and what they decided. Changes are saved as you make them.</p>
          </div>
        </header>

        <p className={unfinished.length ? 'sign-off-state is-open' : 'sign-off-state'} role="status">
          {unfinished.length > 0 ? (
            <>
              Not finished yet:{' '}
              {unfinished.map((u, i) => (
                <Fragment key={u.open}>
                  {i > 0 && (i === unfinished.length - 1 ? ' and ' : ', ')}
                  <button type="button" onClick={() => onOpen(u.open)}>{u.text}</button>
                </Fragment>
              ))}
              .{qualityCount === null && ' The quality checks are still running.'}
            </>
          ) : qualityCount === null ? 'The quality checks are still running.' : 'No unfinished work was found in this study.'}
        </p>

        {people.length > 0 ? (
          <div className="prep-table-wrap">
            <table className="prep-table">
              <thead>
                <tr>
                  <th scope="col">Name</th><th scope="col">Role</th><th scope="col" className="sign-off-decision">Decision</th>
                  <th scope="col" className="sign-off-date">Date</th><th scope="col" className="sign-off-comment">Comment</th><th scope="col" aria-label="Remove" />
                </tr>
              </thead>
              <tbody>
                {people.map((p, i) => {
                  const who = p.name.trim() || `person ${i + 1}`, changed = changedSince(entries, p);
                  const box = (key: 'name' | 'role' | 'date' | 'comment', label: string, type = 'text') => (
                    <BufferedInput
                      type={type} aria-label={`${label} ${key === 'name' ? `of person ${i + 1}` : `for ${who}`}`} value={p[key]} resetKey={p.id}
                      trimOnBlur onCommit={(value) => onChange((cur) => setSignerAction(cur, p.id, { [key]: value }))}
                    />
                  );
                  return (
                    <tr key={p.id} data-signer={p.id}>
                      <td>{box('name', 'Name')}</td>
                      <td>{box('role', 'Role')}</td>
                      <td>
                        <select
                          aria-label={`Decision for ${who}`} value={p.decision}
                          onChange={(e) => {
                            // Read now: by the time the change is built, the list is back on the saved choice.
                            const decision = e.target.value as Decision;
                            onChange((cur) => decideAction(cur, p.id, decision));
                          }}
                        >
                          {DECISIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                        </select>
                        {changed && (
                          <div className="sign-off-changed">
                            <span>{CHANGED_SINCE}</span>
                            <Button aria-label={`Approve again for ${who}`} onClick={() => onChange((cur) => decideAction(cur, p.id, p.decision))}>
                              Approve again
                            </Button>
                          </div>
                        )}
                      </td>
                      <td>{box('date', 'Date', 'date')}</td>
                      <td>{box('comment', 'Comment')}</td>
                      <td>
                        <Button
                          kind="subtle" aria-label={`Remove ${who}`}
                          onClick={() => onChange((cur) => removeSignerAction(cur, p.id), `Removed ${who} from the sign-off list.`)}
                        >
                          Remove
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <p>Nobody is on the list yet. People on the team list in Prep show here by themselves until you change this list.</p>
        )}

        <div className="sign-off-actions">
          <Button kind="primary" onClick={addPerson}>Add person</Button>
          {missing.length > 0 && <Button onClick={() => onChange(addTeamAction)}>Add from the team list ({missing.length})</Button>}
        </div>

        <p className="hint">
          After an approval, a change to the analysis, the risk matrix or the scope shows “{CHANGED_SINCE}”. Updating the owner, due date or status of a
          recommendation does not.
        </p>
        <p className="hint">
          {printed
            ? 'The report prints this table, with room for signatures.'
            : 'The report does not include this table now. To print it, tick its sign-off section.'}{' '}
          <Button onClick={() => onOpen('report')}>Open Report</Button>
        </p>
      </main>
    </div>
  );
}
