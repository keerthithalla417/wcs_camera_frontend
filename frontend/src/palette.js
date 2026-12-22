let colors;

export function canvasColors() {
  if (!colors) {
    const styles = getComputedStyle(document.documentElement);
    colors = Object.fromEntries(['navy', 'cyan', 'active', 'white', 'muted', 'success', 'error']
      .map(name => [name, styles.getPropertyValue(`--sais-${name}`).trim()]));
  }
  return colors;
}
