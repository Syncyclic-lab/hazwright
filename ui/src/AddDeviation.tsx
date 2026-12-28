// Making a new deviation from the team's own guidewords and parameters,
// or from the list of one of its node types.
import { Modal } from '@carbon/react';
import { useState } from 'react';
import { deviationName, type HazopSetup } from './hazop';

type Props = {
  setup: HazopSetup;
  /** Deviations the node already has, which are not offered again. */
  taken: string[];
  onAdd: (name: string) => void;
  onClose: () => void;
};

export function AddDeviation({ setup, taken, onAdd, onClose }: Props) {
  const [guideword, setGuideword] = useState('');
  const [parameter, setParameter] = useState('');
  const [name, setName] = useState('');

  const have = new Set(taken.map((t) => t.toLowerCase()));
  const listed = [...new Set(setup.nodeTypes.flatMap((t) => t.deviations))].filter((d) => !have.has(d.toLowerCase()));
  const add = () => {
    if (!name.trim()) return;
    onAdd(name);
    onClose();
  };
  const pick = (label: string, value: string, options: string[], set: (v: string) => void) => (
    <label>
      {label}
      <select value={value} onChange={(e) => set(e.target.value)}>
        <option value="">Choose…</option>
        {options.map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
    </label>
  );

  return (
    <Modal
      open
      modalHeading="Add a deviation"
      primaryButtonText="Add deviation"
      secondaryButtonText="Cancel"
      primaryButtonDisabled={!name.trim()}
      onRequestSubmit={add}
      onRequestClose={onClose}
    >
      <div className="add-deviation">
        {pick('Guideword', guideword, setup.guidewords, (value) => {
          setGuideword(value);
          setName(deviationName(value, parameter));
        })}
        {pick('Parameter', parameter, setup.parameters, (value) => {
          setParameter(value);
          setName(deviationName(guideword, value));
        })}
        {pick('Or one from your node types', listed.includes(name) ? name : '', listed, setName)}
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} />
        </label>
      </div>
    </Modal>
  );
}
