import { useLayoutEffect, useState } from 'preact/hooks';
import { positionLevels, positionPoints, positionPrice, ratioLabel, validPosition, type PositionLevels } from '../charting/position-drawing';
import type { Drawing } from '../charting/workspace';
import { Icon } from './icons';
import { DrawingSession } from './drawing-session';
import { DrawingScale } from './drawing-scale';

interface Props {
  drawing: Drawing;
  above: boolean;
  save: (next: Drawing) => void;
  remove: () => void;
  close: () => void;
}

type Fields = Partial<Record<keyof PositionLevels | 'ratio' | 'color', string>> & Pick<Drawing, 'session' | 'scale'>;

export function PositionEditor({drawing, above, save, remove, close}: Props) {
  const [draft, setDraft] = useState<Fields>({});
  // A chart drag or an undo replaces the drawing. Live price ticks leave the draft alone.
  useLayoutEffect(() => setDraft({}), [drawing]);
  const levels = positionLevels(drawing.tool, drawing.points);
  for (const key of ['entry', 'stop', 'target'] as const) {
    if (draft[key] !== undefined) levels[key] = Number(draft[key]);
  }
  const {entry, stop} = levels, long = drawing.tool === 'Long position';
  const color = draft.color ?? drawing.color;
  const invalidRatio = draft.ratio !== undefined && !(Number(draft.ratio) > 0);
  const valid = !invalidRatio && validPosition(drawing.tool, levels);
  const canApply = valid && Object.keys(draft).length > 0;
  const price = (key: keyof PositionLevels, label: string) => {
    const computed = key === 'target' && draft.ratio !== undefined && draft.target;
    return <label class={key}>{label}
      <input type="number" step="any" inputMode="decimal" aria-label={label + ' price'}
        value={computed || draft[key] === undefined ? positionPrice(levels[key]) : draft[key]}
        onInput={e => setDraft({...draft, [key]: e.currentTarget.value, ratio: undefined})}/>
    </label>;
  };
  return <form class={above ? 'drawing-edit position-editor above' : 'drawing-edit position-editor'} aria-label={'Edit ' + drawing.tool} noValidate
    onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); close(); } }}
    onSubmit={e => {
      e.preventDefault();
      if (!canApply) return;
      const [start, end] = drawing.points;
      const pricesChanged = ['entry','stop','target','ratio'].some(key=>Object.hasOwn(draft,key));
      save({...drawing, color, session:draft.session ?? drawing.session, scale:draft.scale ?? drawing.scale, points:pricesChanged ? positionPoints(start, end, levels) : drawing.points});
      e.currentTarget.querySelector<HTMLButtonElement>('button[type="submit"]')?.focus();
    }}>
    <div class="position-heading">
      <strong>{drawing.tool}</strong>
      <span>Drag price tags to edit · squares to resize · fill to move</span>
      <input type="color" aria-label="Drawing color" value={color} onInput={e => setDraft({...draft, color: e.currentTarget.value})}/>
      <button type="button" class="icon-button" aria-label="Delete" title="Delete drawing" onClick={remove}><Icon name="trash" size={16}/></button>
      <button type="button" class="icon-button" aria-label="Close position editor" title="Close (Esc)" onClick={close}><Icon name="close" size={17}/></button>
    </div>
    <div class="drawing-visibility-options">
      <DrawingSession drawing={{...drawing,session:draft.session ?? drawing.session}} change={session=>setDraft({...draft,session})}/>
      <DrawingScale drawing={{...drawing,scale:draft.scale ?? drawing.scale}} change={scale=>setDraft({...draft,scale})}/>
    </div>
    <div class="position-fields">
      {price('entry', 'Entry')}
      {price('stop', 'Stop')}
      {price('target', 'Target')}
      <label title="Change the reward multiple to set the target">Risk / reward
        <span>1 : <input type="number" step="any" inputMode="decimal" aria-label="Reward per unit of risk"
          value={draft.ratio ?? (valid ? ratioLabel(levels) : '')}
          onInput={e => {
            const ratio = e.currentTarget.value;
            const target = entry + (entry - stop) * Number(ratio);
            setDraft({...draft, ratio, target: Number(ratio) > 0 && Number.isFinite(target) ? String(Number(target.toPrecision(12))) : ''});
          }}/></span>
      </label>
      <button type="submit" class="primary" disabled={!canApply}>Apply</button>
    </div>
    {!valid && <div role="alert">{invalidRatio ? 'Enter a reward greater than zero.' :
      long ? 'Use positive prices with stop below entry and target above.' : 'Use positive prices with stop above entry and target below.'}</div>}
  </form>;
}
