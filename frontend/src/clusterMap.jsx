const DEFAULT_SLOTS = Array.from({ length: 10 }, (_, index) => index + 1);
const clusterName = cluster => cluster.name ?? `Cluster ${cluster.id.split('-').at(-1)}`;

export function ClusterViewNav({ title, onBack }) {
  return <nav className="cluster-view-nav" aria-label="Cluster navigation">
    <button type="button" className="cluster-nav-button" onClick={onBack}>
      <span aria-hidden="true">←</span> Back to all clusters
    </button>
    {title && <strong>{title}</strong>}
  </nav>;
}

export function ClusterMap({ clusters, cameras, currentId, destinationId, onSelect, onAllCameras, workerCounts }) {
  const byId = new Map(clusters.map(cluster => [cluster.id, cluster]));
  const cameraNames = new Map(cameras.map(camera => [camera.id, camera.name]));
  const source = byId.get(currentId);
  const destination = byId.get(destinationId);
  const crossCluster = source && destination && source !== destination;

  return <section className="panel cluster-overview" aria-labelledby="cluster-map-title">
    <div className="panel-title">
      <h2 id="cluster-map-title">Warehouse floor</h2>
      {onAllCameras && cameras.length > 0 && <button type="button" className="cluster-nav-button"
        onClick={onAllCameras}>All cameras</button>}
    </div>
    {crossCluster && <div className="cluster-transfer" aria-label="Cluster route">
      <strong>{clusterName(source)}</strong>
      <span aria-hidden="true">&#8594;</span>
      <span>Common pathway</span>
      <span aria-hidden="true">&#8594;</span>
      <strong>{clusterName(destination)}</strong>
    </div>}
    <div className="cluster-map" aria-label="Warehouse clusters">
      {DEFAULT_SLOTS.map(number => {
        const id = `cluster-${number}`;
        const cluster = byId.get(id);
        const ready = Boolean(cluster?.cameraIds.length);
        const origin = crossCluster && source.id === id;
        const target = crossCluster && destination.id === id;
        const current = ready && id === currentId;
        const className = [
          'cluster-slot', ready && 'configured', ready && 'cluster-ready', current && 'cluster-current', target && 'cluster-destination',
        ].filter(Boolean).join(' ');
        const count = workerCounts ? workerCounts.get(id) ?? { checkedIn: 0, onTask: 0 } : null;
        const title = `Cluster ${String(number).padStart(2, '0')}`;
        return <div className={className} key={id}>
          {ready ? <button type="button" className="cluster-card" aria-label={`View Cluster ${number} grid${count ? `, ${count.checkedIn} checked in, ${count.onTask} on task` : ''}`}
            onClick={() => onSelect(id)}>
            <span>{title}</span>

            <span className="cluster-open-icon" aria-hidden="true">&#8599;</span>
          </button> : <span className="cluster-card">{title}</span>}
          {ready && count && <div className="cluster-worker-count">
            <span aria-hidden="true">&#128119;</span>
            <span><strong>{count.checkedIn}</strong> checked in</span>
            {count.onTask > 0 && <span><strong>{count.onTask}</strong> on task</span>}
          </div>}
          <div className="cluster-card-details">
            {cluster?.name && <strong>{cluster.name}</strong>}
            {ready && <span>{cluster.cameraIds.map(cameraId => cameraNames.get(cameraId) ?? cameraId).join(' / ')}</span>}
            {(!ready || !cluster.anchor) && <span className="cluster-status">
              {ready ? 'Check-in tile pending' : cluster ? 'Camera pending' : 'Unconfigured'}
            </span>}
            {(origin || target) && <span className="cluster-route-end">{origin ? 'Start' : 'Destination'}</span>}
          </div>
        </div>;
      })}
    </div>
  </section>;
}
