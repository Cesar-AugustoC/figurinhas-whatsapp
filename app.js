import { FFmpeg } from './vendor/ffmpeg/index.js';

// Núcleo do ffmpeg.wasm (~30 MB), baixado da CDN só na primeira conversão e depois fica no cache.
const CORE_BASE = 'https://cdn.jsdelivr.net/npm/@ffmpeg/core@0.12.10/dist/esm';

// Limites do WhatsApp para figurinhas
const SIZE = 512;
const MAX_ANIMATED = 500 * 1024;
const MAX_STATIC = 100 * 1024;
const MAX_SECONDS = 10;

const $ = (id) => document.getElementById(id);
const state = { blob: null, converted: null, kind: null, name: 'entrada' }; // kind: 'video' | 'gif' | 'image'
let ffmpeg = null;
let ffmpegLoading = null;
let resultUrl = null;

/* ---------------- Abas ---------------- */
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => {
      t.classList.toggle('active', t === tab);
      t.setAttribute('aria-selected', t === tab);
    });
    $('panel-link').hidden = tab.dataset.tab !== 'link';
    $('panel-file').hidden = tab.dataset.tab !== 'file';
  });
});

function setStatus(el, msg, isError = false) {
  el.textContent = msg;
  el.classList.toggle('error', isError);
}

/* ---------------- Configurações da API ---------------- */
const settings = {
  get url() { return localStorage.getItem('cobaltUrl') || ''; },
  get key() { return localStorage.getItem('cobaltKey') || ''; },
};

function refreshApiHint() {
  $('api-hint').innerHTML = settings.url
    ? `Extração via <code>${escapeHtml(new URL(settings.url).host)}</code>.`
    : 'Links do X, do TikTok e links diretos de .mp4/.gif funcionam sem configurar nada. Para Instagram e outros: <button type="button" class="link-btn" data-open-settings>configurar API</button>';
}
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
document.addEventListener('click', (e) => {
  if (e.target.closest('[data-open-settings], #open-settings')) openSettings();
});
function openSettings() {
  $('api-url').value = settings.url;
  $('api-key').value = settings.key;
  $('settings').showModal();
}
$('settings').addEventListener('close', () => {
  if ($('settings').returnValue !== 'save') return;
  const url = $('api-url').value.trim();
  if (url) localStorage.setItem('cobaltUrl', url.endsWith('/') ? url : url + '/');
  else localStorage.removeItem('cobaltUrl');
  const key = $('api-key').value.trim();
  if (key) localStorage.setItem('cobaltKey', key);
  else localStorage.removeItem('cobaltKey');
  refreshApiHint();
});
refreshApiHint();

/* ---------------- Origem: link ---------------- */
const DIRECT_MEDIA = /\.(mp4|webm|mov|m4v|gif|webp|png|jpe?g)(\?|#|$)/i;

$('link-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const url = $('link-input').value.trim();
  const status = $('source-status');
  const btn = e.submitter || $('link-form').querySelector('button');
  $('picker').hidden = true;
  btn.disabled = true;
  try {
    const parsed = new URL(url);
    let media;
    if (DIRECT_MEDIA.test(parsed.pathname)) {
      setStatus(status, 'Baixando arquivo…');
      await loadFromUrl(url);
      return;
    } else if (X_STATUS.test(url)) {
      setStatus(status, 'Procurando o vídeo no post do X…');
      try {
        media = await xResolve(url);
      } catch (err) {
        if (!settings.url) throw err;
        media = await cobaltResolve(url); // plano B
      }
    } else if (TIKTOK.test(parsed.hostname)) {
      setStatus(status, 'Procurando o vídeo no TikTok…');
      try {
        media = await tiktokResolve(url);
      } catch (err) {
        if (!settings.url) throw err;
        media = await cobaltResolve(url); // plano B
      }
    } else if (settings.url) {
      setStatus(status, 'Procurando o vídeo no link…');
      media = await cobaltResolve(url);
    } else {
      throw new Error('Links do X e do TikTok funcionam direto. Para Instagram e outros, configure uma API cobalt (⚙️ no rodapé) ou baixe o vídeo e use a aba “Arquivo”.');
    }
    if (media.picker) {
      showPicker(media.picker);
      setStatus(status, 'Esse post tem várias mídias. Escolha uma:');
      return;
    }
    setStatus(status, 'Baixando vídeo…');
    await loadFromUrl(media.url, media.filename);
  } catch (err) {
    console.error(err);
    setStatus(status, err.message || String(err), true);
  } finally {
    btn.disabled = false;
  }
});

