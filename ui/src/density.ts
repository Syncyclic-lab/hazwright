// How tightly the rows are packed: compact for the scribe's laptop, comfortable for
// reviewing together. It is this computer's choice, so it is not kept in the study.
import { useEffect, useState } from 'react';
import { fit } from './fit';

export type Density = 'compact' | 'comfortable';

const KEY = 'hazwright.density';

/** Anything but a stored "comfortable" means compact, including nothing at all. */
export const readDensity = (stored: string | null): Density => (stored === 'comfortable' ? stored : 'compact');

export const otherDensity = (density: Density): Density => (density === 'compact' ? 'comfortable' : 'compact');

/** The current choice, and a function that switches it. */
export function useDensity(): [Density, () => void] {
  const [density, setDensity] = useState<Density>(() => readDensity(localStorage.getItem(KEY)));

  useEffect(() => {
    document.documentElement.dataset.density = density; // theme.scss reads this
    localStorage.setItem(KEY, density);
    // New sizes change how words wrap, where a box cannot work out its own height.
    document.querySelectorAll<HTMLElement>('.cell textarea').forEach(fit);
  }, [density]);

  return [density, () => setDensity(otherDensity)];
}
