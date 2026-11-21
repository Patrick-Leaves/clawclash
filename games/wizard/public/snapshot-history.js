(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.WizardSnapshotHistory = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const INTERVAL = 16;
  const CACHE_SIZE = 4;
  const numberByte = byte => byte >= 48 && byte <= 57 || byte === 45 || byte === 46;

  // Each edit copies a run, skips bytes in the old text, then inserts literal
  // bytes. Replacement of a structural change keeps the common suffix intact.
  function difference(before, after) {
    const edits = [];
    let left = 0, right = 0, run = 0, length = 0;
    while (left < before.length || right < after.length) {
      if (left < before.length && before[left] === after[right]) {
        left++;
        right++;
        run++;
        continue;
      }
      const start = right, old = left;
      if (numberByte(before[left]) || numberByte(after[right])) {
        while (numberByte(before[left])) left++;
        while (numberByte(after[right])) right++;
      } else {
        let suffix = 0;
        while (suffix < before.length - left && suffix < after.length - right &&
          before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++;
        left = before.length - suffix;
        right = after.length - suffix;
      }
      length += 12 + right - start;
      if (length >= after.length) return null;
      edits.push(run, left - old, start, right - start);
      run = 0;
    }
    const bytes = new Uint8Array(length);
    const view = new DataView(bytes.buffer);
    let offset = 0;
    for (let i = 0; i < edits.length; i += 4) {
      const start = edits[i + 2], count = edits[i + 3];
      view.setUint32(offset, edits[i]);
      view.setUint32(offset + 4, edits[i + 1]);
      view.setUint32(offset + 8, count);
      bytes.set(after.subarray(start, start + count), offset + 12);
      offset += 12 + count;
    }
    return bytes;
  }

  function apply(source, row, target) {
    const edits = row.bytes;
    const view = new DataView(edits.buffer, edits.byteOffset, edits.byteLength);
    let input = 0, output = 0;
    for (let offset = 0; offset < edits.length;) {
      const copy = view.getUint32(offset), skip = view.getUint32(offset + 4), insert = view.getUint32(offset + 8);
      offset += 12;
      target.set(source.subarray(input, input + copy), output);
      target.set(edits.subarray(offset, offset + insert), output + copy);
      input += copy + skip;
      output += copy + insert;
      offset += insert;
    }
    target.set(source.subarray(input), output);
    return target.subarray(0, row.size);
  }

  function create(initial) {
    const encoder = new TextEncoder(), decoder = new TextDecoder();
    const rows = [], cache = new Map();
    let lastBytes, buffers = [], archiveBytes = 0, maxSnapshotBytes = 0, maxAppliedDeltas = 0;
    function remember(index, value) {
      if (cache.size >= CACHE_SIZE) cache.delete(cache.keys().next().value);
      cache.set(index, value);
      return value;
    }
    function append(value) {
      const text = JSON.stringify(value);
      const bytes = encoder.encode(text);
      const index = rows.length;
      const patch = index % INTERVAL === 0 ? null : difference(lastBytes, bytes);
      const row = { bytes: patch ?? bytes, full: patch === null, size: bytes.length };
      rows.push(row);
      archiveBytes += row.bytes.byteLength;
      maxSnapshotBytes = Math.max(maxSnapshotBytes, bytes.length);
      lastBytes = bytes;
      return remember(index, JSON.parse(text));
    }
    function at(index) {
      if (!rows[index]) return undefined;
      if (cache.has(index)) return cache.get(index);
      let start = index;
      while (!rows[start].full) start--;
      maxAppliedDeltas = Math.max(maxAppliedDeltas, index - start);
      if (start < index && (!buffers.length || buffers[0].length < maxSnapshotBytes)) {
        buffers = [new Uint8Array(maxSnapshotBytes), new Uint8Array(maxSnapshotBytes)];
      }
      let bytes = rows[start].bytes;
      for (let i = start + 1; i <= index; i++) bytes = apply(bytes, rows[i], buffers[(i - start) % 2]);
      return remember(index, JSON.parse(decoder.decode(bytes)));
    }
    append(initial);
    return { append, at, stats: () => ({
      rows: rows.length, cacheEntries: cache.size, archiveBytes, maxSnapshotBytes, maxAppliedDeltas,
      lastInputExtraBytes: rows.at(-1).full ? 0 : lastBytes.byteLength,
      reconstructionBufferBytes: buffers.reduce((sum, buffer) => sum + buffer.byteLength, 0),
    }) };
  }

  return { create };
}));