/* X / Twitter: sem configuração, via API pública FxTwitter (CORS liberado).
   O servidor de vídeos do X (video.twimg.com) também libera download pelo navegador. */
const X_STATUS = /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter|fxtwitter|vxtwitter|fixupx)\.com\/(\w+)\/status(?:es)?\/(\d+)/i;

function pickMp4(item) {
  const list = (item.formats || []).filter((f) => f.container === 'mp4' && f.url)
    .concat((item.variants || []).filter((v) => v.content_type === 'video/mp4' && v.url))
    .sort((a, b) => (a.bitrate || 0) - (b.bitrate || 0));
  if (!list.length) return item.url;
  // A figurinha tem 512 px: a melhor versão até ~2,5 Mbps já sobra e baixa mais rápido.
  const ok = list.filter((f) => (f.bitrate || 0) <= 2_500_000);
  return (ok.length ? ok[ok.length - 1] : list[0]).url;
}

async function xResolve(url) {
  const [, user, id] = url.match(X_STATUS);
  let res;
  try {
    res = await fetch(`https://api.fxtwitter.com/${user}/status/${id}`, { referrerPolicy: 'no-referrer' });
  } catch {
    throw new Error('Não consegui consultar o post do X agora. Tente de novo em instantes.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.tweet) {
    throw new Error(res.status === 404 ? 'Post do X não encontrado (apagado, privado ou com restrição de idade).' : `O X não respondeu (HTTP ${res.status}).`);
  }
  const items = (data.tweet.media?.all || []).map((m) => ({
    type: m.type,
    url: m.type === 'photo' ? m.url : pickMp4(m),
    thumb: m.thumbnail_url || (m.type === 'photo' ? m.url : undefined),
  })).filter((m) => m.url);
  if (!items.length) throw new Error('Esse post do X não tem vídeo, GIF nem imagem.');
  const name = `x_${user}_${id}`;
  if (items.length === 1) {
    return { url: items[0].url, filename: `${name}.${items[0].type === 'photo' ? 'jpg' : 'mp4'}` };
  }
  return { picker: items };
}

/* TikTok: sem configuração, via API pública tikwm (CORS liberado).
   A CDN de vídeos do TikTok também libera download pelo navegador. */
const TIKTOK = /(^|\.)tiktok\.com$/i;

async function tiktokResolve(url) {
  let res;
  try {
    res = await fetch(`https://www.tikwm.com/api/?url=${encodeURIComponent(url)}&hd=1`, { referrerPolicy: 'no-referrer' });
  } catch {
    throw new Error('Não consegui consultar o TikTok agora. Tente de novo em instantes.');
  }
  const data = await res.json().catch(() => null);
  if (!data) throw new Error('O serviço do TikTok está ocupado. Espere alguns segundos e tente de novo.');
  if (data.code !== 0 || !data.data) {
    throw new Error(/limit/i.test(data.msg || '') ? 'Muitos pedidos seguidos ao TikTok. Espere alguns segundos.' : 'Não encontrei esse vídeo do TikTok (apagado, privado ou link errado).');
  }
  const d = data.data;
  const name = `tiktok_${d.id}`;
  if (d.images?.length) { // post de fotos (carrossel)
    if (d.images.length === 1) return { url: d.images[0], filename: `${name}.jpg` };
    return { picker: d.images.map((u) => ({ type: 'photo', url: u, thumb: u })) };
  }
  const video = d.hdplay || d.play;
  if (!video) throw new Error('Esse post do TikTok não tem vídeo.');
  return { url: video, filename: `${name}.mp4` };
}

async function cobaltResolve(url) {
  const headers = { Accept: 'application/json', 'Content-Type': 'application/json' };
  if (settings.key) headers.Authorization = `Api-Key ${settings.key}`;
  let res;
  try {
    res = await fetch(settings.url, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        url,
        videoQuality: '720',
        downloadMode: 'auto',
        convertGif: false, // GIFs do X vêm como mp4, que é bem menor
        alwaysProxy: true, // garante que o arquivo passe pela API (com CORS liberado)
      }),
    });
  } catch {
    throw new Error('Não consegui falar com a API cobalt. Confira a URL nas configurações.');
  }
  const data = await res.json().catch(() => ({}));
  if (data.status === 'tunnel' || data.status === 'redirect') return { url: data.url, filename: data.filename };
  if (data.status === 'picker') {
    const items = (data.picker || []).filter((p) => p.url);
    if (items.length === 1) return { url: items[0].url };
    return { picker: items };
  }
  const code = data.error?.code || `HTTP ${res.status}`;
  const friendly = {
    'error.api.auth.key.missing': 'Essa instância cobalt exige chave de API.',
    'error.api.auth.key.invalid': 'Chave de API inválida.',
    'error.api.auth.jwt.missing': 'Essa instância cobalt exige verificação (Turnstile) e não aceita sites de terceiros. Use uma instância própria.',
    'error.api.link.unsupported': 'Esse site não é suportado pela API.',
    'error.api.content.post.private': 'O post é privado.',
    'error.api.content.video.unavailable': 'Vídeo indisponível.',
    'error.api.fetch.empty': 'Não encontrei vídeo nesse link.',
  }[code];
  throw new Error(friendly || `A API recusou o link (${code}).`);
}

