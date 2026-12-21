/**
 * In-memory stand-in for the FileSystemDirectoryHandle that `showDirectoryPicker` returns.
 * Implements only the calls the local folder loaders make, so tests can run the real loaders in Node.
 */
export function createDirectoryHandle(
  files: Map<string, Uint8Array>,
  name = 'sample.zarr',
  prefix = ''
): FileSystemDirectoryHandle {
  const notFound = (path: string) => new DOMException(`${path} not found`, 'NotFoundError');
  const handle = {
    kind: 'directory',
    name,
    async getDirectoryHandle(child: string) {
      const path = `${prefix}${child}/`;
      if (![...files.keys()].some((key) => key.startsWith(path))) throw notFound(path);
      return createDirectoryHandle(files, child, path);
    },
    async getFileHandle(child: string) {
      const data = files.get(prefix + child);
      if (!data) throw notFound(prefix + child);
      return { kind: 'file', name: child, getFile: async () => new File([data as BlobPart], child) };
    }
  };
  return handle as unknown as FileSystemDirectoryHandle;
}
