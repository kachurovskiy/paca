import type { ChartConfig, Drawing } from './workspace';

type Chart = Pick<ChartConfig, 'id' | 'symbol' | 'drawings'>;
type Entry = { drawing: Drawing; index: number };
type Edit = { removed: Entry[]; added: Entry[] };
type Stack = { undo: Edit[]; redo: Edit[] };

function changed(before: Drawing[], after: Drawing[]): Entry[] {
  const retained = new Set(after);
  return before.flatMap((drawing, index) => retained.has(drawing) ? [] : [{ drawing, index }]);
}

/** Keep only changed objects. Other symbols can have independent edits in the same pane. */
export class DrawingHistory {
  private stacks = new Map<string, Stack>();
  private stack(chart: Chart): Stack {
    const key = chart.id + ':' + chart.symbol;
    let stack = this.stacks.get(key);
    if (!stack) {
      stack = { undo: [], redo: [] };
      this.stacks.set(key, stack);
    }
    return stack;
  }

  clear() { this.stacks.clear(); }

  can(chart: Chart, direction: keyof Stack) { return this.stack(chart)[direction].length > 0; }

  record(chart: Chart, drawings: Drawing[]) {
    const before = chart.drawings.filter(d => d.symbol === chart.symbol);
    const after = drawings.filter(d => d.symbol === chart.symbol);
    const removed = changed(before, after), added = changed(after, before);
    if (!removed.length && !added.length) return;
    const stack = this.stack(chart);
    stack.undo.push({ removed, added });
    stack.redo = [];
  }

  step(chart: Chart, direction: keyof Stack): Drawing[] | undefined {
    const stack = this.stack(chart), edit = stack[direction].pop();
    if (!edit) return;
    stack[direction === 'undo' ? 'redo' : 'undo'].push(edit);
    const remove = new Set((direction === 'undo' ? edit.added : edit.removed).map(e => e.drawing));
    const insert = direction === 'undo' ? edit.removed : edit.added;
    const drawings = chart.drawings.filter(d => d.symbol === chart.symbol && !remove.has(d));
    for (const { index, drawing } of insert) drawings.splice(index, 0, drawing);
    return chart.drawings.filter(d => d.symbol !== chart.symbol).concat(drawings);
  }
}
