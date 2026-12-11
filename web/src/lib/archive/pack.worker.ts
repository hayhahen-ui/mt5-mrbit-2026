import { pack } from './model';
import { oldestKeys, readRows } from './store';

self.onmessage = async (event: MessageEvent<{ limit: number }>) => {
  try {
    const ids = await oldestKeys('neural', 'snapshot.asOf', event.data.limit);
    if (ids.length !== event.data.limit) throw new Error('Số bản có snapshot.asOf đã đổi hoặc thiếu. Giữ nguyên kho.');
    self.postMessage({ result: await pack(readRows('neural', ids)) });
  } catch (error) { self.postMessage({ error: String(error) }); }
};
