// Reka dispatches close-auto-focus on the exiting content at removal. Run before forwarding
// so the caller still hears about the close but leaves focus where the player moved it.
export function keepNewFocus(event: Event) {
  const active = document.activeElement;
  if (
    active &&
    active !== document.body &&
    event.target instanceof Node &&
    !event.target.contains(active)
  )
    event.preventDefault();
}
