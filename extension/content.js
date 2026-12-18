(() => {
  if (globalThis.__paperBilingual) return;
  globalThis.__paperBilingual = true;
  const records = new Map();
  const PROTECTED = 'math,mjx-container,.MathJax,.MathJax_SVG,.MathJax_CHTML,.katex,.math,.formula,.NLM_disp-formula,.inline-formula,img,svg,sup';
  const OMIT = 'script,style,noscript,.MathJax_Preview,mjx-assistive-mml,.katex-mathml,.off-screen,.NLM_disp-formula-image';
  const message = async value => {
    const result = await chrome.runtime.sendMessage(value);
    if (!result?.ok) throw new Error(result?.error || '拡張機能を再読み込みしてください。');
    return result.data;
  };
  let paused = false, busy = false, timer, totalDone = 0, errorCount = 0;
  let currentURL = location.href.split('#')[0];
  const control = document.createElement('div');
  control.id = 'paper-bilingual-control';
  const shadow = control.attachShadow({mode:'closed'});
  shadow.innerHTML = `<style>
    :host{all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483646;font:12px/1.5 system-ui,sans-serif;color:#173a35}
    section{width:246px;background:#fcfefd;border:1px solid #bad2cc;border-radius:12px;padding:12px 14px;box-shadow:0 4px 25px #0002}
    header{display:flex;justify-content:space-between;align-items:center}strong{font-size:13px}small{font-size:10px;color:#657b76}
    p{margin:8px 0;overflow-wrap:anywhere;max-height:90px;overflow:auto}button{font:inherit;background:#edf5f2;border:1px solid #c6d9d2;border-radius:6px;color:#245f52;padding:4px 8px;cursor:pointer}nav{display:flex;gap:6px}
    </style><section><header><strong>論文日英併記化Prj</strong><small>ローカルAPI</small></header><p role="status">接続を確認しています…</p><nav><button id="pause">一時停止</button><button id="retry">再試行</button><button id="settings">設定</button></nav></section>`;
  const status = shadow.querySelector('[role=status]');
  const pauseButton = shadow.querySelector('#pause');
  function say(text) { status.textContent = text; }
  shadow.querySelector('#settings').onclick = () => message({type:'options'}).catch(e => say(e.message));
  pauseButton.onclick = () => {
    paused = !paused;
    pauseButton.textContent = paused ? '再開' : '一時停止';
    say(paused ? '一時停止中（処理中の段落は完了後に表示）' : '翻訳を再開します');
    if (!paused) schedule();
  };
  shadow.querySelector('#retry').onclick = () => {
    for (const item of records.values()) if (item.state === 'error') item.state = 'queued';
    errorCount = 0; paused = false; pauseButton.textContent = '一時停止'; schedule();
  };

  function extract(node) {
    const clones = [];
    function walk(item) {
      if (item.nodeType === Node.TEXT_NODE) return item.textContent;
      if (!(item instanceof Element) || item.matches(OMIT)) return '';
      if (item !== node && item.matches(PROTECTED)) {
        // Do not transmit equation markup, images, or reference links to the API.
        clones.push(item.cloneNode(true));
        return `⟦PB${clones.length - 1}⟧`;
      }
      if (item.tagName === 'BR') return '\n';
      return [...item.childNodes].map(walk).join('');
    }
    return {text:walk(node).replace(/\s+/g,' ').trim(), clones};
  }

  function safeClone(node) {
    const clone = node.cloneNode(true);
    for (const el of [clone, ...clone.querySelectorAll('*')]) {
      if (el.matches('script,iframe,object,embed,style')) { el.remove(); continue; }
      el.removeAttribute('id');
      for (const attribute of [...el.attributes]) {
        if (/^on/i.test(attribute.name) || attribute.name === 'srcdoc') el.removeAttribute(attribute.name);
        if (/^(href|xlink:href|src)$/i.test(attribute.name) && /^\s*javascript:/i.test(attribute.value)) el.removeAttribute(attribute.name);
      }
    }
    return clone;
  }

  function render(item, translation) {
    const found = [...translation.matchAll(/⟦PB(\d+)⟧/g)].map(m => Number(m[1]));
    if (found.length !== item.clones.length || new Set(found).size !== found.length || found.some(i => i >= item.clones.length)) {
      throw new Error('数式・参照番号の対応を確認できないため、この段落は表示を保留しました。');
    }
    const box = document.createElement('div');
    box.className = 'pb-ja-block'; box.lang = 'ja'; box.dataset.pbTranslation = 'true';
    let offset = 0;
    for (const match of translation.matchAll(/⟦PB(\d+)⟧/g)) {
      box.append(document.createTextNode(translation.slice(offset,match.index)));
      box.append(safeClone(item.clones[Number(match[1])]));
      offset = match.index + match[0].length;
    }
    box.append(document.createTextNode(translation.slice(offset)));
    item.node.after(box); item.box = box;
  }

  function candidates() {
    const arxiv = location.hostname === 'arxiv.org';
    // Taylor & Francis（tandfonline.com）の全文HTML：要旨・本文は .hlFld-Fulltext 内の p と見出し。
    const tandf = location.hostname === 'www.tandfonline.com';
    const roots = arxiv ? document.querySelectorAll('article.ltx_document, .ltx_document')
      : tandf ? document.querySelectorAll('.hlFld-Fulltext')
      : document.querySelectorAll('#body, .Body, #abstracts, .Abstracts, .abstracts, .abstract, .Highlights, .highlights');
    const selector = arxiv ? '.ltx_p,.ltx_title_document,.ltx_title_section,.ltx_title_subsection,.ltx_title_subsubsection,.ltx_caption'
      : tandf ? 'p,li,h2,h3,h4'
      : 'p,.para,div.u-margin-s-bottom,div[id^=sp],li,h1,h2,h3,h4,figcaption,.caption';
    const nodes = new Set();
    for (const root of roots) for (const node of root.querySelectorAll(selector)) {
      if (node.closest('.pb-ja-block,#pb-print-head,script,style,nav,aside,footer,.ltx_bibliography,.references,.bibliography,#references,#bibliography,.bib-list,.author-group,.authors')) continue;
      if (node.matches('p') && node.closest('figcaption,.caption')) continue;
      if (tandf && node.closest('.abstractKeywords,#embedded-pdf-target,.supplemental-material-container,.tableDownloadOption,#mathJaxToggle')) continue;
      if (node.matches('.para') && node.querySelector('p')) continue;
      // ScienceDirect also uses divs for abstracts/body paragraphs and li for highlights.
      // Skip layout wrappers so each actual paragraph is submitted independently.
      if (!arxiv && node.matches('div[id^=sp]') && !node.matches('.para,.u-margin-s-bottom,.caption') && !/^s(?:p|par)\d+$/.test(node.id)) continue;
      if (!arxiv && node.matches('div.u-margin-s-bottom,div[id^=sp]') && !node.matches('.caption') &&
          node.querySelector('p,.para,div.u-margin-s-bottom,div[id^=sp],li,h1,h2,h3,h4,figcaption,.caption')) continue;
      if (node.matches('.ltx_p') && node.parentElement.closest('.ltx_caption')) continue;
      // Choose the outermost semantic block once, never both a paragraph and its wrapper.
      if ([...nodes].some(existing => existing.contains(node))) continue;
      for (const previous of nodes) if (node.contains(previous)) nodes.delete(previous);
      if (!node.getClientRects().length) continue;
      nodes.add(node);
    }
    return nodes;
  }

  function scan() {
    const url = location.href.split('#')[0];
    if (url !== currentURL) {
      for (const item of records.values()) item.box?.remove();
      records.clear(); totalDone = 0; errorCount = 0; currentURL = url;
    }
    for (const node of candidates()) {
      const old = records.get(node);
      if (old && !old.dirty && (old.state !== 'done' || old.box?.isConnected)) continue;
      const item = extract(node);
      if (old) {
        if (old.text === item.text && old.clones.length === item.clones.length &&
            old.clones.every((c,i) => c.isEqualNode(item.clones[i])) &&
            (old.state !== 'done' || old.box?.isConnected)) {
          old.dirty = false;
          continue;
        }
        old.box?.remove();
        records.delete(node);
      }
      if (item.text.length < 8 || !/[A-Za-z]{3}/.test(item.text) || item.text.length > 16000) continue;
      records.set(node, {...item,node,state:'queued',url});
    }
    for (const [node,item] of records) if (!node.isConnected) { item.box?.remove(); records.delete(node); }
  }
  function distance(item) {
    const rect = item.node.getBoundingClientRect();
    if (rect.bottom >= 0 && rect.top <= innerHeight) return Math.max(0,rect.top);
    return 100000 + Math.abs(rect.top);
  }
  async function run() {
    if (busy || paused) return;
    busy = true;
    try {
      scan();
      totalDone = [...records.values()].filter(x => x.state === 'done').length;
      errorCount = [...records.values()].filter(x => x.state === 'error').length;
      const next = [...records.values()].filter(x => x.state === 'queued').sort((a,b) => distance(a)-distance(b))[0];
      if (!next) {
        say(records.size ? `併記 ${totalDone} 段落${errorCount ? `・未完了 ${errorCount}` : ' · 完了'}` : '本文を検出待ちです。全文HTMLのページを開いてください。');
        return;
      }
      next.state = 'working';
      say(`併記 ${totalDone} / ${records.size} 段落 · 翻訳中…`);
      try {
        let response = await message({type:'submit',text:next.text});
        const jobId = response.job_id;
        const deadline = Date.now() + 15 * 60 * 1000;
        while (response.status === 'pending') {
          if (Date.now() > deadline) throw new Error('翻訳に時間がかかっています。再試行で結果を確認できます。');
          await new Promise(resolve => setTimeout(resolve,1000));
          response = await message({type:'poll',job_id:jobId});
        }
        if (response.status === 'error') throw new Error(response.error);
        if (typeof response.translation !== 'string') throw new Error('訳文が返されませんでした。');
        const live = extract(next.node);
        if (next.node.isConnected && next.url === location.href.split('#')[0] && live.text === next.text &&
            live.clones.length === next.clones.length && live.clones.every((c,i) => c.isEqualNode(next.clones[i]))) {
          render(next,response.translation); next.state = 'done'; totalDone++;
        } else {
          records.delete(next.node); schedule();
        }
      } catch (error) {
        next.state = 'error'; errorCount++;
        // A connection problem must not mark every paragraph failed in a tight loop.
        paused = true; pauseButton.textContent = '再開'; say(error.message);
      }
    } finally {
      busy = false;
      if (!paused && [...records.values()].some(x => x.state === 'queued')) schedule();
    }
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(run,120); }
  // 印刷時は本文（原文＋訳）だけを紙幅いっぱいに出し、印刷後に元へ戻す。
  const PRINT_MARK = 'data-pb-print';
  const PRINT_NOISE = '.links-for-figure,.download-link,button,.tableDownloadOption,#mathJaxToggle,#embedded-pdf-target,.off-screen';
  function printRoot() {
    const blocks = [...document.querySelectorAll('.pb-ja-block')];
    const article = document.querySelector('article');
    if (!blocks.length) return null;
    if (article && blocks.every(b => article.contains(b))) return article;
    let root = blocks[0].parentElement;
    while (root && !blocks.every(b => root.contains(b))) root = root.parentElement;
    return root;
  }
  function preparePrint() {
    const root = printRoot();
    if (!root || root === document.body) return;
    // 遅延読み込みの図を印刷前に読み込ませる。
    for (const img of document.querySelectorAll('img[loading=lazy]')) img.loading = 'eager';
    if (document.body.contains(root)) {
      for (let node = root; node !== document.body; node = node.parentElement) {
        node.setAttribute(PRINT_MARK, node === root ? 'root' : 'path');
        for (const sibling of node.parentElement.children) {
          if (sibling !== node && sibling !== control) sibling.setAttribute(PRINT_MARK, 'hide');
        }
      }
    }
    // 固定・追従表示のバーや他拡張の小窓（本文に重なるもの）を隠す。
    for (const el of document.querySelectorAll('body *, body ~ *')) {
      if (el.hasAttribute(PRINT_MARK) || el.closest(`[${PRINT_MARK}=hide]`)) continue;
      const position = getComputedStyle(el).position;
      if (position === 'fixed' || position === 'sticky') el.setAttribute(PRINT_MARK, 'hide');
    }
    for (const el of (root || document).querySelectorAll(PRINT_NOISE)) el.setAttribute(PRINT_MARK, 'hide');
    // 隠した要素（図のダウンロードリンクなど）に付けた訳文も隠す。
    for (const block of document.querySelectorAll('.pb-ja-block')) {
      const source = block.previousElementSibling;
      if (source?.closest(`[${PRINT_MARK}=hide]`)) block.setAttribute(PRINT_MARK, 'hide');
    }
    if (root) printHeader(root);
  }
  // 冒頭の書誌情報（ジャーナル・年・DOI／タイトル／著者）。citation_* メタタグを優先し、無ければ本文から拾う。
  const PRINT_DUPLICATE = '#author-group,.author-group,#banner,.Banner,.ltx_title_document,.ltx_authors,.ltx_dates';
  function metaAll(name) {
    return [...document.querySelectorAll(`meta[name="${name}"]`)].map(m => m.content.trim()).filter(Boolean);
  }
  function textOf(selector) {
    return document.querySelector(selector)?.textContent.replace(/\s+/g, ' ').trim() || '';
  }
  function bibliography() {
    const title = metaAll('citation_title')[0] || metaAll('dc.Title')[0] || textOf('h1 .title-text') || textOf('h1') || document.title.split(' - ')[0];
    let authors = metaAll('citation_author');
    if (!authors.length) authors = metaAll('dc.Creator').map(a => a.replace(/\s+/g, ' '));
    if (!authors.length) {
      authors = [...document.querySelectorAll('#author-group .react-xocs-alternative-link, .author-group .react-xocs-alternative-link')]
        .map(a => [a.querySelector('.given-name')?.textContent, a.querySelector('.surname')?.textContent].filter(Boolean).join(' ').trim())
        .filter(Boolean);
    }
    if (!authors.length) authors = [...document.querySelectorAll('.ltx_authors .ltx_personname')].map(a => a.firstChild?.textContent?.trim()).filter(Boolean);
    const journal = metaAll('citation_journal_title')[0] || textOf('#publication-title') || textOf('.publication-title-link')
      || (location.hostname === 'arxiv.org' ? 'arXiv' : '');
    const date = metaAll('citation_publication_date')[0] || metaAll('citation_date')[0] || metaAll('citation_online_date')[0] || metaAll('dc.Date')[0] || '';
    const year = (date.match(/\d{4}/) || [''])[0];
    const doi = metaAll('citation_doi')[0] || metaAll('dc.Identifier').find(v => /^10\.\d{4,}\//.test(v)) || (textOf('a.doi').match(/10\.\S+/) || [''])[0];
    const arxiv = metaAll('citation_arxiv_id')[0];
    return {title, authors, journal, year, id: doi ? `https://doi.org/${doi}` : arxiv ? `arXiv:${arxiv}` : ''};
  }
  function printHeader(root) {
    const info = bibliography();
    const head = document.createElement('header');
    head.id = 'pb-print-head';
    const line = (tag, cls, text) => { if (!text) return; const el = document.createElement(tag); el.className = cls; el.textContent = text; head.append(el); };
    line('div', 'pb-ph-meta', [info.journal, info.year, info.id].filter(Boolean).join('  ·  '));
    line('div', 'pb-ph-title', info.title);
    line('div', 'pb-ph-authors', info.authors.join(', '));
    root.prepend(head);
    // 本文側に残っている同じタイトル・著者欄は重複するので隠す。
    for (const el of root.querySelectorAll(PRINT_DUPLICATE)) if (!head.contains(el)) el.setAttribute(PRINT_MARK, 'hide');
    for (const h of root.querySelectorAll('h1')) if (!head.contains(h) && h.textContent.replace(/\s+/g, ' ').trim() === info.title) h.setAttribute(PRINT_MARK, 'hide');
  }
  function restorePrint() {
    document.getElementById('pb-print-head')?.remove();
    for (const el of document.querySelectorAll(`[${PRINT_MARK}]`)) el.removeAttribute(PRINT_MARK);
  }
  async function init() {
    const cfg = await message({type:'config'});
    if (!cfg.enabled) return;
    addEventListener('beforeprint', preparePrint);
    addEventListener('afterprint', restorePrint);
    document.documentElement.append(control);
    // T&F の図は遅延読み込みなので、印刷で空白にならないよう先に読み込ませる。
    if (location.hostname === 'www.tandfonline.com') for (const img of document.querySelectorAll('.figureView img[loading=lazy]')) img.loading = 'eager';
    if (!cfg.configured) { paused = true; pauseButton.textContent = '再開'; say('設定で翻訳APIを接続すると、自動で日本語訳を併記します。'); }
    const observer = new MutationObserver(changes => {
      let changed = false;
      for (const change of changes) {
        const target = change.target.nodeType === Node.TEXT_NODE ? change.target.parentElement : change.target;
        if (!target || target.closest('.pb-ja-block,#paper-bilingual-control,#pb-print-head')) continue;
        if (change.type === 'childList' && [...change.addedNodes, ...change.removedNodes].every(n => n.id === 'pb-print-head')) continue;
        for (let el = target; el; el = el.parentElement) {
          const item = records.get(el);
          if (item) { item.dirty = true; break; }
        }
        changed = true;
      }
      if (changed) schedule();
    });
    observer.observe(document.body,{childList:true,characterData:true,subtree:true});
    addEventListener('popstate',schedule);
    addEventListener('scroll',() => { if (!busy) schedule(); },{passive:true});
    if (!paused) { await message({type:'health'}); schedule(); }
  }
  init().catch(error => { if (!control.isConnected) document.documentElement.append(control); paused=true;pauseButton.textContent='再開';say(error.message); });
})();
