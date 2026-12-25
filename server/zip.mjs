// Kleiner ZIP-Schreiber ohne Kompression, für den Datenexport.
import { crc32 } from 'node:zlib';
export async function zip(out, entries) {
  const dir = []; let pos = 0;
  const w = b => { pos += b.length; return out.write(b) ? null : new Promise((ok, no) => { out.once('drain', ok); out.once('close', () => no(new Error('abgebrochen'))); }); };
  for await (const [name, data] of entries) {
    const n = Buffer.from(name), h = Buffer.alloc(30), crc = crc32(data), at = pos;
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(0x21, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(data.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(n.length, 26);
    await w(h); await w(n); await w(data); dir.push([n, crc, data.length, at]);
  }
  const start = pos;
  for (const [n, crc, len, at] of dir) {
    const h = Buffer.alloc(46);
    h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x800, 8); h.writeUInt16LE(0x21, 14);
    h.writeUInt32LE(crc, 16); h.writeUInt32LE(len, 20); h.writeUInt32LE(len, 24); h.writeUInt16LE(n.length, 28); h.writeUInt32LE(at, 42);
    await w(h); await w(n);
  }
  const e = Buffer.alloc(22);
  e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(dir.length, 8); e.writeUInt16LE(dir.length, 10); e.writeUInt32LE(pos - start, 12); e.writeUInt32LE(start, 16);
  await w(e); out.end();
}
