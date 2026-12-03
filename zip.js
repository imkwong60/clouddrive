"use strict";

(function (root, factory) {
  const zipArchive = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = zipArchive;
  else root.ZipArchive = zipArchive;
})(globalThis, function () {
  const CRC32_TABLE = new Uint32Array(256);
  for (let index = 0; index < CRC32_TABLE.length; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    CRC32_TABLE[index] = value >>> 0;
  }

  function supportsDeflate() {
    try {
      return typeof CompressionStream === "function" &&
        typeof TransformStream === "function" &&
        typeof Response === "function" &&
        Boolean(new CompressionStream("deflate-raw"));
    } catch (error) {
      return false;
    }
  }

  function updateCrc32(crc, bytes) {
    for (const byte of bytes) crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return crc;
  }

  async function calculateCrc32(file, onProgress) {
    let crc = 0xffffffff;
    const chunkSize = 4 * 1024 * 1024;
    for (let offset = 0; offset < file.size; offset += chunkSize) {
      const bytes = new Uint8Array(await file.slice(offset, Math.min(offset + chunkSize, file.size)).arrayBuffer());
      crc = updateCrc32(crc, bytes);
      onProgress(bytes.byteLength);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  async function prepareEntry(file, useDeflate, onProgress) {
    if (!useDeflate) {
      return { data: file, method: 0, crc: await calculateCrc32(file, onProgress) };
    }

    let crc = 0xffffffff;
    const checksum = new TransformStream({
      transform(chunk, controller) {
        crc = updateCrc32(crc, chunk);
        onProgress(chunk.byteLength);
        controller.enqueue(chunk);
      }
    });
    const compressed = await new Response(
      file.stream().pipeThrough(checksum).pipeThrough(new CompressionStream("deflate-raw"))
    ).blob();
    return { data: compressed, method: 8, crc: (crc ^ 0xffffffff) >>> 0 };
  }

  function safeEntryName(value, fallback) {
    const raw = String(value || "").replace(/\\/g, "/");
    const isDirectory = raw.endsWith("/");
    const segments = raw.split("/")
      .filter((segment) => segment && segment !== "." && segment !== "..")
      .map((segment) => segment.replace(/[\x00-\x1f:*?"<>|]/g, "_"));
    const name = segments.join("/") + (isDirectory && segments.length ? "/" : "");
    return name || fallback;
  }

  function uniqueName(file, usedNames, entryName) {
    const fallback = String(file.name || "file").replace(/[\\/]/g, "_") || "file";
    const original = entryName === undefined ? fallback : safeEntryName(entryName, fallback);
    if (!usedNames.has(original)) {
      usedNames.add(original);
      return original;
    }
    const isDirectory = original.endsWith("/");
    const pathName = isDirectory ? original.slice(0, -1) : original;
    const separatorIndex = pathName.lastIndexOf("/");
    const directory = separatorIndex >= 0 ? pathName.slice(0, separatorIndex + 1) : "";
    const leafName = separatorIndex >= 0 ? pathName.slice(separatorIndex + 1) : pathName;
    const extensionIndex = leafName.lastIndexOf(".");
    const base = extensionIndex > 0 ? leafName.slice(0, extensionIndex) : leafName;
    const extension = extensionIndex > 0 ? leafName.slice(extensionIndex) : "";
    let suffix = 2;
    let candidate = directory + base + " (" + suffix + ")" + extension + (isDirectory ? "/" : "");
    while (usedNames.has(candidate)) {
      suffix += 1;
      candidate = directory + base + " (" + suffix + ")" + extension + (isDirectory ? "/" : "");
    }
    usedNames.add(candidate);
    return candidate;
  }

  function dosTimestamp(lastModified) {
    const date = new Date(Number.isFinite(lastModified) ? lastModified : Date.now());
    const year = Math.max(1980, date.getFullYear());
    const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
    const day = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
    return { time, date: day };
  }

  function localHeader(name, method, timestamp, crc, compressedSize, fileSize) {
    const header = new Uint8Array(30 + name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 0x0800, true);
    view.setUint16(8, method, true);
    view.setUint16(10, timestamp.time, true);
    view.setUint16(12, timestamp.date, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, compressedSize, true);
    view.setUint32(22, fileSize, true);
    view.setUint16(26, name.length, true);
    header.set(name, 30);
    return header;
  }

  function centralHeader(entry) {
    const header = new Uint8Array(46 + entry.name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true);
    view.setUint16(6, 20, true);
    view.setUint16(8, 0x0800, true);
    view.setUint16(10, entry.method, true);
    view.setUint16(12, entry.timestamp.time, true);
    view.setUint16(14, entry.timestamp.date, true);
    view.setUint32(16, entry.crc, true);
    view.setUint32(20, entry.compressedSize, true);
    view.setUint32(24, entry.fileSize, true);
    view.setUint16(28, entry.name.length, true);
    view.setUint32(42, entry.offset, true);
    header.set(entry.name, 46);
    return header;
  }

  function endRecord(entryCount, centralSize, centralOffset) {
    const record = new Uint8Array(22);
    const view = new DataView(record.buffer);
    view.setUint32(0, 0x06054b50, true);
    view.setUint16(8, entryCount, true);
    view.setUint16(10, entryCount, true);
    view.setUint32(12, centralSize, true);
    view.setUint32(16, centralOffset, true);
    return record;
  }

  async function create(files, onProgress = () => {}, maxSize = Number.MAX_SAFE_INTEGER, entryNames) {
    if (!files.length || files.length > 0xffff) throw new Error("ZIP 檔案數量必須介乎 1 至 65,535 個。");
    const useDeflate = supportsDeflate();
    const parts = [];
    const entries = [];
    const usedNames = new Set();
    const encoder = new TextEncoder();
    const totalSize = files.reduce((total, file) => total + file.size, 0);
    let processedSize = 0;
    let offset = 0;

    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      if (file.size > 0xffffffff) throw new Error("ZIP 不支援單一檔案大於 4 GB。");
      const name = encoder.encode(uniqueName(file, usedNames, entryNames && entryNames[index]));
      if (name.length > 0xffff) throw new Error("ZIP 內的檔名太長。");
      const entryData = await prepareEntry(file, useDeflate, (bytes) => {
        processedSize += bytes;
        onProgress(processedSize, totalSize);
      });
      if (entryData.data.size > 0xffffffff) throw new Error("ZIP 內的壓縮檔案大於 4 GB。");
      const timestamp = dosTimestamp(file.lastModified);
      const header = localHeader(name, entryData.method, timestamp, entryData.crc, entryData.data.size, file.size);
      const entry = {
        name,
        method: entryData.method,
        timestamp,
        crc: entryData.crc,
        compressedSize: entryData.data.size,
        fileSize: file.size,
        offset
      };
      parts.push(header, entryData.data);
      entries.push(entry);
      offset += header.byteLength + entryData.data.size;
      if (offset > 0xffffffff || offset > maxSize) throw new Error("ZIP 壓縮檔超過大小上限。");
    }

    const centralOffset = offset;
    const directory = entries.map(centralHeader);
    const centralSize = directory.reduce((total, header) => total + header.byteLength, 0);
    if (centralOffset + centralSize + 22 > 0xffffffff || centralOffset + centralSize + 22 > maxSize) {
      throw new Error("ZIP 壓縮檔超過大小上限。");
    }
    for (const header of directory) parts.push(header);
    parts.push(endRecord(entries.length, centralSize, centralOffset));
    return new Blob(parts, { type: "application/zip" });
  }

  return { create, supportsDeflate };
});
