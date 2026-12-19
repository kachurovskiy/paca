import type { Page } from '@playwright/test';

// Observe text painted by the real chart, including the crosshair on its separate canvas.
export function chartLabels(page: Page) {
  return page.evaluateHandle(() => {
    const painted = new Set<string>();
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(text, ...args) {
      if (this.canvas.closest('.chart-canvas')) painted.add(text);
      fillText.call(this, text, ...args);
    };
    return painted;
  });
}
