'use strict';

// 按首次采样时间划分 10 秒窗口。末窗须实际走完 10 秒；
// 还须有至少 50 个样本，避免长时间缺测的窗口左右低点。
const MiB = 1024 ** 2;
const WINDOW_MS = 10_000;
const MIN_WINDOW_SAMPLES = 50;

function heapWindows(timeline, baseBytes) {
  if (!Array.isArray(timeline) || timeline.length === 0 || !Number.isFinite(baseBytes)) {
    throw Error('heap timeline and idle baseline required');
  }
  const start = timeline[0][0];
  const end = timeline.at(-1)[0];
  const windows = new Map();
  let previousTime = -Infinity;
  for (const [time, used] of timeline) {
    if (!Number.isFinite(time) || time < previousTime || !Number.isFinite(used)) {
      throw Error('heap samples must have finite measurements and ascending timestamps');
    }
    previousTime = time;
    const key = Math.floor((time - start) / WINDOW_MS);
    const windowEnd = start + (key + 1) * WINDOW_MS;
    if (windowEnd > end) continue;
    const window = windows.get(key) ?? { n: 0, min: Infinity, max: -Infinity };
    window.n++;
    window.min = Math.min(window.min, used - baseBytes);
    window.max = Math.max(window.max, used - baseBytes);
    windows.set(key, window);
  }
  const full = [...windows.values()].filter(window => window.n >= MIN_WINDOW_SAMPLES);
  if (full.length < 2) throw Error('need at least two full 10-second windows');
  const firstLow = full[0].min;
  const lastLow = full.at(-1).min;
  return { full, firstLow, lastLow, growth: lastLow - firstLow, peak: Math.max(...full.map(window => window.max)) };
}

const mib = (bytes, digits = 2) => bytes == null ? '—' : (bytes / MiB).toFixed(digits);
module.exports = { MiB, heapWindows, mib };
