// The header pinned above the HAZOP sheet: which node and deviation the rows belong
// to. It stays put while the rows scroll, and can be folded down to save height.
import { useState, type ReactNode } from 'react';
import './hazop-nav.scss';

type Props = {
  number: number;
  count: number;
  /** The boxes to type in. They are made by the sheet, like every other cell. */
  name: ReactNode;
  intent: ReactNode;
  fields: { id: string; name: string; box: ReactNode }[];
  deviation: ReactNode;
  /** Causes, safeguards and recommendations under this deviation, in words. */
  tally: string;
  nodeMenu: ReactNode;
  deviationMenu: ReactNode;
  /** One line that stands in for the folded details. */
  preview: string;
  /** Words recovered after a crash are in a folded box, so it must be shown. */
  mustOpen: boolean;
};

/** Folded or not is this computer's choice, like the row spacing. */
const KEY = 'hazwright.nodeHeader';

export function NodeBanner(props: Props) {
  const [chosen, setFolded] = useState(() => {
    const saved = localStorage.getItem(KEY);
    if (saved === 'folded') return true;
    if (saved === 'open') return false;
    return typeof window !== 'undefined' && window.innerHeight < 820;
  });
  const folded = chosen && !props.mustOpen;

  const fold = (next: boolean) => {
    setFolded(next);
    localStorage.setItem(KEY, next ? 'folded' : 'open');
  };

  return (
    <header className={folded ? 'node-banner folded' : 'node-banner'}>
      <div className="banner-node">
        <button
          type="button"
          className="banner-toggle"
          aria-expanded={!folded}
          aria-label="Node details"
          title={folded ? 'Show node details' : 'Hide node details'}
          onClick={() => fold(!folded)}
        />
        <label>
          <span>
            Node {props.number} of {props.count}
          </span>
          {props.name}
        </label>
      </div>
      {/* Folded boxes are not drawn at all, so that Enter never moves to a box nobody can see. */}
      {!folded && (
        <div className="banner-details">
          <label className="intent">
            <span>Design intent</span>
            {props.intent}
          </label>
          {props.fields.map((field) => (
            <label key={field.id}>
              <span>{field.name}</span>
              {field.box}
            </label>
          ))}
        </div>
      )}
      {/* Placed after node fields in DOM order so Tab moves from Node name directly to Design intent. */}
      <div className="banner-node-menu">{props.nodeMenu}</div>
      <div className="banner-deviation">
        <label>
          <span>Deviation</span>
          {props.deviation}
        </label>
        <span className="banner-tally">{props.tally}</span>
        {props.deviationMenu}
      </div>
      {folded && props.preview && (
        <button type="button" className="banner-preview" title="Show node details" onClick={() => fold(false)}>
          {props.preview}
        </button>
      )}
    </header>
  );
}
