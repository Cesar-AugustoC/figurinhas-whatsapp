# Gerador de Figurinhas para WhatsApp

Página estática (funciona no GitHub Pages) que transforma vídeos, GIFs e imagens em figurinhas de WhatsApp: WebP 512×512, animada até 500 KB e no máximo 10 s, ou estática até 100 KB.

A conversão roda **no navegador** com [ffmpeg.wasm](https://github.com/ffmpegwasm/ffmpeg.wasm), sem servidor. Se a figurinha passar do limite, a página comprime de novo automaticamente (reduz a qualidade e o FPS).

## Como usar
1. **Arquivo:** envie um vídeo, GIF ou imagem. Funciona sempre.
2. **Link:** cole o link do Instagram, TikTok, X, YouTube etc.
   - **X/Twitter** funciona sem configurar nada (via API pública [FxTwitter](https://github.com/FixTweet/FxTwitter)).
   - **TikTok** também funciona direto (via API pública [tikwm](https://www.tikwm.com/)), inclusive links curtos `vm.tiktok.com`.
   - Links diretos de `.mp4` ou `.gif` (ex.: Giphy) também funcionam direto.
   - Instagram, YouTube e outros precisam de uma instância da API [cobalt](https://github.com/imputnet/cobalt), configurada no ⚙️ do rodapé. O navegador não consegue baixar direto dessas redes por causa do CORS.
3. Escolha o trecho e o enquadramento, gere, e baixe ou compartilhe.

## Publicar no GitHub Pages
Settings → Pages → *Deploy from a branch* → `main` / root.

## Hospedar a própria API cobalt (opcional)
A instância pública oficial não aceita chamadas de outros sites, então o melhor é hospedar a sua (Docker). Veja o guia em
<https://github.com/imputnet/cobalt/blob/main/docs/run-an-instance.md>. Deixe CORS liberado (o padrão) e coloque a URL da sua instância no ⚙️ da página.

## Estrutura
- `index.html`, `style.css`, `app.js`: a página.
- `vendor/ffmpeg/`: wrapper do ffmpeg.wasm 0.12.15 (MIT). O núcleo (~30 MB) vem do jsDelivr na primeira conversão e depois fica no cache.
