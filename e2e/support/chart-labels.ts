import type { Page } from '@playwright/test';

// Observe text painted by the real chart, including the crosshair on its separate canvas.
export function chartLabels(page: Page, selector='.chart-canvas') {
  return page.evaluateHandle(selector => {
    const painted = new Set<string>();
    const fillText = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function(text, ...args) {
      if (this.canvas.closest(selector)) painted.add(text);
      fillText.call(this, text, ...args);
    };
    return painted;
  },selector);
}