function showPicker(items) {
  const box = $('picker');
  box.innerHTML = '';
  items.forEach((item, i) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.title = `${item.type || 'mídia'} ${i + 1}`;
    if (item.thumb) {
      const img = document.createElement('img');
      img.src = item.thumb;
      img.alt = b.title;
      img.referrerPolicy = 'no-referrer';
      b.append(img);
    } else {
      b.textContent = `${i + 1} · ${item.type || 'mídia'}`;
    }
    b.addEventListener('click', async () => {
      box.hidden = true;
      setStatus($('source-status'), 'Baixando…');
      try {
        await loadFromUrl(item.url);
      } catch (err) {
        setStatus($('source-status'), err.message, true);
      }
    });
    box.append(b);
  });
  box.hidden = false;
}

async function loadFromUrl(url, filename) {
  let res;
  try {
    // Sem Referer: o servidor de vídeos do X (e outros CDNs) recusa pedidos vindos de outros sites.
    res = await fetch(url, { referrerPolicy: 'no-referrer' });
  } catch {
    throw new Error('O site bloqueou o download pelo navegador (CORS). Baixe o arquivo e use a aba “Arquivo”.');
  }
  if (!res.ok) throw new Error(`Falha ao baixar (HTTP ${res.status}).`);
  const blob = await res.blob();
  const name = filename || decodeURIComponent(new URL(url).pathname.split('/').pop() || 'video');
  await setSource(blob, name);
}

