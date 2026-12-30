// The header pinned above the HAZOP sheet: which node and deviation the rows belong
// to. It stays put while the rows scroll, and can be folded down to save height.
import { isValidElement, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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
  deviationExtra?: ReactNode;
  /** One line that stands in for the folded details. */
  preview: string;
  /** Words recovered after a crash are in a folded box, so it must be shown. */
  mustOpen: boolean;
};

/** Folded or not is this computer's choice, like the row spacing. */
const KEY = 'hazwright.nodeHeader';

/** Whether the user's or viewport's default state is folded. */
export function defaultBannerFolded(saved: string | null, viewportHeight: number): boolean {
  if (saved === 'folded') return true;
  if (saved === 'open') return false;
  return viewportHeight < 820;
}

/**
 * Pure decision for whether a node should stay unfolded because it is new/blank.
 * Item 10: when a node is new, unfold the node fields even under 820 px tall so Tab
 * from Node name goes straight to Design intent instead of skipping past folded fields.
 */
export function nextUnfoldForNew(
  prev: { count: number; nodeKey: string; unfoldNew: boolean },
  next: { count: number; nodeKey: string; preview: string },
): boolean {
  if (next.count > prev.count && !next.preview) return true;
  if (next.nodeKey !== prev.nodeKey) return !next.preview;
  return prev.unfoldNew;
}

export function NodeBanner(props: Props) {
  const [chosen, setFolded] = useState(() =>
    defaultBannerFolded(
      typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : null,
      typeof window !== 'undefined' ? window.innerHeight : 900,
    ),
  );
  const nodeKey = isValidElement(props.name) && props.name.key !== null ? String(props.name.key) : '';
  const propNameText =
    isValidElement<{ value?: string }>(props.name) && typeof props.name.props.value === 'string'
      ? props.name.props.value
      : null;
  const [domNameText, setDomNameText] = useState('');
  const nameText = propNameText ?? domNameText;

  // Item 10: new/blank nodes start unfolded even on windows under 820 px tall.
  const [unfoldNew, setUnfoldNew] = useState(() => !props.preview);
  const prevRef = useRef({ count: props.count, nodeKey, unfoldNew: !props.preview });
  const nodeMenuRef = useRef<HTMLDivElement>(null);
  const nodeNameRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const nextUnfold = nextUnfoldForNew(prevRef.current, {
      count: props.count,
      nodeKey,
      preview: props.preview,
    });
    prevRef.current = { count: props.count, nodeKey, unfoldNew: nextUnfold };
    setUnfoldNew(nextUnfold);
  }, [props.count, nodeKey, props.preview]);

  // Item 10: take the 'Node ▾' menu button out of the Tab order so typing after Tab never opens it.
  useLayoutEffect(() => {
    const button = nodeMenuRef.current?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
    if (button) button.tabIndex = -1;
  });

  // Item 14: keep a full-text title tooltip on the node name textarea.
  useLayoutEffect(() => {
    const ta = nodeNameRef.current?.querySelector<HTMLTextAreaElement>('textarea');
    if (!ta) return;
    const text = propNameText ?? ta.value;
    if (ta.title !== text) ta.title = text;
    if (propNameText === null && domNameText !== text) setDomNameText(text);
  }, [propNameText, domNameText, props.name]);

  const folded = chosen && !unfoldNew && !props.mustOpen;

  const fold = (next: boolean) => {
    setUnfoldNew(false);
    prevRef.current.unfoldNew = false;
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
          <div className="banner-node-name" ref={nodeNameRef} title={nameText || undefined}>
            {props.name}
            {nameText && (
              <span className="banner-node-clamped" aria-hidden="true">
                {nameText}
              </span>
            )}
          </div>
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
      {/* Placed after node fields in DOM order and out of Tab order so Tab moves directly to Design intent or Deviation. */}
      <div className="banner-node-menu" ref={nodeMenuRef}>
        {props.nodeMenu}
      </div>
      <div className="banner-deviation">
        <label>
          <span>Deviation</span>
          {props.deviation}
        </label>
        <span className="banner-tally">{props.tally}</span>
        {props.deviationExtra}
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
