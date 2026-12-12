const CONFIG = 'nexuspilot-neural-drive-config-v1';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
type Dataset = import('./model').Dataset;
const key = (dataset: Dataset) => dataset === 'neural' ? CONFIG : 'nexuspilot-kaizen-drive-config-v1';
export const changed = (dataset: Dataset = 'neural') => window.dispatchEvent(new Event(dataset + '-archive'));
export interface Config { client: string; folder: string }
export function config(dataset: Dataset = 'neural'): Config {
  try {
    const saved = JSON.parse(localStorage.getItem(key(dataset)) || '{}');
    return { client: typeof saved?.client === 'string' ? saved.client : '',
      folder: typeof saved?.folder === 'string' ? saved.folder : '' };
  } catch { return { client: '', folder: '' }; }
}
export function saveConfig(value: Config, dataset: Dataset = 'neural') {
  localStorage.setItem(key(dataset), JSON.stringify(value));
  changed(dataset);
}

interface TokenResult { access_token?: string; expires_in: number; scope?: string; error?: string }
interface OAuth {
  initTokenClient(options: { client_id: string; scope: string; include_granted_scopes: boolean;
    callback: (res: TokenResult) => void; error_callback: () => void }): { requestAccessToken(): void };
  revoke(token: string, callback: (res: { successful: boolean }) => void): void;
}
const gis = () => (window as Window & { google?: { accounts?: { oauth2?: OAuth } } }).google?.accounts?.oauth2;
let script: Promise<void> | undefined;
export function loadGis() {
  if (gis()) return Promise.resolve();
  if (!script) script = new Promise<void>((resolve, reject) => {
    const tag = document.createElement('script');
    tag.src = 'https://accounts.google.com/gsi/client';
    tag.async = true;
    tag.onload = () => gis() ? resolve() : reject(new Error('GIS chưa sẵn sàng.'));
    tag.onerror = () => { tag.remove(); reject(new Error('Không tải được Google Identity Services.')); };
    document.head.appendChild(tag);
  }).catch(err => { script = undefined; throw err; });
  return script;
}

// GIS dùng chung, phiên và xác nhận thư mục độc lập. Token chỉ nằm trong RAM.
const session = () => ({ token: '', expires: 0, client: '', confirmed: '', timer: undefined as ReturnType<typeof setTimeout> | undefined });
const sessions = { neural: session(), kaizen: session() };
export function setConfirmedFolder(id: string, dataset: Dataset = 'neural') { sessions[dataset].confirmed = id; }
export function folderReady(dataset: Dataset = 'neural') {
  const { confirmed } = sessions[dataset];
  return connected(dataset) && !!confirmed && confirmed === config(dataset).folder;
}
export function connected(dataset: Dataset = 'neural') {
  const { token, expires, client } = sessions[dataset];
  return !!token && Date.now() < expires && client === config(dataset).client;
}
export function forgetToken(dataset: Dataset = 'neural') {
  clearTimeout(sessions[dataset].timer);
  sessions[dataset] = session();
  changed(dataset);
}
export function bearer(dataset: Dataset = 'neural') {
  if (!connected(dataset)) throw new Error('Cần bấm Kết nối Google Drive để tiếp tục.');
  return sessions[dataset].token;
}
export function connect(clientId: string, dataset: Dataset = 'neural') {
  const oauth = gis();
  if (!oauth || !clientId.trim()) throw new Error('Cần OAuth Client ID và GIS trước khi kết nối.');
  return new Promise<void>((resolve, reject) => {
    oauth.initTokenClient({ client_id: clientId, scope: SCOPE, include_granted_scopes: false,
      callback: res => {
        if (!res.access_token || !res.scope?.split(' ').includes(SCOPE) || !(Number(res.expires_in) > 0)) {
          reject(new Error(res.error || 'Chưa được cấp quyền drive.file.')); return;
        }
        const state = sessions[dataset];
        state.client = clientId; state.confirmed = ''; state.token = res.access_token;
        const lifetime = Math.max(0, Number(res.expires_in) * 1000 - 5000);
        state.expires = Date.now() + lifetime;
        clearTimeout(state.timer); state.timer = setTimeout(() => forgetToken(dataset), lifetime);
        changed(dataset); resolve();
      },
      error_callback: () => reject(new Error('Cửa sổ xác thực đã đóng hoặc bị chặn.')),
    }).requestAccessToken();
  });
}
export async function disconnect(dataset: Dataset = 'neural') {
  const previous = sessions[dataset].token;
  forgetToken(dataset);
  if (previous && gis()) await new Promise<void>((resolve, reject) =>
    gis()!.revoke(previous, response => response.successful ? resolve() : reject(new Error('Google chưa xác nhận thu hồi quyền.'))));
}
