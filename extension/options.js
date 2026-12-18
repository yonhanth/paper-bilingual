const $ = id => document.getElementById(id);
async function load() {
  const cfg = await chrome.storage.local.get({token:'',enabled:true});
  $('token').value = cfg.token; $('enabled').checked = cfg.enabled !== false;
}
async function test() {
  $('status').textContent = '接続を確認しています…';
  try {
    const response = await chrome.runtime.sendMessage({type:'health'});
    if (!response.ok) throw new Error(response.error);
    $('status').textContent = `接続できました。\nモデル：${response.data.model.split('/').pop()}\n翻訳待ち：${response.data.queued}件`;
  } catch (error) { $('status').textContent = `接続できません：${error.message}\n翻訳APIの起動状態を確認してください。`; }
}
$('form').onsubmit = async event => {
  event.preventDefault();
  const token = $('token').value.trim();
  if (!/^[A-Za-z0-9_-]{24,}$/.test(token)) { $('status').textContent = 'サーバーが生成したAPIキーを指定してください。'; return; }
  await chrome.storage.local.set({token,enabled:$('enabled').checked}); await test();
};
$('test').onclick = test;
load().catch(error => $('status').textContent=error.message);
