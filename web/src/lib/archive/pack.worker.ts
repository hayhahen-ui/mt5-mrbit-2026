import { pack } from './model';
import { packKaizen, type Protection } from '../kaizenArchive';
import { oldestKeys, readRows } from './store';

type Task = { dataset: 'neural'; limit: number } | { dataset: 'kaizen'; refs: Protection };
self.onmessage = async (event: MessageEvent<Task>) => {
  try {
    if (event.data.dataset === 'kaizen') {
      self.postMessage({ result: await packKaizen(event.data.refs) });
      return;
    }
    const ids = await oldestKeys('neural', 'snapshot.asOf', event.data.limit);
    if (ids.length !== event.data.limit) throw new Error('Số bản có snapshot.asOf đã đổi hoặc thiếu. Giữ nguyên kho.');
    self.postMessage({ result: await pack(readRows('neural', ids)) });
  } catch (error) { self.postMessage({ error: String(error) }); }
};
