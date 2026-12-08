import * as zlib from 'zlib';
import { Disk } from './index';

// Result type for file system operations
interface FileSystemResult<T> {
  success: boolean;
  data?: T;
  error?: string;
}

// File table: filename -> where its bytes live on disk, plus a CRC32 of the contents
type Table = Record<string, { offset: number; length: number; checksum: string; }>;

// Disk layout: [u32 table length][table JSON] in the first META_SIZE bytes,
// file contents appended after that.
const META_SIZE = 64 * 1024;

/**
 * Fault-Tolerant File System Implementation
 *
 * LEVELS TO IMPLEMENT:
 * 1. Basic file system operations (write, read, list) without fault tolerance
 * 2. Add corruption detection during file reads using checksums
 * 3. Optimize for fault tolerance - your solution will be tested against
 *    increasing corruption rates to find the breaking point.
 */

export class FileSystem {
  private disk: Disk;

  constructor(disk: Disk) {
    this.disk = disk;
  }

  async writeFile(filename: string, content: Buffer): Promise<FileSystemResult<void>> {
    try {
      const table = await this.loadTable();
      const offset = Math.max(META_SIZE, ...Object.values(table).map(e => e.offset + e.length));
      await this.disk.write(offset, content);
      table[filename] = { offset, length: content.length, checksum: this.calculateChecksum(content) };
      await this.saveTable(table);
      return { success: true };
    } catch (error) {
      return { success: false, error: `Write error: ${error}` };
    }
  }

  async readFile(filename: string): Promise<FileSystemResult<Buffer>> {
    try {
      const entry = (await this.loadTable())[filename];
      if (!entry) {
        return { success: false, error: `File not found: ${filename}` };
      }
      const data = await this.disk.read(entry.offset, entry.length);
      if (this.calculateChecksum(data) !== entry.checksum) {
        return { success: false, error: `Corruption detected: ${filename}` };
      }
      return { success: true, data: Buffer.from(data) };
    } catch (error) {
      return { success: false, error: `Read error: ${error}` };
    }
  }

  async listFiles(): Promise<FileSystemResult<string[]>> {
    try {
      return { success: true, data: Object.keys(await this.loadTable()) };
    } catch (error) {
      return { success: false, error: `List error: ${error}` };
    }
  }

  /**
   * Optional: Health check for the entire file system
   * This could help identify which files are corrupted
   */
  async checkSystemHealth(): Promise<FileSystemResult<{ healthy: number, corrupted: number; }>> {
    // TODO: Optional - implement system-wide health check
    // Check all files for corruption and return statistics

    return { success: false, error: 'Health check not implemented' };
  }

  // Table is read from disk every time, so a remounted instance sees the same files.
  // A blank (all-zero) disk has length 0, i.e. no files.
  private async loadTable(): Promise<Table> {
    const length = (await this.disk.read(0, 4)).readUInt32LE(0);
    if (length === 0) return {};
    return JSON.parse((await this.disk.read(4, length)).toString());
  }

  private async saveTable(table: Table): Promise<void> {
    const json = Buffer.from(JSON.stringify(table));
    if (4 + json.length > META_SIZE) throw new Error('File table full');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(json.length);
    await this.disk.write(0, Buffer.concat([header, json]));
  }

  // helper function to calculate a CRC32 checksum, feel free to use this or implement your own
  private calculateChecksum(data: Buffer): string {
    return zlib.crc32(data).toString(16).padStart(8, '0');
  }

}
