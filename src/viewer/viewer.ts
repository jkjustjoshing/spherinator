/**
 * Photo Sphere Viewer wrapper. Lazy-loaded: PSV + three.js only download
 * when the viewer is first opened (then cached by the service worker).
 */
export interface ViewerMarker {
  id: string;
  yaw: number; // degrees, our convention (matches PSV: + to the right)
  pitch: number;
  tooltip: string;
}

export interface SphereViewer {
  destroy(): void;
}

export async function openSphereViewer(
  container: HTMLElement,
  panoramaUrl: string,
  markers: ViewerMarker[],
  onSelectMarker: (id: string) => void,
): Promise<SphereViewer> {
  const [{ Viewer }, { GyroscopePlugin }, { MarkersPlugin }] = await Promise.all([
    import('@photo-sphere-viewer/core'),
    import('@photo-sphere-viewer/gyroscope-plugin'),
    import('@photo-sphere-viewer/markers-plugin'),
    import('@photo-sphere-viewer/core/index.css'),
    import('@photo-sphere-viewer/markers-plugin/index.css'),
  ]);

  const viewer = new Viewer({
    container,
    panorama: panoramaUrl,
    defaultYaw: 0,
    defaultPitch: 0,
    navbar: ['zoom', 'move', 'gyroscope', 'fullscreen'],
    plugins: [
      [GyroscopePlugin, { touchmove: true }],
      [
        MarkersPlugin,
        {
          markers: markers.map((m) => ({
            id: m.id,
            position: { yaw: `${m.yaw}deg`, pitch: `${m.pitch}deg` },
            html: '<div class="gap-marker">!</div>',
            size: { width: 44, height: 44 },
            anchor: 'center center',
            tooltip: { content: m.tooltip, position: 'top center' },
          })),
        },
      ],
    ],
  });

  const markersPlugin = viewer.getPlugin(MarkersPlugin) as InstanceType<typeof MarkersPlugin>;
  markersPlugin.addEventListener('select-marker', (e) => onSelectMarker(e.marker.id));

  // On a phone, start looking around with the device right away.
  viewer.addEventListener(
    'ready',
    () => {
      const gyro = viewer.getPlugin(GyroscopePlugin) as InstanceType<typeof GyroscopePlugin>;
      void gyro.isSupported().then((ok) => {
        if (ok) gyro.start().catch(() => undefined);
      });
    },
    { once: true },
  );

  return { destroy: () => viewer.destroy() };
}
