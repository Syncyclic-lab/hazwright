// Every new study starts here: pick a study mode and what each method starts from,
// or one of the team's own setup files. Nothing in HAZOP/LOPA is chosen in advance
// for the default HAZOP + LOPA mode.
import { useEffect, useState } from 'react';
import { api } from '../study/api';
import type { Numbers } from '../study/lopa';
import type { FirstMethod, StudyMode } from '../study/study-mode';
import { fileName, templates } from '../study/recent';
import {
  HAZOP_METHODS,
  LOPA_METHODS,
  NUMBER_STYLES,
  numbersIn,
  startFrom,
  type Method,
  type StartFrom,
} from './standard';
import { Dialog } from '../shared/ui';
import './new-study.scss';

export type NewStudyChoice = StartFrom & {
  studyMode?: StudyMode;
  passphrase?: string;
  /** Used as the title and to suggest a file name. Blank: the file's name is the title. */
  name?: string;
  method?: FirstMethod;
};

const MODE_OPTIONS: { id: StudyMode; name: string; about: string }[] = [
  { id: 'hazop-lopa', name: 'HAZOP + LOPA', about: 'Full PHA suite with HAZOP worksheets, LOPA, P&ID, checklists, bowties, and reports.' },
  { id: 'hazop-only', name: 'HAZOP only', about: 'Focused HAZOP facilitation without LOPA sheets or number style setup.' },
  { id: 'lopa-only', name: 'LOPA only', about: 'Standalone LOPA sheets, IPL credits, and SIL gap checks.' },
  { id: 'pid-pha', name: 'P&ID-based PHA', about: 'Start in P&ID with drawing markups linked to HAZOP and LOPA.' },
  { id: 'checklists-only', name: 'Checklists only', about: 'OSHA / CCPS compliance and custom checklists with action tracking.' },
  { id: 'bowtie-only', name: 'Bowtie', about: 'Barrier-based bowtie diagrams mapping threats, top events, and consequences.' },
  {
    id: 'whatif-checklist',
    name: 'What-If / Checklist',
    about: 'Combined What-If brainstorming and structured safety checklist analysis with risk ranking.',
  },
  {
    id: 'dha',
    name: 'Dust Hazard Analysis (DHA — NFPA 652/660)',
    about: 'NFPA 652 / 660 combustible dust hazard analysis: explosion pentagon, venting, isolation, and housekeeping.',
  },
  {
    id: 'risk-assessment',
    name: 'Risk assessment (TRA / FMEA / SWIFT / Custom)',
    about: 'Non-HAZOP risk assessment methodologies and custom worksheets.',
  },
];

const FIRST_METHODS: { id: FirstMethod; name: string }[] = [
  { id: 'tra', name: 'TRA / JSA' },
  { id: 'what-if', name: 'What-If' },
  { id: 'fmea', name: 'FMEA' },
  { id: 'swift', name: 'SWIFT' },
  { id: 'custom', name: 'My own columns' },
];

type Props = {
  onCreate: (from: NewStudyChoice) => void;
  onClose: () => void;
  /** Importing asks the same question, in its own words. */
  title?: string;
  action?: string;
  /** Hide the study mode selector when choosing a template for PHA import. */
  showModes?: boolean;
};

