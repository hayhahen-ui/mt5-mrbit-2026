export const M15_SECONDS = 900;

export function candleCountdown(nowMs: number) {
  const duration = M15_SECONDS * 1000;
  // UTC+7 lệch UTC đúng 28 nến M15, nên các biên trùng nhau.
  const closesAt = (Math.floor(nowMs / duration) + 1) * duration;
  const remainingMs = closesAt - nowMs;
  const remainingSec = Math.ceil(remainingMs / 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    closesAt,
    remainingSec,
    mmss: pad(Math.floor(remainingSec / 60)) + ':' + pad(remainingSec % 60),
    progress: (duration - remainingMs) / duration,
    urgent: remainingSec < 60,
  };
}

export type CandleCountdown = ReturnType<typeof candleCountdown>;
