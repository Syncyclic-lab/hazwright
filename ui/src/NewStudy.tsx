// Every new study starts here: pick a standard template or a blank one for HAZOP and for
// LOPA, or one of the team's own setup files. Nothing is chosen in advance.
import { useState } from 'react';
import { fileName, templates } from './recent';
import { HAZOP_METHODS, LOPA_METHODS, startFrom, type Method, type StartFrom } from './standard';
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
  const from = startFrom(own, hazop, lopa);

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
        {setups.length > 0 && (
          <fieldset>
            <legend>Or one of your own templates, which covers both</legend>
            {setups.map(({ path }) =>
              choice('own', path, fileName(path).replace(/\.hazsetup$/i, ''), path, own === path, () => setOwn(path)),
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
