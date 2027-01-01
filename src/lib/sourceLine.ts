// The second line of "Sources and settings": where the music comes from, and any problem in words.
import type { AppleStatusState } from "./apple";
import { folderName } from "./folders";

export function sourceLine(
  apple: { enabled: boolean; loading: boolean; error: string | null; state: AppleStatusState },
  folders: string[],
) {
  const count = folders.length === 1 ? "1 folder" : `${folders.length} folders`;
  // off, or a system without Apple Music: the folder alone
  if (!apple.enabled || apple.state === "unsupported") {
    if (folders.length === 1) return folderName(folders[0]);
    return folders.length ? count : "No music folder yet";
  }
  if (apple.state === "not_installed") return "Apple Music is not installed";
  if (apple.state === "denied") return "Apple Music: no permission";
  if (apple.loading) return "Loading Apple Music…";
  if (apple.error) return "Apple Music: could not load";
  return folders.length ? `Apple Music, ${count}` : "Apple Music";
}
