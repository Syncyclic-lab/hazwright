// Whether a deviation with no causes has been dealt with, as the team marked it.
import type { Entry } from './model';

export const DEVIATION_STATUS_KEY='dev.status';
export type DeviationStatus=''|'reviewed-none'|'not-applicable';
export const DEVIATION_STATUS_OPTIONS:DeviationStatus[]=['','reviewed-none','not-applicable'];
export const DEVIATION_STATUS_LABELS:Record<DeviationStatus,string>={'':'Open','reviewed-none':'Reviewed — no causes','not-applicable':'Not applicable'};
export const deviationStatusOf=(e:Pick<Entry,'values'>):DeviationStatus=>{const v=e.values[DEVIATION_STATUS_KEY];return v==='reviewed-none'||v==='not-applicable'?v:'';};
export const isDeviationResolved=(e:Pick<Entry,'values'>):boolean=>deviationStatusOf(e)!=='';
