/** Keep the same vertical separation when moving prices between two anchors. */
export function translatePrice(price: number, from: number, to: number, logarithmic: boolean) {
  return logarithmic && from > 0 && to > 0 ? price * (to / from) : price + (to - from);
}
