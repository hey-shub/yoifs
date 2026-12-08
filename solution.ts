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
// file contents appended after that. Everything on disk is Reed-Solomon encoded.
const META_SIZE = 64 * 1024;

// Reed-Solomon: every 127 data bytes become a 255-byte block with 128 parity
// bytes, which can repair up to 64 damaged bytes anywhere in that block.
const rs = require('reedsolomon'); // ships no type definitions, so require() instead of import
const field = rs.GenericGF.QR_CODE_FIELD_256();
const encoder = new rs.ReedSolomonEncoder(field);
const decoder = new rs.ReedSolomonDecoder(field);
const BLOCK = 255;
const PARITY = 128;
const DATA_PER_BLOCK = BLOCK - PARITY;

const encodedSize = (length: number) => Math.ceil(length / DATA_PER_BLOCK) * BLOCK;

function rsEncode(data: Buffer): Buffer {
  const out = Buffer.alloc(encodedSize(data.length));
  for (let b = 0; b * BLOCK < out.length; b++) {
    const block = new Int32Array(BLOCK);
    block.set(data.subarray(b * DATA_PER_BLOCK, (b + 1) * DATA_PER_BLOCK));
    encoder.encode(block, PARITY); // fills the last PARITY slots
    out.set(block, b * BLOCK);
  }
  return out;
}

// Repairs each block; throws if a block has more damage than it can fix.
function rsDecode(encoded: Buffer, length: number): Buffer {
  const out = Buffer.alloc((encoded.length / BLOCK) * DATA_PER_BLOCK);
  for (let b = 0; b * BLOCK < encoded.length; b++) {
    const block = Int32Array.from(encoded.subarray(b * BLOCK, (b + 1) * BLOCK));
    decoder.decode(block, PARITY);
    out.set(block.subarray(0, DATA_PER_BLOCK), b * DATA_PER_BLOCK);
  }
  return out.subarray(0, length);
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
      const offset = Math.max(META_SIZE, ...Object.values(table).map(e => e.offset + encodedSize(e.length)));
      await this.disk.write(offset, rsEncode(content));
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
      const data = rsDecode(await this.disk.read(entry.offset, encodedSize(entry.length)), entry.length);
      // The CRC catches the rare block that Reed-Solomon "repairs" into the wrong data.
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
    // The length sits in the first block; decode that to learn how many blocks the table spans.
    const length = rsDecode(await this.disk.read(0, BLOCK), 4).readUInt32LE(0);
    if (length === 0) return {};
    const size = encodedSize(4 + length);
    if (size > META_SIZE) throw new Error('File table is corrupt');
    return JSON.parse(rsDecode(await this.disk.read(0, size), 4 + length).subarray(4).toString());
  }

  private async saveTable(table: Table): Promise<void> {
    const json = Buffer.from(JSON.stringify(table));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(json.length);
    const encoded = rsEncode(Buffer.concat([header, json]));
    if (encoded.length > META_SIZE) throw new Error('File table full');
    await this.disk.write(0, encoded);
  }

  // helper function to calculate a CRC32 checksum, feel free to use this or implement your own
  private calculateChecksum(data: Buffer): string {
    return zlib.crc32(data).toString(16).padStart(8, '0');
  }

}
