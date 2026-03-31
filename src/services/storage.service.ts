import fs from 'fs';
import path from 'path';
import { config } from '../config';

export class StorageService {
    static async saveFile(buffer: Buffer, filename: string): Promise<string> {
        const driver = config.mediaStorageDriver;

        if (driver === 'filesystem') {
            const dir = config.mediaStoragePath;
            if (!fs.existsSync(dir)) {
                fs.mkdirSync(dir, { recursive: true });
            }
            const filePath = path.join(dir, filename);
            await fs.promises.writeFile(filePath, buffer);
            return filePath;
        }

        // Future: S3 implementation
        throw new Error('Unsupported storage driver');
    }

    static getFilePath(storagePath: string): string {
        return storagePath;
    }
}
