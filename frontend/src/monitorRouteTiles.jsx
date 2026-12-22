export function monitorRouteTiles(routes) {
  const tiles = new Map();
  for (const route of routes ?? []) {
    const steps = new Map(route.path.map((tile, index) => [tile, index + 1]));
    if (route.destination && !steps.has(route.destination)) steps.set(route.destination, null);
    for (const [tile, step] of steps) {
      if (!tiles.has(tile)) tiles.set(tile, []);
      tiles.get(tile).push({
        id: route.id, name: route.name, color: route.color, lastSeen: route.lastSeen, step,
        isDestination: tile === route.destination, isBlocked: tile === route.destination && route.blocked,
      });
    }
  }
  return tiles;
}

export function MonitorRouteBadges({ routes }) {
  if (!routes?.length) return null;
  return <ul className="monitor-route-badges" aria-label="Worker routes through this tile">
    {routes.map(({ id, name, color, step, isDestination, isBlocked, lastSeen }) => {
      const label = isBlocked ? 'Destination · route blocked' : isDestination ? 'Destination' : `Step ${step}`;
      return <li key={id} style={{ '--route-badge-color': color }}>
        <span>{name}</span> <strong>{label}</strong>{lastSeen && <small>Last seen</small>}
      </li>;
    })}
  </ul>;
}
