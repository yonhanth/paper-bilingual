const API = 'http://127.0.0.1:18787';
async function settings() {
  return chrome.storage.local.get({token: '', enabled: true});
}
async function request(path, text) {
  const cfg = await settings();
  if (!cfg.token) throw new Error("最初に設定画面でAPIキーを登録してください。");
  if (path !== '/health' && cfg.enabled === false) throw new Error('自動翻訳はオフです。');
  const response = await fetch(API + path, {
    redirect: 'error',
    method: text === undefined ? "GET" : "POST",
    headers: {"Authorization": `Bearer ${cfg.token}`, "Content-Type": "application/json"},
    ...(text === undefined ? {} : {body: JSON.stringify({text})}),
    credentials: "omit", cache: "no-store", signal: AbortSignal.timeout(15000)
  });
  let data;
  try { data = await response.json(); } catch { throw new Error("翻訳APIから正しい応答がありません。"); }
  if (!response.ok) throw new Error(data.error || `API error ${response.status}`);
  return data;
}
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  (async () => {
    const internal = sender.id === chrome.runtime.id;
    const article = /^https:\/\/(www\.sciencedirect\.com\/science\/article\/|arxiv\.org\/html\/|www\.tandfonline\.com\/doi\/full\/)/.test(sender.url || "");
    const options = sender.url === chrome.runtime.getURL('options.html');
    if (!internal || !(article || (options && message.type === 'health'))) throw new Error("Unsupported page");
    if (message.type === "config") {
      const cfg = await settings();
      return {enabled: cfg.enabled !== false, configured: Boolean(cfg.token)};
    }
    if (message.type === "options") { await chrome.runtime.openOptionsPage(); return {ok:true}; }
    if (message.type === "health") return await request("/health");
    if (message.type === "submit") {
      if (typeof message.text !== "string" || message.text.length > 16000) throw new Error("本文が長すぎます。");
      return await request("/translate", message.text);
    }
    if (message.type === "poll" && /^[0-9a-f]{32}$/.test(message.job_id)) return await request(`/jobs/${message.job_id}`);
    throw new Error("Unsupported request");
  })().then(data => respond({ok:true, data})).catch(error => respond({ok:false, error:error.message}));
  return true;
});