/* ---------------- Origem: arquivo ---------------- */
$('file-input').addEventListener('change', (e) => {
  const f = e.target.files[0];
  if (f) setSource(f, f.name);
});
const drop = $('drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
drop.addEventListener('drop', (e) => {
  e.preventDefault();
  const f = e.dataTransfer.files[0];
  if (f) setSource(f, f.name);
});

/* ---------------- Colar (Ctrl+V): imagem ou link ---------------- */
document.addEventListener('paste', (e) => {
  const file = [...(e.clipboardData?.files || [])].find((f) => /^(image|video)\//.test(f.type));
  if (file) {
    e.preventDefault();
    setSource(file, file.name || `colado.${file.type.split('/')[1] || 'png'}`);
    return;
  }
  const text = e.clipboardData?.getData('text')?.trim();
  if (text && /^https?:\/\//.test(text) && e.target !== $('link-input') && !e.target.closest('dialog')) {
    e.preventDefault();
    document.querySelector('[data-tab=link]').click();
    $('link-input').value = text;
    $('link-form').requestSubmit();
  }
});

/* ---------------- Fonte carregada ---------------- */
function detectKind(blob, name) {
  const t = blob.type || '';
  if (t === 'image/gif' || /\.gif$/i.test(name)) return 'gif';
  if (t.startsWith('image/') || /\.(png|jpe?g|webp|avif|bmp|svg|ico|tiff?)$/i.test(name)) return 'image';
  return 'video';
}

// O ffmpeg.wasm não lê todo formato de imagem (AVIF, SVG, WebP animado…). O navegador lê:
// decodificamos aqui e entregamos um PNG ao conversor.
async function imageToPng(blob) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let w = img.naturalWidth || 512, h = img.naturalHeight || 512;
    const k = Math.min(1, 2048 / Math.max(w, h));
    w = Math.round(w * k); h = Math.round(h * k);
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    return await new Promise((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error('Não consegui ler essa imagem.'))), 'image/png'));
  } catch {
    throw new Error('Não consegui ler essa imagem. Tente PNG ou JPG.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function setSource(blob, name) {
  const kind = detectKind(blob, name);
  if (kind === 'image') {
    try {
      state.converted = await imageToPng(blob);
    } catch (err) {
      setStatus($('source-status'), err.message, true);
      return;
    }
  } else {
    state.converted = null;
  }
  state.blob = blob;
  state.name = name;
  state.kind = kind;
  const url = URL.createObjectURL(blob);
  const video = $('src-video');
  const img = $('src-image');
  video.hidden = state.kind !== 'video';
  img.hidden = state.kind === 'video';
  $('time-controls').hidden = state.kind === 'image';
  $('use-current').hidden = state.kind !== 'video';
  if (state.kind === 'video') {
    video.src = url;
    video.play().catch(() => {});
    video.onloadedmetadata = () => {
      $('duration').value = Math.min(5, Math.floor(video.duration * 2) / 2 || 5) || 5;
    };
  } else {
    video.removeAttribute('src');
    img.src = url;
  }
  $('start').value = 0;
  setStatus($('source-status'), `Carregado: ${name} (${formatKB(blob.size)})`);
  setStatus($('gen-status'), '');
  $('edit-card').hidden = false;
  $('result-card').hidden = true;
  $('edit-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  getFFmpeg().catch(() => {}); // já começa a baixar o conversor
}

$('use-current').addEventListener('click', () => {
  $('start').value = $('src-video').currentTime.toFixed(1);
});

/* ---------------- Conversão ---------------- */
async function toBlobURL(url, type) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Falha ao baixar ${url}`);
  return URL.createObjectURL(new Blob([await res.arrayBuffer()], { type }));
}

function getFFmpeg() {
  if (ffmpegLoading) return ffmpegLoading;
  ffmpegLoading = (async () => {
    const ff = new FFmpeg();
    await ff.load({
      coreURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.js`, 'text/javascript'),
      wasmURL: await toBlobURL(`${CORE_BASE}/ffmpeg-core.wasm`, 'application/wasm'),
    });
    ffmpeg = ff;
    return ff;
  })();
  ffmpegLoading.catch(() => { ffmpegLoading = null; });
  return ffmpegLoading;
}

function inputExt() {
  const m = state.name.match(/\.([a-z0-9]{2,5})$/i);
  if (m) return m[1].toLowerCase();
  const t = state.blob.type.split('/')[1];
  return t && t.length < 6 ? t : 'mp4';
}

function filters(fps, fit) {
  const frame = fit === 'cover'
    ? `scale=${SIZE}:${SIZE}:force_original_aspect_ratio=increase:flags=lanczos,crop=${SIZE}:${SIZE}`
    : `scale=${SIZE}:${SIZE}:force_original_aspect_ratio=decrease:flags=lanczos,format=rgba,pad=${SIZE}:${SIZE}:(ow-iw)/2:(oh-ih)/2:color=black@0`;
  return fps ? `fps=${fps},${frame}` : frame;
}

// Tentativas da melhor para a mais leve, até caber no limite de tamanho do WhatsApp.
const ANIMATED_STEPS = [
  { fps: 15, q: 75 }, { fps: 15, q: 55 }, { fps: 15, q: 40 },
  { fps: 12, q: 30 }, { fps: 10, q: 20 }, { fps: 8, q: 10 },
];
const STATIC_STEPS = [90, 75, 60, 40, 20];

$('generate').addEventListener('click', generate);

