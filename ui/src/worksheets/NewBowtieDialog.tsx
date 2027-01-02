// Asks for the two things a HAZOP row or LOPA sheet does not say about a bowtie: its top event
// and its hazard. Both may be left blank and filled in later on the diagram.
import { useMemo, useState, type KeyboardEvent } from 'react';
import { buildIndex, type Entries } from '../study/model';
import { Dialog } from '../shared/ui';
import type { BowtieDiagram } from './bowtie';
import { bowtieFromRow, bowtieStart, type BowtieFrom } from './bowtie-row';
import './bowtie.scss';

type Props = { entries: Entries; from: BowtieFrom; onCreate: (diagram: BowtieDiagram) => void; onClose: () => void };

export function NewBowtieDialog({ entries, from, onCreate, onClose }: Props) {
  const index = useMemo(() => buildIndex(entries), [entries]);
  const [start] = useState(() => bowtieStart(entries, index, from));
  const [topEvent, setTopEvent] = useState(start?.topEvent ?? '');
  const [hazard, setHazard] = useState(start?.hazard ?? '');
  const create = () => {
    const diagram = bowtieFromRow(entries, index, from, { topEvent, hazard });
    if (diagram) onCreate(diagram);
    else onClose();
  };
  const onEnter = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    e.preventDefault();
    create();
  };
  return (
    <Dialog title="New bowtie diagram" primaryText="Create diagram" secondaryText="Cancel" onPrimary={create} onSecondary={onClose} onClose={onClose}>
      <div className="bowtie-new">
        <div className="bowtie-field">
          <label htmlFor="bw-new-top">Top event</label>
          <input id="bw-new-top" type="text" data-autofocus placeholder="e.g. Loss of containment" aria-describedby="bw-new-help" value={topEvent} onChange={(e) => setTopEvent(e.target.value)} onKeyDown={onEnter} />
          <small>The moment control is lost, between the cause and the consequence.</small>
        </div>
        <div className="bowtie-field">
          <label htmlFor="bw-new-hazard">Hazard</label>
          <input id="bw-new-hazard" type="text" placeholder="e.g. Flammable liquid under pressure" value={hazard} onChange={(e) => setHazard(e.target.value)} onKeyDown={onEnter} />
          <small>The material or energy that can do harm.</small>
        </div>
        <dl id="bw-new-help">
          <dt>Cause</dt><dd>{start?.cause}</dd>
          <dt>Consequence</dt><dd>{start?.consequence}</dd>
        </dl>
        <p className="hint">You can leave either blank and fill it in later on the diagram.</p>
      </div>
    </Dialog>
  );
}
