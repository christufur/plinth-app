// The Now Playing switch, shared by Settings and the button on the page, so the two always agree.
import { VISUALIZER_KEY, setVisualizerEnabled, visualizerEnabled } from "$lib/visualizer";

export const nowVisualizer = $state({ on: visualizerEnabled(VISUALIZER_KEY) });

export function toggleNowVisualizer() {
  nowVisualizer.on = !nowVisualizer.on;
  setVisualizerEnabled(VISUALIZER_KEY, nowVisualizer.on);
}
