// The visualizer switch in Settings, read by Now Playing and synced to the mini player via popout_state.
import { VISUALIZER_KEY, setVisualizerEnabled, visualizerEnabled } from "$lib/visualizer";

export const nowVisualizer = $state({ on: visualizerEnabled(VISUALIZER_KEY) });

export function toggleNowVisualizer() {
  nowVisualizer.on = !nowVisualizer.on;
  setVisualizerEnabled(VISUALIZER_KEY, nowVisualizer.on);
}
