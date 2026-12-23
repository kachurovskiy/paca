import type { Drawing, DrawingScale as Scale } from '../charting/workspace';

export function DrawingScale({drawing, change}: {drawing: Drawing; change: (scale: Scale) => void}) {
  return <label class="drawing-visibility" title="Linear includes percent and indexed charts. Both shows the drawing on either scale.">
    Scale
    <select aria-label={drawing.tool+' scale visibility'} value={drawing.scale ?? 'both'}
      onChange={e => change(e.currentTarget.value as Scale)}>
      <option value="both">Both</option>
      <option value="linear">Linear</option>
      <option value="log">Log</option>
    </select>
  </label>;
}
