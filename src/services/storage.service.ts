/**
 * @deprecated Legacy storage shim (had path-traversal risk via caller filename).
 * New code uses src/infrastructure/media-store.ts (safe internal keys).
 */
import { storeBuffer } from '../infrastructure/media-store';
import { sanitizeFilename } from '../domain/identifiers';

export class StorageService {
  static async saveFile(buffer: Buffer, filename: string): Promise<string> {
    void sanitizeFilename(filename);
    const stored = await storeBuffer(buffer);
    return stored.absolutePath;
  }

  static getFilePath(storagePath: string): string {
    return storagePath;
  }
}