async function generate() {
  const btn = $('generate');
  const status = $('gen-status');
  const bar = $('bar');
  btn.disabled = true;
  $('progress').hidden = false;
  bar.style.width = '0%';
  try {
    setStatus(status, ffmpeg ? 'Preparando…' : 'Baixando o conversor (só na primeira vez, ~30 MB)…');
    const ff = await getFFmpeg();
    const src = state.converted || state.blob;
    const inName = state.converted ? 'in.png' : `in.${inputExt()}`;
    await ff.writeFile(inName, new Uint8Array(await src.arrayBuffer()));
    const fit = document.querySelector('input[name=fit]:checked').value;
    const isStatic = state.kind === 'image';
    const start = Math.max(0, parseFloat($('start').value) || 0);
    const dur = Math.min(MAX_SECONDS, Math.max(0.5, parseFloat($('duration').value) || 5));

    let out = null;
    let attempt = 0;
    const steps = isStatic ? STATIC_STEPS.map((q) => ({ q })) : ANIMATED_STEPS;
    const limit = isStatic ? MAX_STATIC : MAX_ANIMATED;

    const onLog = ({ message }) => {
      const m = message.match(/time=(\d+):(\d+):([\d.]+)/);
      if (!m || isStatic) return;
      const t = +m[1] * 3600 + +m[2] * 60 + +m[3];
      const frac = Math.min(1, t / dur);
      bar.style.width = `${((attempt + frac) / steps.length) * 100}%`;
    };
    ff.on('log', onLog);

    try {
      for (; attempt < steps.length; attempt++) {
        const { fps, q } = steps[attempt];
        setStatus(status, attempt === 0 ? 'Convertendo…' : `Ficou acima de ${formatKB(limit)}. Comprimindo mais (tentativa ${attempt + 1})…`);
        const args = isStatic
          ? ['-i', inName, '-vf', filters(null, fit), '-frames:v', '1', '-c:v', 'libwebp', '-q:v', String(q), '-y', 'out.webp']
          : ['-ss', String(start), '-t', String(dur), '-i', inName,
             '-vf', filters(fps, fit), '-an',
             '-c:v', 'libwebp', '-lossless', '0', '-q:v', String(q), '-compression_level', '4',
             '-loop', '0', '-y', 'out.webp'];
        const code = await ff.exec(args);
        if (code !== 0) throw new Error('O conversor falhou com esse arquivo. Tente outro formato ou outro trecho.');
        const data = await ff.readFile('out.webp');
        if (!data.length) throw new Error('Saiu vazio. Confira se o início não passou do fim do vídeo.');
        out = data;
        if (data.length <= limit) break;
        // Muito acima do limite? Pula direto para uma compressão mais forte.
        const skip = data.length > limit * 2.5 ? 2 : data.length > limit * 1.6 ? 1 : 0;
        attempt = Math.max(attempt, Math.min(attempt + skip, steps.length - 2));
      }
    } finally {
      ff.off('log', onLog);
      ff.deleteFile(inName).catch(() => {});
    }

    bar.style.width = '100%';
    const tooBig = out.length > (isStatic ? MAX_STATIC : MAX_ANIMATED);
    showResult(new Blob([out], { type: 'image/webp' }), isStatic, tooBig);
    setStatus(status, tooBig
      ? 'Mesmo na compressão máxima ficou acima do limite. Diminua a duração e gere de novo.'
      : '', tooBig);
  } catch (err) {
    console.error(err);
    setStatus(status, err.message || String(err), true);
  } finally {
    btn.disabled = false;
    setTimeout(() => { $('progress').hidden = true; }, 600);
  }
}

function showResult(blob, isStatic, tooBig) {
  if (resultUrl) URL.revokeObjectURL(resultUrl);
  resultUrl = URL.createObjectURL(blob);
  $('result').src = resultUrl;
  $('download').href = resultUrl;
  const base = state.name.replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '_').slice(0, 40) || 'figurinha';
  const fileName = `${base}.webp`;
  $('download').download = fileName;
  $('result-meta').textContent = `${SIZE}×${SIZE} · ${formatKB(blob.size)} · ${isStatic ? 'estática' : 'animada'}${tooBig ? ' · acima do limite' : ''}`;
  const file = new File([blob], fileName, { type: 'image/webp' });
  const shareBtn = $('share');
  shareBtn.hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
  shareBtn.onclick = () => navigator.share({ files: [file] }).catch(() => {});
  $('result-card').hidden = false;
  $('result-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function formatKB(n) {
  return n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;
}
