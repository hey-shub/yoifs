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

// Disk layout: the first META_SIZE bytes hold TABLE_COPIES slots, each with
// [u32 table length][table JSON]. File contents are appended after that,
// each file stored DATA_COPIES times back to back.
// Reads take a byte-by-byte majority vote across the copies.
const META_SIZE = 64 * 1024;
const TABLE_COPIES = 5;
const TABLE_SLOT = Math.floor(META_SIZE / TABLE_COPIES);
const DATA_COPIES = 3;

// For each byte position, pick the value that most copies agree on.
function vote(copies: Buffer[]): Buffer {
  const out = Buffer.from(copies[0]);
  for (let i = 0; i < out.length; i++) {
    let bestCount = 0;
    for (const a of copies) {
      let count = 0;
      for (const b of copies) if (a[i] === b[i]) count++;
      if (count > bestCount) { bestCount = count; out[i] = a[i]; }
    }
  }
  return out;
}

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
      const offset = Math.max(META_SIZE, ...Object.values(table).map(e => e.offset + e.length * DATA_COPIES));
      for (let i = 0; i < DATA_COPIES; i++) {
        await this.disk.write(offset + i * content.length, content);
      }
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
      const copies = [];
      for (let i = 0; i < DATA_COPIES; i++) {
        copies.push(await this.disk.read(entry.offset + i * entry.length, entry.length));
      }
      const data = vote(copies);
      if (this.calculateChecksum(data) !== entry.checksum) {
        return { success: false, error: `Corruption detected: ${filename}` };
      }
      return { success: true, data };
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
    const slots = [];
    for (let i = 0; i < TABLE_COPIES; i++) {
      slots.push(await this.disk.read(i * TABLE_SLOT, TABLE_SLOT));
    }
    // Vote on the length first, then only on the bytes the table actually uses.
    const length = vote(slots.map(s => s.subarray(0, 4))).readUInt32LE(0);
    if (length === 0) return {};
    return JSON.parse(vote(slots.map(s => s.subarray(4, 4 + length))).toString());
  }

  private async saveTable(table: Table): Promise<void> {
    const json = Buffer.from(JSON.stringify(table));
    if (4 + json.length > TABLE_SLOT) throw new Error('File table full');
    const header = Buffer.alloc(4);
    header.writeUInt32LE(json.length);
    for (let i = 0; i < TABLE_COPIES; i++) {
      await this.disk.write(i * TABLE_SLOT, Buffer.concat([header, json]));
    }
  }

  // helper function to calculate a CRC32 checksum, feel free to use this or implement your own
  private calculateChecksum(data: Buffer): string {
    return zlib.crc32(data).toString(16).padStart(8, '0');
  }

}
