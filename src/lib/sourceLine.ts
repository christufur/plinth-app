// The second line of "Sources and settings": where the music comes from, and any problem in words.
import type { AppleStatusState } from "./apple";

export function sourceLine(
  apple: { enabled: boolean; loading: boolean; error: string | null; state: AppleStatusState },
  folderName: string | undefined,
) {
  // off, or a system without Apple Music: the folder alone
  if (!apple.enabled || apple.state === "unsupported") return folderName ?? "No music folder yet";
  if (apple.state === "not_installed") return "Apple Music is not installed";
  if (apple.state === "denied") return "Apple Music: no permission";
  if (apple.loading) return "Loading Apple Music…";
  if (apple.error) return "Apple Music: could not load";
  return folderName ? "Apple Music, 1 folder" : "Apple Music";
}
