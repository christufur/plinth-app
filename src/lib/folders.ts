// The chosen music folders, stored as a list. Before that, one folder was stored under "folder".
export function readFolders(store: Pick<Storage, "getItem">): string[] {
  try {
    const list = JSON.parse(store.getItem("folders") ?? "null");
    if (Array.isArray(list)) return list.filter((f) => typeof f === "string" && f);
  } catch {
    // unreadable list: fall back to the old single folder
  }
  const old = store.getItem("folder");
  return old ? [old] : [];
}

export const folderName = (folder: string) => folder.split(/[\\/]/).filter(Boolean).pop() ?? folder;

// a drive root ("/", "C:\\") already ends with its separator
export const inFolder = (path: string, folder: string) =>
  path.startsWith(folder) && (/[\\/]$/.test(folder) || /^[\\/]/.test(path.slice(folder.length)));
