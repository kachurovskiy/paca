import { isCryptoPair } from '../core/chart-symbol';
import { reference } from '../core/reference';
import type { Drawing, DrawingSession as Session } from '../charting/workspace';

export function DrawingSession({drawing, change, compact=false}: {drawing: Drawing; change: (session: Session) => void; compact?:boolean}) {
  if (isCryptoPair(drawing.symbol) || reference(drawing.symbol)) return null;
  return <label class="drawing-visibility" title="Applies below 1D. Drawings with hidden-session anchors return when Ext is on.">
    <span class={compact?'sr-only':undefined}>Session</span>
    <select aria-label={drawing.tool+' session visibility'} value={drawing.session ?? 'both'}
      onChange={e => change(e.currentTarget.value as Session)}>
      <option value="both">{compact?'Both sessions':'Both'}</option>
      <option value="extended">Ext only</option>
      <option value="regular">Regular only</option>
    </select>
  </label>;
}
