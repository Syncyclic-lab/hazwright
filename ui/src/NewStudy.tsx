// Every new study starts here: pick a standard template or a blank one for HAZOP and for
// LOPA, or one of the team's own setup files, and say how LOPA numbers are written.
// Nothing is chosen in advance.
import { useEffect, useState } from 'react';
import { api } from './api';
import type { Numbers } from './lopa';
import { fileName, templates } from './recent';
import {
  HAZOP_METHODS,
  LOPA_METHODS,
  NUMBER_STYLES,
  numbersIn,
  startFrom,
  type Method,
  type StartFrom,
} from './standard';
import { Dialog } from './ui';
import './new-study.scss';

type Props = {
  onCreate: (from: StartFrom) => void;
  onClose: () => void;
  /** Importing asks the same question, in its own words. */
  title?: string;
  action?: string;
};

export function NewStudy({ onCreate, onClose, title = 'New study', action = 'Create study' }: Props) {
  const [hazop, setHazop] = useState('');
  const [lopa, setLopa] = useState('');
  const [own, setOwn] = useState('');
  const [setups] = useState(templates);
  const [numbers, setNumbers] = useState<Numbers | ''>('');
  /** How your own template writes numbers, which the dialog then starts on. */
  const [saved, setSaved] = useState<Numbers | ''>('');
  const style = numbers || (own ? saved : '');
  const from = startFrom(own, hazop, lopa, style);

  useEffect(() => {
    setSaved('');
    if (!own) return;
    let current = true;
    api.readSetup(own).then(
      (text) => current && setSaved(numbersIn(text)),
      () => {}, // the file has gone: creating the study will say so
    );
    return () => void (current = false);
  }, [own]);

  const choice = (group: string, value: string, name: string, about: string, on: boolean, pick: () => void) => (
    <label key={value} className="method">
      <input type="radio" name={group} value={value} checked={on} onChange={pick} />
      <span>
        <strong>{name}</strong>
        <small>{about}</small>
      </span>
    </label>
  );
  const methods = (title: string, group: string, list: Method[], picked: string, set: (id: string) => void) => (
    <fieldset>
      <legend>{title}</legend>
      {list.map((m) =>
        // Picking a method sets your own template aside.
        choice(group, m.id, m.name, m.about, !own && picked === m.id, () => {
          set(m.id);
          setOwn('');
        }),
      )}
    </fieldset>
  );

  return (
    <Dialog
      title={title}
      primaryText={action}
      secondaryText="Cancel"
      primaryDisabled={!from}
      onPrimary={() => from && onCreate(from)}
      onSecondary={onClose}
      onClose={onClose}
    >
      <div className="new-study">
        <p>Choose what each method starts from. You can change all of it later in Study setup.</p>
        <div className="both">
          {methods('HAZOP', 'hazop', HAZOP_METHODS, hazop, setHazop)}
          {methods('LOPA', 'lopa', LOPA_METHODS, lopa, setLopa)}
        </div>
        <fieldset>
          <legend>LOPA numbers</legend>
          <div className="both">
            {NUMBER_STYLES.map((n) => choice('numbers', n.id, n.name, n.about, style === n.id, () => setNumbers(n.id)))}
          </div>
        </fieldset>
        {setups.length > 0 && (
          <fieldset>
            <legend>Your own templates, to use instead of the HAZOP and LOPA ones above</legend>
            {setups.map(({ path }) =>
              choice('own', path, fileName(path).replace(/\.hazsetup$/i, ''), path, own === path, () => {
                setOwn(path);
                setNumbers('');
              }),
            )}
          </fieldset>
        )}
        <p className="note">
          Frequencies and PFDs in the templates are common example values. Check them against your company’s rules.
        </p>
      </div>
    </Dialog>
  );
}