export function NewStudy({
  onCreate,
  onClose,
  title = 'New study',
  action = 'Create study',
  showModes = true,
}: Props) {
  const [studyMode, setStudyMode] = useState<StudyMode>('hazop-lopa');
  const [name, setName] = useState('');
  const [method, setMethod] = useState<FirstMethod>('tra');
  const [hazop, setHazop] = useState('equipment');
  const [lopa, setLopa] = useState('harm');
  const [own, setOwn] = useState('');
  const [setups] = useState(templates);
  const [numbers, setNumbers] = useState<Numbers | ''>('probability');
  /** How your own template writes numbers, which the dialog then starts on. */
  const [saved, setSaved] = useState<Numbers | ''>('');
  const [encrypt, setEncrypt] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [confirmPassphrase, setConfirmPassphrase] = useState('');
  const style = numbers || (own ? saved : '');

  const needsHazop = studyMode === 'hazop-lopa' || studyMode === 'hazop-only' || studyMode === 'pid-pha';
  const needsLopa = studyMode === 'hazop-lopa' || studyMode === 'lopa-only' || studyMode === 'pid-pha';
  // What-If / Checklist and Dust Hazard Analysis (DHA) are top-level study modes above, so don't duplicate them inside the HAZOP template list.
  const hazopOptions = showModes
    ? HAZOP_METHODS.filter((m) => m.id !== 'whatif-checklist' && m.id !== 'dha')
    : HAZOP_METHODS;

  const passphraseMismatch = encrypt && confirmPassphrase.length > 0 && passphrase !== confirmPassphrase;
  const passphraseValid = !encrypt || (passphrase.length > 0 && passphrase === confirmPassphrase);

  const baseFrom: NewStudyChoice | null = (() => {
    if (studyMode === 'hazop-lopa') {
      const base = startFrom(own, hazop, lopa, style);
      return base ? { ...base, studyMode } : null;
    }
    if (studyMode === 'hazop-only') {
      if (own) return { file: own, studyMode };
      return hazop ? { hazop, lopa: 'blank', numbers: 'probability', studyMode } : null;
    }
    if (studyMode === 'lopa-only') {
      if (!style) return null;
      if (own) return { file: own, numbers: style, studyMode };
      return lopa ? { hazop: 'blank', lopa, numbers: style, studyMode } : null;
    }
    if (studyMode === 'pid-pha') {
      if (own) return { file: own, numbers: style || undefined, studyMode };
      return hazop ? { hazop, lopa: lopa || 'blank', numbers: style || 'probability', studyMode } : null;
    }
    // checklists-only, bowtie-only, whatif-checklist, dha, risk-assessment: ready immediately
    if (own) return { file: own, studyMode };
    return { hazop: 'blank', lopa: 'blank', numbers: 'probability', studyMode };
  })();

  const from: NewStudyChoice | null =
    baseFrom && passphraseValid
      ? {
          ...baseFrom,
          ...(encrypt ? { passphrase } : {}),
          ...(name.trim() ? { name: name.trim() } : {}),
          ...(studyMode === 'risk-assessment' ? { method } : {}),
        }
      : null;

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

  const choice = (
    group: string,
    value: string,
    name: string,
    about: string,
    on: boolean,
    pick: () => void,
    autofocus = false,
  ) => (
    <label key={value} className="method">
      <input
        type="radio"
        name={group}
        value={value}
        checked={on}
        data-autofocus={autofocus ? '' : undefined}
        onChange={pick}
      />
      <span>
        <strong>{name}</strong>
        <small>{about}</small>
      </span>
    </label>
  );
  const methods = (
    title: string,
    group: string,
    list: Method[],
    picked: string,
    set: (id: string) => void,
    focusFirst = false,
  ) => (
    <fieldset>
      <legend>{title}</legend>
      {list.map((m, idx) =>
        // Picking a method sets your own template aside.
        choice(
          group,
          m.id,
          m.name,
          m.about,
          !own && picked === m.id,
          () => {
            set(m.id);
            setOwn('');
          },
          focusFirst && idx === 0,
        ),
      )}
    </fieldset>
  );

  const summaryParts = own
    ? [fileName(own).replace(/\.hazsetup$/i, '')]
    : [
        needsHazop ? (HAZOP_METHODS.find((m) => m.id === hazop)?.name ?? hazop) : '',
        needsLopa ? (LOPA_METHODS.find((m) => m.id === lopa)?.name ?? lopa) : '',
        needsLopa ? (NUMBER_STYLES.find((n) => n.id === style)?.name ?? style) : '',
      ].filter(Boolean);

  const templatePickers = (
    <div style={{ display: 'grid', gap: '16px', marginTop: showModes ? '12px' : 0 }}>
      {(needsHazop || needsLopa) && (
        <>
          <p>Choose what each method starts from. You can change all of it later in Study setup or Project.</p>
          <div className={needsHazop && needsLopa ? 'both' : 'single'}>
            {needsHazop && methods('HAZOP', 'hazop', hazopOptions, hazop, setHazop, !showModes)}
            {needsLopa && methods('LOPA', 'lopa', LOPA_METHODS, lopa, setLopa, !showModes && !needsHazop)}
          </div>
          {needsLopa && (
            <fieldset>
              <legend>LOPA numbers</legend>
              <div className="both">
                {NUMBER_STYLES.map((n) =>
                  choice('numbers', n.id, n.name, n.about, style === n.id, () => setNumbers(n.id)),
                )}
              </div>
            </fieldset>
          )}
        </>
      )}

      {setups.length > 0 && (
        <fieldset>
          <legend>Your own templates, to use instead of the standard ones above</legend>
          {setups.map(({ path }) =>
            choice('own', path, fileName(path).replace(/\.hazsetup$/i, ''), path, own === path, () => {
              setOwn(path);
              setNumbers('');
            }),
          )}
        </fieldset>
      )}
    </div>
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
        {showModes && (
          <label className="study-name">
            <span>Study name</span>
            <input
              type="text"
              className="field"
              data-autofocus
              value={name}
              placeholder="e.g. Unit 400 reactor"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing || !from) return;
                e.preventDefault();
                onCreate(from);
              }}
            />
          </label>
        )}

        {showModes && (
          <fieldset className="mode-fieldset">
            <legend>Study mode</legend>
            <div className="modes">
              {MODE_OPTIONS.map((m) => (
                <label key={m.id} className="mode-pill">
                  <input
                    type="radio"
                    name="studyMode"
                    value={m.id}
                    checked={studyMode === m.id}
                    onChange={() => setStudyMode(m.id)}
                  />
                  <span>
                    <strong>{m.name}</strong>
                    <small>{m.about}</small>
                  </span>
                </label>
              ))}
            </div>
            <p className="note">You can switch other parts on later in Project.</p>
          </fieldset>
        )}

        {studyMode === 'risk-assessment' && (
          <label className="study-name">
            <span>Method to start with</span>
            <select className="field" value={method} onChange={(e) => setMethod(e.target.value as FirstMethod)}>
              {FIRST_METHODS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}

        {(needsHazop || needsLopa || setups.length > 0) &&
          (showModes ? (
            <details className="template-fold">
              <summary style={{ cursor: 'pointer', fontWeight: 600, fontSize: 13, color: 'var(--hw-accent)' }}>
                Change starting templates
                {summaryParts.length > 0 && (
                  <span style={{ fontWeight: 400, color: 'var(--hw-ink-2)', marginLeft: 8 }}>
                    ({summaryParts.join(' · ')})
                  </span>
                )}
              </summary>
              {templatePickers}
            </details>
          ) : (
            templatePickers
          ))}

        {showModes && (
          <fieldset className="encrypt-section">
            <legend>Security</legend>
            <label className="encrypt-toggle">
              <input
                type="checkbox"
                checked={encrypt}
                onChange={(e) => {
                  setEncrypt(e.target.checked);
                  if (!e.target.checked) {
                    setPassphrase('');
                    setConfirmPassphrase('');
                  }
                }}
              />
              <span>Encrypt study at rest (SQLCipher — for sensitive / ITAR studies)</span>
            </label>
            {encrypt && (
              <div className="passphrase-fields">
                <label>
                  <span>Passphrase</span>
                  <input
                    type="password"
                    className="field"
                    value={passphrase}
                    autoComplete="new-password"
                    placeholder="Enter a strong passphrase"
                    onChange={(e) => setPassphrase(e.target.value)}
                  />
                </label>
                <label>
                  <span>Confirm passphrase</span>
                  <input
                    type="password"
                    className="field"
                    value={confirmPassphrase}
                    autoComplete="new-password"
                    placeholder="Re-enter passphrase"
                    onChange={(e) => setConfirmPassphrase(e.target.value)}
                  />
                </label>
                {passphraseMismatch && <p className="passphrase-error">Passphrases do not match.</p>}
                <p className="note">
                  Keep this passphrase safe. Encrypted studies cannot be recovered if the passphrase is lost.
                </p>
              </div>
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
