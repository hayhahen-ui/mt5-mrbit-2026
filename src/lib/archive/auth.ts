const CONFIG = 'nexuspilot-neural-drive-config-v1';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const changed = () => window.dispatchEvent(new Event('neural-archive'));
export interface Config { client: string; folder: string }
export function config(): Config {
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIG) || '{}');
    return { client: typeof saved?.client === 'string' ? saved.client : '',
      folder: typeof saved?.folder === 'string' ? saved.folder : '' };
  } catch { return { client: '', folder: '' }; }
}
export function saveConfig(value: Config) {
  localStorage.setItem(CONFIG, JSON.stringify(value));
  changed();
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

let token = '', expires = 0, client = '', confirmedFolder = '';
export function setConfirmedFolder(id: string) { confirmedFolder = id; }
export function folderReady() { return connected() && !!confirmedFolder && confirmedFolder === config().folder; }
let timer: ReturnType<typeof setTimeout> | undefined;
export function connected() { return !!token && Date.now() < expires && client === config().client; }
export function forgetToken() {
  token = ''; expires = 0; confirmedFolder = '';
  clearTimeout(timer);
  changed();
}
export function bearer() {
  if (!connected()) throw new Error('Cần bấm Kết nối Google Drive để tiếp tục.');
  return token;
}
export function connect(clientId: string) {
  const oauth = gis();
  if (!oauth || !clientId.trim()) throw new Error('Cần OAuth Client ID và GIS trước khi kết nối.');
  return new Promise<void>((resolve, reject) => {
    oauth.initTokenClient({ client_id: clientId, scope: SCOPE, include_granted_scopes: false,
      callback: res => {
        if (!res.access_token || !res.scope?.split(' ').includes(SCOPE) || !(Number(res.expires_in) > 0)) {
          reject(new Error(res.error || 'Chưa được cấp quyền drive.file.')); return;
        }
        client = clientId; confirmedFolder = ''; token = res.access_token;
        const lifetime = Math.max(0, Number(res.expires_in) * 1000 - 5000);
        expires = Date.now() + lifetime;
        clearTimeout(timer); timer = setTimeout(forgetToken, lifetime);
        changed(); resolve();
      },
      error_callback: () => reject(new Error('Cửa sổ xác thực đã đóng hoặc bị chặn.')),
    }).requestAccessToken();
  });
}
export async function disconnect() {
  const previous = token;
  forgetToken();
  if (previous && gis()) await new Promise<void>((resolve, reject) =>
    gis()!.revoke(previous, response => response.successful ? resolve() : reject(new Error('Google chưa xác nhận thu hồi quyền.'))));
}
