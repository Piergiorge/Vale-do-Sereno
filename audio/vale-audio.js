/* ============================================================================
   VALE DO SERENO · áudio compartilhado
   ----------------------------------------------------------------------------
   Um motor de som só para todos os jogos, com a biblioteca de trilhas que antes
   estava espalhada dentro de cada um. Nada aqui é arquivo de áudio: toda música
   é gerada por código com a Web Audio API.

   O mesmo arquivo serve de duas formas:
     - carregado no HTML:  uma tag script apontando para ../audio/vale-audio.js
     - embutido no jogo:   o conteúdo colado entre os marcadores VALE-AUDIO
   A guarda abaixo faz com que a segunda cópia não sobrescreva a primeira.

   Uso num jogo:
     const Sound = VALE_AUDIO.criar({ jogo: 'genoblocos', trilhas: ['blocos', ...] });
     Sound.ensure();                    // depois do primeiro clique do usuário
     Sound.tone(440, .1);               // efeitos
     Sound.music(true);                 // toca a trilha escolhida
     Sound.music(null);                 // silencia a trilha (efeitos continuam)
     Sound.ritmo(0.7);                  // 0..1, intensidade; trilhas usam como quiserem
     Sound.seletor({ ancora: elemento }); // botão de música com a lista
   ========================================================================== */
window.VALE_AUDIO = window.VALE_AUDIO || (function () {
  'use strict';

  const midi = n => 440 * Math.pow(2, (n - 69) / 12);
  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

  // ==========================================================================
  //  Motor
  // ==========================================================================
  function criar(cfg) {
    cfg = cfg || {};
    const JOGO = cfg.jogo || 'vale';
    const CHAVE_MUDO = cfg.chaveMudo || (JOGO + '-mudo');
    const CHAVE_MUS = cfg.chaveMusica || (JOGO + '-musica');
    const VOL_MESTRE = cfg.volume == null ? 0.5 : cfg.volume;
    const VOL_MUSICA = cfg.volumeMusica == null ? 0.16 : cfg.volumeMusica;
    const PRE = !!cfg.preRender;              // grava o ciclo uma vez e repete (leve no celular)
    // trilha -> arquivo de áudio gravado. Por padrão procura em audio/musicas/<id>.mp3;
    // se o arquivo não existir (ou a página estiver aberta direto do disco), a trilha é sintetizada.
    const PASTA = cfg.pastaMusicas !== undefined ? cfg.pastaMusicas : '../audio/musicas/';
    const GRAVADAS = ['arena', 'casas', 'clareira', 'feira', 'forquilha', 'geracoes', 'instituto', 'intron', 'mar', 'molde', 'okazaki', 'orbita', 'plantao', 'plantio', 'porto', 'rio', 'telomero'];
    const ARQUIVOS = cfg.arquivos || (PASTA ? Object.fromEntries(GRAVADAS.map(i => [i, PASTA + i + '.mp3'])) : {});

    const LIMITE_PRE = cfg.limitePreRender == null ? 60 : cfg.limitePreRender;  // segundos

    let ac = null, master = null, musicBus = null, sfxBus = null, muted = false;
    let vozes = 0, janelaVoz = 0;
    // muitos efeitos ao mesmo tempo somavam e estouravam a saída
    function podeTocar() {
      const agora = ac.currentTime;
      if (agora - janelaVoz > .05) { janelaVoz = agora; vozes = 0; }
      return ++vozes <= 7;
    }
    let timer = null, step = 0, nextTime = 0, song = null, tocando = false, ritmo = 0;
    let loopSrc = null, loopGain = null, loopId = null, preparando = false;
    let molhado = null, conv = null;

    try { muted = localStorage.getItem(CHAVE_MUDO) === '1'; } catch (e) {}

    // lista de trilhas que este jogo oferece, na ordem em que aparecem
    const idsOferecidos = (cfg.trilhas && cfg.trilhas.length) ? cfg.trilhas : TRILHAS.map(t => t.id);
    const oferecidas = () => idsOferecidos.map(id => TRILHAS.find(t => t.id === id)).filter(Boolean);

    const AUTO = typeof cfg.auto === 'function' ? cfg.auto : null;
    let escolhida = AUTO ? 'auto' : idsOferecidos[0];
    try { const g = localStorage.getItem(CHAVE_MUS); if (g && (g === 'auto' ? !!AUTO : idsOferecidos.indexOf(g) >= 0)) escolhida = g; } catch (e) {}

    function ensure() {
      try {
        if (!ac) {
          const AC = window.AudioContext || window.webkitAudioContext;
          if (!cfg.contexto && !AC) return null;
          ac = cfg.contexto || new AC();
          master = ac.createGain(); master.gain.value = muted ? 0 : VOL_MESTRE;
          const lim = ac.createDynamicsCompressor();
          lim.threshold.value = -8; lim.knee.value = 3; lim.ratio.value = 14; lim.attack.value = .003; lim.release.value = .18;
          master.connect(lim); lim.connect(ac.destination);
          sfxBus = ac.createGain(); sfxBus.gain.value = .85;
          const scomp = ac.createDynamicsCompressor();
          scomp.threshold.value = -18; scomp.knee.value = 6; scomp.ratio.value = 8; scomp.attack.value = .002; scomp.release.value = .12;
          sfxBus.connect(scomp); scomp.connect(master);
          musicBus = ac.createGain(); musicBus.gain.value = VOL_MUSICA; musicBus.connect(master);
          molhado = ac.createGain(); molhado.gain.value = 0; molhado.connect(master);
        }
        if (!cfg.contexto && ac.state === 'suspended') ac.resume();
      } catch (e) { ac = null; }
      return ac;
    }

    // reverberação: só é montada quando uma trilha pede
    function reverbEm(quanto) {
      if (!ac || !molhado) return;
      if (quanto > 0 && !conv) {
        const secs = 3.2, len = Math.floor(ac.sampleRate * secs), buf = ac.createBuffer(2, len, ac.sampleRate);
        for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.4); }
        conv = ac.createConvolver(); conv.buffer = buf; conv.connect(molhado);
      }
      molhado.gain.value = quanto * VOL_MUSICA;
      if (conv) { try { musicBus.disconnect(conv); } catch (e) {} if (quanto > 0) musicBus.connect(conv); }
    }

    // ---------------------------------------------------------------- efeitos
    function tone(freq, dur, o) {
      o = o || {};
      if (!ac || muted || !podeTocar()) return;
      const t = ac.currentTime + (o.delay || 0), vol = o.vol == null ? 0.25 : o.vol;
      const osc = ac.createOscillator(), g = ac.createGain();
      osc.type = o.type || 'square';
      osc.frequency.setValueAtTime(freq, t);
      if (o.slide) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq * o.slide), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol, t + (o.attack || 0.005));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g); g.connect(sfxBus || master);
      osc.start(t); osc.stop(t + dur + 0.03);
    }

    function noise(dur, o) {
      o = o || {};
      if (!ac || muted || !podeTocar()) return;
      const t = ac.currentTime + (o.delay || 0);
      const len = Math.max(1, Math.ceil(ac.sampleRate * dur));
      const buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
      const src = ac.createBufferSource(); src.buffer = buf;
      const f = ac.createBiquadFilter();
      f.type = o.filter || 'bandpass';
      f.frequency.setValueAtTime(o.freq || 1200, t); f.Q.value = o.q || 1;
      if (o.sweep) f.frequency.exponentialRampToValueAtTime(o.sweep, t + dur);
      const g = ac.createGain();
      g.gain.setValueAtTime(o.vol == null ? 0.25 : o.vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      src.connect(f); f.connect(g); g.connect(sfxBus || master);
      src.start(t); src.stop(t + dur + 0.03);
    }

    const arp = (notes, gap, o) => {
      o = o || {};
      notes.forEach((n, i) => tone(midi(n), o.dur || 0.14, Object.assign({}, o, { delay: (o.delay || 0) + i * gap })));
    };

    // nota simples da trilha, como nos jogos antigos
    function note(freq, time, dur, type, vol) {
      if (!ac) return;
      const osc = ac.createOscillator(), g = ac.createGain();
      osc.type = type || 'triangle'; osc.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, time);
      g.gain.linearRampToValueAtTime(vol == null ? 0.5 : vol, time + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, time + dur);
      osc.connect(g); g.connect(musicBus);
      osc.start(time); osc.stop(time + dur + 0.03);
    }

    // voz completa: envelope, filtro, detune, vibrato, formante, pan
    function voice(freq, t, dur, o) {
      o = o || {};
      if (!ac) return;
      const wave = o.wave || o.w || 'sine';
      const det = o.det || [0];
      const a = o.a == null ? 0.01 : o.a;
      const r = o.r == null ? 0.12 : o.r;
      const vol = (o.vol == null ? 0.1 : o.vol) / Math.max(1, det.length);
      let destino = musicBus;
      if (o.pan && ac.createStereoPanner) {
        const p = ac.createStereoPanner(); p.pan.value = clamp(o.pan, -1, 1); p.connect(musicBus); destino = p;
      }
      let filtro = null;
      if (o.lp || o.hp || o.formant) {
        filtro = ac.createBiquadFilter();
        filtro.type = o.formant ? 'bandpass' : (o.hp ? 'highpass' : 'lowpass');
        filtro.frequency.value = o.formant || o.hp || o.lp;
        filtro.Q.value = o.formant ? 1.4 : (o.q || 0.8);
        filtro.connect(destino); destino = filtro;
      }
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.linearRampToValueAtTime(vol, t + a);
      if (o.decay) g.gain.exponentialRampToValueAtTime(Math.max(0.0001, vol * 0.25), t + a + o.decay);
      g.gain.setTargetAtTime(0.0001, t + dur, Math.max(0.01, r / 3));
      g.connect(destino);
      const fim = t + dur + r + 0.05;
      det.forEach(c => {
        const osc = ac.createOscillator();
        osc.type = wave; osc.frequency.value = freq; osc.detune.value = c;
        if (o.drop) osc.frequency.exponentialRampToValueAtTime(Math.max(20, freq / o.drop), t + dur + 0.1);
        if (o.vib) {
          const lfo = ac.createOscillator(), lg = ac.createGain();
          lfo.frequency.value = o.vib[0]; lg.gain.value = o.vib[1];
          lfo.connect(lg); lg.connect(osc.frequency);
          lfo.start(t + (o.vd || 0)); lfo.stop(fim);
        }
        osc.connect(g); osc.start(t); osc.stop(fim);
      });
    }

    // kit de instrumentos, montado sobre voice
    const INST = {
      harp: (f, t, d, v, pan) => { v = v == null ? .16 : v; pan = pan == null ? -.25 : pan;
        voice(f, t, d, { wave: 'triangle', a: .004, decay: 1.6, r: .4, vol: v, lp: 5000, pan });
        voice(f * 2, t, d, { wave: 'sine', a: .003, decay: .5, r: .2, vol: v * .25, pan }); },
      strings: (f, t, d, v, pan) => voice(f, t, d, { wave: 'sawtooth', det: [-7, 0, 6], a: .45, r: .9, vol: v == null ? .05 : v, lp: 2600, vib: [5, 4], pan: pan || 0 }),
      choir: (f, t, d, v, pan) => voice(f, t, d, { wave: 'sawtooth', det: [-9, 0, 8], a: .32, r: .8, vol: v == null ? .045 : v, lp: 2200, formant: 820, vib: [5.2, 7], pan: pan || 0 }),
      flute: (f, t, d, v, pan) => { v = v == null ? .13 : v;
        voice(f, t, d, { wave: 'sine', a: .07, r: .35, vol: v, vib: [5, 9], pan: pan == null ? .2 : pan });
        voice(f * 2, t, d, { wave: 'sine', a: .1, r: .3, vol: v * .12, pan: pan == null ? .2 : pan }); },
      horn: (f, t, d, v, pan) => voice(f, t, d, { wave: 'sawtooth', det: [-4, 4], a: .09, r: .45, vol: v == null ? .06 : v, lp: 1100, vib: [4.5, 5], pan: pan == null ? .1 : pan }),
      bass: (f, t, d, v) => voice(f, t, d, { wave: 'triangle', a: .05, r: .6, vol: v == null ? .1 : v, lp: 500 }),
      viola: (f, t, v, pan) => voice(f, t, .3, { wave: 'triangle', det: [-9, 9], a: .004, decay: 1.1, r: .5, vol: v == null ? .07 : v, pan: pan || 0, lp: 2600 }),
      pad: (fs, t, d, v) => fs.forEach((f, i) => voice(f, t, d, { wave: 'triangle', det: [-5, 6], a: 1.4, r: 1.8, vol: v == null ? .018 : v, lp: 900, pan: i % 2 ? .35 : -.35 })),
      timp: (f, t, v) => { v = v == null ? .32 : v;
        voice(f, t, .05, { wave: 'sine', a: .003, decay: 1.1, r: .3, vol: v, drop: 1.5 });
        voice(f * 1.5, t, .05, { wave: 'sine', a: .003, decay: .4, r: .1, vol: v * .25 }); },
      roll: (f, t, len, v) => { v = v == null ? .1 : v;
        for (let i = 0; i < len / .07; i++) voice(f, t + i * .07, .03, { wave: 'sine', a: .003, decay: .25, r: .05, vol: v * (0.3 + 0.7 * i * .07 / len), drop: 1.2 }); },
      arpejo: (f, t, d, v, pan) => voice(f, t, d, { wave: 'triangle', a: .006, decay: 1.4, r: .5, vol: v == null ? .085 : v, pan: pan || 0 }),
      lead: (f, t, d, v) => { v = v == null ? .11 : v;
        voice(f, t, d, { wave: 'sine', a: .07, r: .7, vol: v, vib: [4.6, 12], vd: .25 });
        voice(f * 2, t, d, { wave: 'sine', a: .09, r: .5, vol: v * .11 });
        voice(f, t, d, { wave: 'square', a: .05, r: .4, vol: v * .11, lp: 1300 }); },
      drop: (f, t, pan) => voice(f, t, .05, { wave: 'sine', a: .002, decay: .7, r: .3, vol: .045, pan: pan || 0 }),
      tick: (t, f, v) => {
        if (!ac) return;
        const len = Math.ceil(ac.sampleRate * .03), buf = ac.createBuffer(1, len, ac.sampleRate), d = buf.getChannelData(0);
        for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
        const src = ac.createBufferSource(); src.buffer = buf;
        const bp = ac.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = 6;
        const gn = ac.createGain(); gn.gain.value = v == null ? .05 : v;
        src.connect(bp); bp.connect(gn); gn.connect(musicBus); src.start(t); },
      chirp: (t, v) => { v = v == null ? .012 : v;
        const f0 = 2600 + Math.random() * 900;
        voice(f0, t, .035, { wave: 'sine', a: .004, r: .05, vol: v, drop: 0.6, pan: Math.random() * 1.2 - .6 }); }
    };

    // API que as trilhas recebem: tudo o que elas podem usar, e nada do jogo
    const A = { note, voice, I: INST, INST, midi, get ritmo() { return ritmo; } };

    // ------------------------------------------------------------- sequência
    function bpmDe(s) { return typeof s.bpm === 'function' ? s.bpm(A) : s.bpm; }

    function schedule() {
      if (!ac || !song || !tocando) return;
      const stepDur = 60 / bpmDe(song) / 2;
      if (nextTime < ac.currentTime - 0.5) nextTime = ac.currentTime + 0.05;  // aba voltou do segundo plano
      while (nextTime < ac.currentTime + 0.15) {
        if (!muted && !loopSrc) { try { song.play(step, nextTime, stepDur, A); } catch (e) {} }
        step++; nextTime += stepDur;
      }
    }

    // music(true) toca a trilha escolhida; music('id') troca e toca; music(null) para
    function paraLoop() {
      if (loopSrc) { try { loopSrc.stop(); } catch (e) {} loopSrc.disconnect(); loopSrc = null; }
      if (loopGain) { loopGain.disconnect(); loopGain = null; }
      loopId = null;
    }

    // renderiza um ciclo inteiro da trilha num contexto offline e devolve o buffer
    async function gravaCiclo(tr, sr) {
      const bpm = bpmDe(tr), d = 60 / bpm / 2, passos = tr.ciclo || 32, dur = passos * d;
      const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!OAC || dur > LIMITE_PRE) return null;
      const oc = new OAC(2, Math.ceil((dur + 4) * sr), sr);
      const antesAc = ac, antesBus = musicBus;
      ac = oc; musicBus = oc.createGain(); musicBus.gain.value = 1; musicBus.connect(oc.destination);
      try { for (let i = 0; i < passos; i++) tr.play(i, 0.02 + i * d, d, A); }
      catch (e) { ac = antesAc; musicBus = antesBus; return null; }
      ac = antesAc; musicBus = antesBus;
      const buf = await oc.startRendering();
      const n = Math.round(dur * sr);
      // o que vazou para depois do ciclo volta para o começo, para o loop não ter emenda
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const x = buf.getChannelData(c);
        for (let i = n; i < x.length; i++) x[i - n] += x[i];
      }
      return { buf, n };
    }

    // o arquivo gravado é exatamente um ciclo da trilha: o loop é o arquivo inteiro
    async function carregaArquivo(url, tr) {
      if (location.protocol === 'file:') throw new Error('arquivo solto: sem fetch');
      const res = await fetch(url); if (!res.ok) throw new Error('sem arquivo');
      const ab = await res.arrayBuffer();
      const buf = await new Promise((ok, no) => ac.decodeAudioData(ab, ok, no));
      const d = 60 / bpmDe(tr) / 2, esperado = Math.round((tr.ciclo || 32) * d * buf.sampleRate);
      return { buf, n: Math.min(buf.length, esperado || buf.length), start: 0 };
    }

    function tocaBuffer(r) {
      paraLoop();
      // os mp3 são masterizados com folga (pico ~-5 dBFS), então sobem um pouco aqui
      loopGain = ac.createGain(); loopGain.gain.value = 1.35; loopGain.connect(musicBus);
      loopSrc = ac.createBufferSource(); loopSrc.buffer = r.buf; loopSrc.loop = true;
      loopSrc.loopStart = r.start || 0;
      loopSrc.loopEnd = (r.start || 0) + r.n / r.buf.sampleRate;
      loopSrc.connect(loopGain); loopSrc.start(0, r.start || 0);
    }

    async function preparaLoop(tr) {
      if (preparando || loopId === tr.id) return;
      preparando = true;
      let r = null;
      try { if (ARQUIVOS[tr.id]) r = await carregaArquivo(ARQUIVOS[tr.id], tr); } catch (e) { r = null; }
      if (!r && PRE && typeof tr.bpm !== 'function') { try { r = await gravaCiclo(tr, 22050); } catch (e) { r = null; } }
      preparando = false;
      if (!r || song !== tr || !tocando) return;
      tocaBuffer(r); loopId = tr.id;
    }

    function music(qual) {
      ensure();
      if (qual === null || qual === false) { paraLoop(); tocando = false; song = null; return; }
      let alvo;
      if (typeof qual === 'string') escolhida = qual;
      if (qual && typeof qual === 'object' && qual.play) { alvo = qual; }
      else { const id = (escolhida === 'auto' && AUTO) ? AUTO() : escolhida; alvo = TRILHAS.find(t => t.id === id) || null; }
      // se a mesma trilha já está tocando, não recomeça: jogos que chamam music(true)
      // a cada clique faziam a música voltar ao início o tempo todo
      if (tocando && song && alvo && song.id && song.id === alvo.id) return;
      paraLoop();
      song = alvo;
      if (!song || !ac) { tocando = false; return; }
      reverbEm(song.reverb || 0);
      tocando = true; step = 0; nextTime = ac.currentTime + 0.08;
      if (!timer) timer = setInterval(schedule, 50);
      if (song.id && (ARQUIVOS[song.id] || (PRE && typeof song.bpm !== 'function'))) preparaLoop(song);
    }

    function trocar(id) {
      if (id !== 'auto' && !TRILHAS.some(t => t.id === id)) return;
      escolhida = id;
      try { localStorage.setItem(CHAVE_MUS, id); } catch (e) {}
      if (tocando) music(true);
      atualizaBotao();
    }

    function toggle() {
      muted = !muted;
      try { localStorage.setItem(CHAVE_MUDO, muted ? '1' : '0'); } catch (e) {}
      if (master) master.gain.value = muted ? 0 : VOL_MESTRE;
      atualizaBotao();
      return muted;
    }

    // --------------------------------------------------------------- seletor
    let btnEl = null, listaEl = null;
    function nomeAtual() {
      if (escolhida === 'auto') return 'Automática';
      const t = TRILHAS.find(x => x.id === escolhida); return t ? t.nome : '—';
    }
    function atualizaBotao() { if (btnEl) btnEl.textContent = (muted ? '🔇 ' : '♪ ') + nomeAtual(); }

    function seletor(opt) {
      opt = opt || {};
      if (btnEl) return btnEl;
      if (!document.getElementById('vale-audio-css')) {
        const st = document.createElement('style');
        st.id = 'vale-audio-css';
        st.textContent = '.vale-mus{position:fixed;z-index:60;font:12px ui-monospace,monospace;color:#e8dfc8;' +
          'background:rgba(16,14,10,.82);border:1px solid #5a5446;padding:4px 9px;border-radius:4px;cursor:pointer;' +
          'max-width:46vw;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
          '.vale-mus:hover{color:#fff;border-color:#c8bfa8}' +
          '.vale-mus-lista{position:fixed;z-index:61;background:rgba(16,14,10,.96);border:1px solid #5a5446;' +
          'border-radius:4px;padding:4px;max-height:60vh;overflow:auto;min-width:190px;font:12px ui-monospace,monospace}' +
          '.vale-mus-lista button{display:block;width:100%;text-align:left;background:none;border:0;color:#e8dfc8;' +
          'padding:5px 8px;cursor:pointer;font:inherit;border-radius:3px}' +
          '.vale-mus-lista button:hover{background:#2e2a22}' +
          '.vale-mus-lista button.on{color:#f2c46d}' +
          '.vale-mus-lista small{display:block;color:#8d8678;padding:4px 8px 6px}';
        document.head.appendChild(st);
      }
      btnEl = document.createElement('button');
      btnEl.type = 'button';
      if (opt.ancora && opt.ancora.parentNode) {
        btnEl.className = opt.classe || opt.ancora.className || 'vale-mus';
        if (opt.classe === undefined && !opt.ancora.className) btnEl.classList.add('vale-mus');
        btnEl.style.position = 'static';
        opt.ancora.parentNode.insertBefore(btnEl, opt.antes === false ? opt.ancora.nextSibling : opt.ancora);
      } else {
        btnEl.className = 'vale-mus';
        btnEl.style.top = opt.top || '9px';
        if (opt.left) { btnEl.style.left = opt.left; }
        else {
          // desvia do botão de tela cheia, que também fica solto no canto de cima
          let dir = parseFloat(opt.right || '9') || 9;
          const fs = document.getElementById('fsBtn');
          if (fs && getComputedStyle(fs).position === 'fixed') {
            const r = fs.getBoundingClientRect();
            if (r.top < 60 && innerWidth - r.right < 60) dir += r.width + 8;
          }
          btnEl.style.right = dir + 'px';
        }
      }
      btnEl.title = 'Escolher a música';
      btnEl.addEventListener('click', e => { e.preventDefault(); e.stopPropagation(); abreLista(); });
      if (!btnEl.parentNode) document.body.appendChild(btnEl);
      atualizaBotao();
      return btnEl;
    }

    function abreLista() {
      ensure();
      if (listaEl) { listaEl.remove(); listaEl = null; return; }
      listaEl = document.createElement('div');
      listaEl.className = 'vale-mus-lista';
      const r = btnEl.getBoundingClientRect();
      listaEl.style.top = (r.bottom + 5) + 'px';
      listaEl.style.maxWidth = '92vw';
      listaEl.style.right = Math.max(6, window.innerWidth - r.right) + 'px';
      const mudo = document.createElement('button');
      mudo.textContent = muted ? 'Som ligado' : 'Silenciar tudo';
      mudo.addEventListener('click', () => { toggle(); if (!muted && !tocando) music(true); fecha(); });
      listaEl.appendChild(mudo);
      const sep = document.createElement('small'); sep.textContent = 'Trilha'; listaEl.appendChild(sep);
      if (AUTO) {
        const b = document.createElement('button');
        b.textContent = 'Automática (do jogo)';
        if (escolhida === 'auto') b.className = 'on';
        b.addEventListener('click', () => { trocar('auto'); if (!tocando) music(true); fecha(); });
        listaEl.appendChild(b);
      }
      oferecidas().forEach(t => {
        const b = document.createElement('button');
        b.textContent = t.nome;
        if (t.id === escolhida) b.className = 'on';
        b.addEventListener('click', () => { trocar(t.id); if (!tocando) music(true); fecha(); });
        listaEl.appendChild(b);
      });
      const off = document.createElement('button');
      off.textContent = 'Sem trilha';
      off.addEventListener('click', () => { music(null); fecha(); });
      listaEl.appendChild(off);
      document.body.appendChild(listaEl);
      setTimeout(() => document.addEventListener('click', foraDaLista), 0);
    }
    function fecha() { if (listaEl) { listaEl.remove(); listaEl = null; } document.removeEventListener('click', foraDaLista); }
    function foraDaLista(e) { if (listaEl && !listaEl.contains(e.target) && e.target !== btnEl) fecha(); }

    const api = {
      ensure, tone, noise, arp, note, voice, INST, music, toggle, trocar, seletor,
      get muted() { return muted; },
      set muted(v) { if (!!v !== muted) toggle(); },
      ritmo: v => { ritmo = clamp(v, 0, 1); },
      __interno: A,
      __cfg: cfg,
      trilha: () => escolhida,
      trilhas: () => oferecidas().map(t => ({ id: t.id, nome: t.nome })),
      tocando: () => tocando,
      midi
    };
    try { window.__valeSom = api; } catch (e) {}
    return api;
  }

  // ==========================================================================
  //  Biblioteca de trilhas
  //  Cada uma recebe (step, t, d, A) e só usa o que vem em A.
  // ==========================================================================
  const CHD = { D: [50, 54, 57], A6: [49, 52, 57], Bm: [47, 50, 54], G: [43, 47, 50], Em: [40, 43, 47], A: [45, 49, 52], C: [48, 52, 55], As: [45, 50, 52] };
  const VERSE = [[[0, 69, 2], [2, 66, 1], [3, 67, 1], [4, 69, 2]], [[0, 71, 3], [3, 69, 1], [4, 67, 2]], [[0, 66, 4], [4, 64, 1], [5, 66, 1]], [[0, 62, 6]],
    [[0, 69, 2], [2, 74, 2], [4, 73, 1], [5, 71, 1]], [[0, 71, 2], [2, 69, 2], [4, 67, 2]], [[0, 67, 1], [1, 66, 1], [2, 64, 2], [4, 66, 1], [5, 67, 1]], [[0, 64, 6]]];
  const CHORUS = [[[0, 74, 2], [2, 69, 1], [3, 74, 1], [4, 78, 2]], [[0, 76, 4], [4, 74, 1], [5, 72, 1]], [[0, 74, 3], [3, 71, 1], [4, 67, 2]], [[0, 69, 6]],
    [[0, 71, 2], [2, 74, 2], [4, 78, 2]], [[0, 79, 4], [4, 78, 1], [5, 76, 1]], [[0, 76, 2], [2, 73, 2], [4, 69, 1], [5, 73, 1]], [[0, 74, 6]],
    [[0, 78, 2], [2, 81, 2], [4, 78, 1], [5, 76, 1]], [[0, 76, 2], [2, 79, 2], [4, 76, 2]], [[0, 74, 2], [2, 71, 2], [4, 74, 2]], [[0, 78, 6]],
    [[0, 79, 2], [2, 78, 2], [4, 76, 2]], [[0, 76, 4], [4, 73, 1], [5, 74, 1]], [[0, 74, 6]], []];
  const HORN_C = [[[0, 66, 6]], [[0, 67, 6]], [[0, 69, 6]], [[0, 69, 3], [3, 73, 3]], [[0, 74, 6]], [[0, 71, 6]], [[0, 71, 3], [3, 67, 3]], [[0, 69, 6]]];
  const FORM = [];
  (function montaForm() {
    const add = (sec, chords, mel) => chords.forEach((c, i) => FORM.push({ sec, c, mel: mel ? mel[i] : null, i }));
    const VCH = ['D', 'A6', 'Bm', 'G', 'D', 'G', 'Em', 'A'];
    add('A', VCH, [[], [], [], [], [[0, 69, 2], [2, 74, 4]], [], [[0, 71, 2], [2, 67, 4]], []]);
    add('B', VCH, VERSE);
    add('C', ['Bm', 'G', 'D', 'A', 'Bm', 'G', 'Em', 'As'], HORN_C);
    add('D', ['D', 'C', 'G', 'D', 'Bm', 'G', 'A', 'D', 'D', 'C', 'G', 'Bm', 'G', 'A', 'D', 'D'], CHORUS);
    add('E', ['G', 'D', 'G', 'A', 'Bm', 'G', 'A', 'D'], [VERSE[0], VERSE[1], [[0, 71, 2], [2, 69, 4]], [[0, 69, 6]], [], [], [], []]);
  })();


  const LAU_A_CH = [[50, 53, 57, 62], [46, 50, 53, 58], [43, 50, 55, 58], [45, 52, 57, 61], [50, 53, 57, 62], [46, 50, 53, 57], [43, 50, 52, 58], [45, 52, 55, 61]];
  const LAU_B_CH = [[41, 48, 53, 57], [40, 48, 52, 55], [38, 50, 53, 57], [45, 48, 52, 57], [46, 50, 53, 58], [43, 50, 55, 58], [39, 51, 55, 58], [45, 52, 57, 61]];
  const LAU_A_BS = [38, 34, 31, 33, 38, 34, 31, 33], LAU_B_BS = [29, 28, 26, 33, 34, 31, 27, 33];
  const LAU_M1 = [[[0, 69, 3], [3, 65, 1], [4, 64, 2], [6, 62, 2]], [[0, 65, 4], [4, 62, 2], [6, 65, 2]], [[0, 67, 3], [3, 70, 1], [4, 69, 2], [6, 67, 2]], [[0, 64, 6], [6, 69, 2]],
    [[0, 74, 3], [3, 72, 1], [4, 69, 2], [6, 65, 2]], [[0, 69, 4], [4, 67, 2], [6, 65, 2]], [[0, 64, 3], [3, 67, 1], [4, 70, 4]], [[0, 69, 6], [6, 61, 2]]];
  const LAU_M2 = [[[0, 72, 3], [3, 69, 1], [4, 65, 4]], [[0, 67, 3], [3, 64, 1], [4, 72, 4]], [[0, 74, 4], [4, 77, 2], [6, 76, 2]], [[0, 72, 6], [6, 69, 2]],
    [[0, 70, 3], [3, 74, 1], [4, 77, 4]], [[0, 74, 3], [3, 70, 1], [4, 67, 4]], [[0, 67, 2], [2, 70, 2], [4, 75, 4]], [[0, 73, 4], [4, 76, 2], [6, 69, 2]]];
  const LAU_M1E = LAU_M1.slice(0, 7).concat([[[0, 69, 4], [4, 64, 2], [6, 61, 2]]]);
  const LAU_ORD = [1, 2, 3, 2];

  const RUN_CH = [[45, 52, 57, 60], [41, 48, 53, 57], [48, 55, 60, 64], [43, 50, 55, 59]];
  const RUN_MEL = [[76, 0, 74, 72, 0, 74, 76, 0], [77, 0, 76, 74, 0, 72, 74, 0], [76, 0, 79, 0, 76, 74, 72, 0], [74, 0, 71, 0, 67, 0, 71, 74]];

  const REG_CH = [[43, 55, 59, 62, 67], [38, 50, 54, 57, 62], [40, 52, 55, 59, 64], [36, 48, 52, 55, 60], [43, 55, 59, 62, 67], [35, 47, 50, 54, 59], [36, 48, 52, 55, 60], [38, 50, 54, 57, 62]];
  const REG_PAT = [[0, 1], [1, 3], [2, 2], [3, 4], [4, 1], [5, 3], [6, 2], [7, 4]];
  const REG_MEL = [null, null, null, null,
    [[0, 74, 2], [2, 71, 2], [4, 74, 2], [6, 76, 2]], [[0, 74, 4], [4, 69, 4]], [[0, 71, 2], [2, 72, 2], [4, 74, 2], [6, 71, 2]], [[0, 72, 6], [6, 74, 2]],
    [[0, 79, 3], [3, 76, 1], [4, 74, 4]], [[0, 71, 2], [2, 74, 2], [4, 78, 4]], [[0, 76, 2], [2, 74, 2], [4, 72, 2], [6, 71, 2]], [[0, 69, 6], [6, 71, 2]],
    [[0, 74, 3], [3, 76, 1], [4, 79, 4]], [[0, 78, 3], [3, 76, 1], [4, 74, 4]], [[0, 72, 2], [2, 71, 2], [4, 69, 4]], [[0, 67, 8]]];

  // trilha curta de quatro acordes, padrão de vários jogos
  const simples = (bpm, CH, cfg) => ({ bpm, play(step, t, d, A) {
    const bar = Math.floor(step / 8) % CH.length, s = step % 8, ch = CH[bar];
    cfg(step, t, d, A, ch, s, bar);
  } });

  const TRILHAS = [
    { id: 'blocos', ciclo: 32, nome: 'Divisão', origem: 'GenoBlocos',
      bpm: A => 112 + Math.round(A.ritmo * 75),
      play(step, t, d, A) {
        const CH = [[57, 60, 64], [53, 57, 60], [48, 52, 55], [52, 56, 59]];
        const bar = Math.floor(step / 8) % 4, s = step % 8, ch = CH[bar];
        A.note(A.midi(ch[0] - 12 + (s % 2 ? 12 : 0)), t, d * 0.9, 'triangle', 0.55);
        if (s % 2 === 0) A.note(A.midi(ch[[0, 1, 2, 1][s / 2]] + 12), t, d * 1.4, 'square', 0.14);
      } },

    { id: 'instituto', nome: 'Instituto', origem: 'Laudo', bpm: 60, ciclo: 256, reverb: .34,
      play(st, t, d, A) {
        const I = A.I, bar = Math.floor(st / 8) % 32, s = st % 8, sec = Math.floor(bar / 8), b = bar % 8;
        const CH = sec === 2 ? LAU_B_CH : LAU_A_CH, ch = CH[b], bs = (sec === 2 ? LAU_B_BS : LAU_A_BS)[b];
        if (s === 0) I.bass(A.midi(bs), t, d * 7, .2);
        if (s % 2 === 0) I.arpejo(A.midi(ch[LAU_ORD[(s / 2) % 4]] + 12), t, d * 2.5, .08, (s / 2) % 2 ? .25 : -.25);
        if (s === 7 && b % 2) I.arpejo(A.midi(ch[3] + 24), t, d * 2, .03, .4);
        if (s === 0 && sec >= 1) I.pad(ch.slice(1).map(A.midi), t, d * 8, .022);
        const mel = sec === 1 ? LAU_M1 : sec === 2 ? LAU_M2 : sec === 3 ? LAU_M1E : null;
        if (mel) for (const x of mel[b]) if (x[0] === s) I.lead(A.midi(x[1]), t, d * x[2] * .92);
        if (sec === 2 && (s === 0 || s === 4)) I.tick(t, s ? 2300 : 3100, .05);
        if ((sec === 0 || sec === 3) && ((b * 8 + s) * 7) % 13 === 3) I.drop(A.midi(ch[(b + s) % 4] + 24), t, ((b + s) % 3 - 1) * .5);
      } },

    { id: 'mar', ciclo: 288, nome: 'Além do Mar', origem: 'Fundadores', bpm: 78,
      play(step, t, d, A) {
        if (step % 6) return;
        const I = A.I, bar = FORM[Math.floor(step / 6) % FORM.length], ch = CHD[bar.c], sec = bar.sec, B = d * 6;
        const big = sec === 'D', mid = sec === 'C';
        const hv = big ? .1 : sec === 'A' || sec === 'E' ? .15 : .12;
        const arpn = [ch[0] + 12, ch[2] + 12, ch[0] + 24, ch[1] + 24, ch[2] + 24, ch[1] + 24];
        arpn.forEach((n, i) => I.harp(A.midi(n), t + i * d, d * 2, hv * (i === 0 ? 1.15 : 1), i % 2 ? -.35 : -.15));
        const sv = sec === 'A' || sec === 'E' ? .028 : mid ? .04 : big ? .05 : .035;
        for (const n of ch) I.strings(A.midi(n + 12), t, B * .98, sv, .15);
        if (sec !== 'A') I.bass(A.midi(ch[0] >= 50 ? ch[0] - 12 : ch[0]), t, B * .95, big ? .12 : .09);
        if (mid || big) for (const n of ch) I.choir(A.midi(n + 12), t, B * .98, big ? .03 : .026, -.1);
        for (const m of (bar.mel || [])) {
          const st = m[0], n = m[1], du = m[2], tt = t + st * d, dd = du * d * .97;
          if (sec === 'B' || sec === 'A' || sec === 'E') I.flute(A.midi(n + 12), tt, dd, sec === 'B' ? .12 : .09);
          if (mid) I.horn(A.midi(n - 12), tt, dd, .07);
          if (big) { I.choir(A.midi(n), tt, dd, .055, .1); I.choir(A.midi(n - 12), tt, dd, .04, -.1); I.horn(A.midi(n - 12), tt, dd, .045); I.flute(A.midi(n + 12), tt, dd, .05); }
        }
        if (mid && bar.i >= 4) I.timp(A.midi(ch[0] - 12 < 38 ? ch[0] : ch[0] - 12), t, .2);
        if (mid && bar.i === 7) I.roll(A.midi(45), t + d * 2, d * 4, .14);
        if (big) { I.timp(A.midi(bar.c === 'D' ? 38 : 33), t, .3); I.timp(A.midi(bar.c === 'D' ? 45 : 38), t + d * 4, .14); }
      } },

    { id: 'porto', ciclo: 48, nome: 'Cantiga do porto', origem: 'Fundadores', bpm: 96,
      play(step, t, d, A) {
        const CH = [[50, 57, 62], [48, 55, 60], [50, 57, 62], [45, 52, 57]], bar = Math.floor(step / 6) % 4, s = step % 6, ch = CH[bar];
        if (s === 0) A.note(A.midi(ch[0] - 12), t, d * 5, 'sine', .16);
        if (s === 3) A.note(A.midi(ch[1] - 12), t, d * 2.5, 'sine', .1);
        if (s % 3 === 1) A.note(A.midi(ch[2] + 12), t, d * 1.2, 'triangle', .04);
        const MEL = [[74, 0, 72, 69, 0, 67], [69, 0, 0, 67, 0, 64], [62, 0, 65, 69, 0, 72], [69, 0, 0, 0, 0, 0]][bar];
        if (MEL[s] && Math.floor(step / 24) % 2 === 0) A.note(A.midi(MEL[s]), t, d * 1.8, 'triangle', .05);
      } },

    { id: 'clareira', ciclo: 128, nome: 'Clareira', origem: 'Regen', bpm: 84,
      play(st, t, d, A) {
        const I = A.I, bar = Math.floor(st / 8) % 16, s = st % 8, ch = REG_CH[bar % 8];
        if (s === 0) { I.bass(A.midi(ch[0]), t, d * 3.5, .17); I.pad(ch.slice(1, 4).map(A.midi), t, d * 8); }
        if (s === 4) I.bass(A.midi(ch[0] + 7), t, d * 3, .17);
        for (const p of REG_PAT) if (p[0] === s) I.viola(A.midi(ch[p[1]] + 12), t, s === 0 ? .07 : .045, s % 2 ? .3 : -.25);
        const m = REG_MEL[bar];
        if (m) for (const x of m) if (x[0] === s) I.flute(A.midi(x[1]), t, d * x[2] * .92, .1);
        if ((s === 2 || s === 6) && ((bar * 5 + s) % 7) < 2) I.chirp(t + d * .2, .012);
      } },

    { id: 'corrente', ciclo: 128, nome: 'Corrente sanguínea', origem: 'GULP!',
      bpm: A => 128 + Math.round(A.ritmo * 16),
      play(step, t, d, A) {
        const V = A.voice, bar = Math.floor(step / 8) % 4, s = step % 8, ch = RUN_CH[bar], sec = Math.floor(step / 32) % 4;
        const forte = A.ritmo > .5;
        if (s % 4 === 0 || (forte && s % 2 === 0)) V(A.midi(36), t, .05, { wave: 'sine', a: .002, decay: .22, r: .05, vol: .5, drop: 3 });
        if (s === 4 && sec > 0) { V(A.midi(50), t, .03, { wave: 'triangle', a: .002, decay: .12, r: .04, vol: .2 }); V(A.midi(86), t, .02, { wave: 'square', a: .001, decay: .05, r: .02, vol: .03 }); }
        if (s % 2 === 1) V(A.midi(108), t, .01, { wave: 'square', a: .001, decay: .025, r: .01, vol: .015 });
        V(A.midi(ch[0] - 12 + (s % 2 ? 12 : 0)), t, d * .8, { wave: 'sawtooth', a: .005, r: .05, vol: .09, lp: 700 });
        if (sec !== 0 || forte) V(A.midi(ch[(s * 3) % 4] + 12), t, d * .7, { wave: 'square', a: .003, decay: .15, r: .05, vol: .035, lp: 2500, pan: s % 2 ? .3 : -.3 });
        if ((sec >= 2 || forte) && RUN_MEL[bar][s]) V(A.midi(RUN_MEL[bar][s]), t, d * 1.6, { wave: 'sawtooth', det: [-5, 5], a: .02, r: .2, vol: .045, lp: 2200, vib: [5.5, 6] });
        if (s === 0) for (const n of ch.slice(1)) V(A.midi(n), t, d * 7.5, { wave: 'sawtooth', det: [-8, 8], a: .3, r: .5, vol: .015, lp: 1200 });
      } },

    { id: 'plantao', ciclo: 32, nome: 'Antes do plantão', origem: 'GULP!', bpm: 72,
      play(step, t, d, A) {
        const V = A.voice, bar = Math.floor(step / 8) % 4, s = step % 8, ch = RUN_CH[bar];
        if (s === 0) {
          V(A.midi(ch[0] - 12), t, d * 7.5, { wave: 'sine', a: .2, r: .8, vol: .14 });
          for (const n of ch.slice(1)) V(A.midi(n), t, d * 7.5, { wave: 'sawtooth', det: [-8, 8], a: .6, r: 1, vol: .018, lp: 1100 });
        }
        if (s % 2 === 0) V(A.midi(ch[(s / 2 + bar) % 4] + 24), t, d * 2, { wave: 'triangle', a: .005, decay: 1.2, r: .3, vol: .05, lp: 4000 });
      } },

    { id: 'orbita', ciclo: 32, nome: 'Órbita', origem: 'Locus Astra', bpm: 66,
      play(step, t, d, A) {
        const CH = [[50, 57, 62, 66], [47, 54, 59, 62], [43, 50, 55, 59], [45, 52, 57, 61]];
        const bar = Math.floor(step / 8) % 4, s = step % 8, ch = CH[bar];
        if (s === 0) for (const n of ch) A.note(A.midi(n), t, d * 7.5, 'sine', 0.16);
        if (s % 2 === 1) A.note(A.midi(ch[(step >> 1) % 4] + 24), t, d * 1.6, 'triangle', 0.07);
      } },

    { id: 'arena', ciclo: 32, nome: 'Arena', origem: 'Locus Astra', bpm: 124,
      play(step, t, d, A) {
        const CH = [[45, 52, 57, 60], [43, 50, 55, 58], [41, 48, 53, 57], [40, 47, 52, 56]];
        const bar = Math.floor(step / 8) % 4, s = step % 8, ch = CH[bar];
        A.note(A.midi(ch[0] - 12), t, d * 0.8, 'sawtooth', 0.22);
        if (s % 2 === 0) A.note(A.midi(ch[1 + (s / 2) % 3] + 12), t, d * 1.2, 'square', 0.1);
      } },

    { id: 'casas', ciclo: 32, nome: 'Casas antigas', origem: 'Surto', bpm: 68,
      play(step, t, d, A) {
        const CH = [[57, 60, 64, 69], [53, 57, 60, 65], [48, 52, 55, 60], [52, 56, 59, 64]];
        const bar = Math.floor(step / 8) % 4, s = step % 8, ch = CH[bar];
        if (s === 0) A.note(A.midi(ch[0] - 12), t, d * 7, 'sine', .22);
        if (s % 2 === 0) A.note(A.midi(ch[(s / 2) % 4] + 12), t, d * 2.5, 'triangle', .1);
        if (s === 5 && bar % 2) A.note(A.midi(ch[3] + 12), t, d * 2, 'sine', .07);
      } },

    { id: 'feira', ciclo: 32, nome: 'Feira de domingo', origem: 'Herança', bpm: 108,
      play(step, t, d, A) {
        const CH = [[48, 52, 55], [53, 57, 60], [55, 59, 62], [48, 52, 55]];
        const MEL = [72, 74, 76, 79, 76, 74, 72, 69, 71, 72, 74, 72, 67, 69, 71, 72];
        const bar = Math.floor(step / 8) % 4, s = step % 8, ch = CH[bar];
        if (s % 4 === 0) A.note(A.midi(ch[0] - 12), t, d * 2, 'triangle', .14);
        if (s % 2 === 1) A.note(A.midi(ch[1 + (s % 4 === 1 ? 0 : 1)]), t, d * .8, 'square', .03);
        if (s % 2 === 0) A.note(A.midi(MEL[Math.floor(step / 2) % 16]), t, d * 1.6, 'triangle', .06);
      } },

    { id: 'geracoes', ciclo: 32, nome: 'Nove gerações', origem: 'Linhagem', bpm: 76,
      play(step, t, d, A) {
        const CH = [[50, 57, 62, 65], [48, 55, 60, 64], [46, 53, 58, 62], [45, 52, 57, 61]];
        const MEL = [74, 72, 69, 72, 74, 77, 76, 74, 72, 70, 69, 67, 69, 72, 73, 69];
        const bar = Math.floor(step / 8) % 4, s = step % 8, ch = CH[bar];
        if (s === 0) A.note(A.midi(ch[0] - 12), t, d * 7, 'triangle', .18);
        if (s === 0 || s === 4) A.note(A.midi(ch[1]), t, d * 3.5, 'sine', .07);
        if (s % 2 === 0) A.note(A.midi(MEL[Math.floor(step / 2) % 16]), t, d * 1.8, 'triangle', .08);
      } },

    { id: 'rio', ciclo: 64, nome: 'Rio Sereno', origem: 'Operon', bpm: 92,
      play(step, t, d, A) {
        const CH = [[45, 52, 57], [41, 48, 53], [43, 50, 55], [40, 47, 52]];
        const bar = Math.floor(step / 16) % 4, s = step % 16, ch = CH[bar];
        if (s % 8 === 0) A.note(A.midi(ch[0]), t, d * 6, 'sine', .16);
        if (s % 4 === 2) A.note(A.midi(ch[1] + 12), t, d * 1.2, 'triangle', .035);
        if (s % 4 === 3) A.note(A.midi(ch[2] + 12), t, d * 1.2, 'triangle', .03);
        const MEL = [69, 0, 72, 0, 76, 0, 74, 72, 0, 69, 0, 67, 69, 0, 0, 0];
        if (MEL[s] && bar % 2 === 0) A.note(A.midi(MEL[s] + 12), t, d * 1.8, 'sine', .035);
      } },

    { id: 'molde', ciclo: 32, nome: 'Fita molde', origem: 'Fita Molde', bpm: 128,
      play(step, t, d, A) {
        const CH = [[60, 64, 67], [57, 60, 64], [53, 57, 60], [55, 59, 62]];
        const bar = Math.floor(step / 8) % 4, s = step % 8, ch = CH[bar];
        if (s % 2 === 0) A.note(A.midi(ch[0] - 24), t, d * 1.6, 'triangle', 0.7);
        A.note(A.midi(ch[[0, 1, 2, 1, 2, 1, 0, 2][s]] + 12), t, d * 0.8, 'square', 0.16);
        if (s === 0 || s === 4) A.note(A.midi(ch[2] + 24), t, d * 1.5, 'sine', 0.1);
      } },

    { id: 'forquilha', ciclo: 32, nome: 'Forquilha', origem: 'Fita Molde', bpm: 150,
      play(step, t, d, A) {
        const r = [52, 55, 57, 55][Math.floor(step / 8) % 4];
        A.note(A.midi(r - 12), t, d * 0.7, 'triangle', 0.55);
        if (step % 2 === 0) A.note(A.midi(r + 12 + [0, 7, 12, 7][(step / 2) % 4]), t, d * 0.9, 'square', 0.1);
      } },

    { id: 'intron', ciclo: 32, nome: 'Íntron', origem: 'Fita Molde', bpm: 90,
      play(step, t, d, A) {
        const ch = [[57, 60, 64], [53, 57, 60], [55, 59, 62], [52, 55, 59]][Math.floor(step / 8) % 4];
        if (step % 8 === 0) for (const n of ch) A.note(A.midi(n), t, d * 7, 'sine', 0.14);
        if (step % 2) A.note(A.midi(ch[step % 3] + 12), t, d, 'triangle', 0.08);
      } },

    { id: 'telomero', ciclo: 32, nome: 'Telômero', origem: 'Fita Molde', bpm: 76,
      play(step, t, d, A) {
        const ch = [[60, 67, 72], [57, 64, 69], [53, 60, 65], [55, 62, 67]][Math.floor(step / 8) % 4];
        if (step % 8 === 0) for (const n of ch) A.note(A.midi(n), t, d * 7.5, 'sine', 0.13);
        if (step % 4 === 2) A.note(A.midi(ch[(step >> 2) % 3] + 12), t, d * 2, 'triangle', 0.07);
      } },

    { id: 'okazaki', ciclo: 32, nome: 'Okazaki', origem: 'Fita Molde', bpm: 120,
      play(step, t, d, A) {
        const ch = [[64, 68, 71], [61, 64, 68], [57, 61, 64], [59, 63, 66]][Math.floor(step / 8) % 4];
        if (step % 2 === 0) A.note(A.midi(ch[0] - 12), t, d * 1.6, 'triangle', 0.5);
        A.note(A.midi(ch[step % 3] + 12 + (step % 8 > 4 ? 12 : 0)), t, d * 0.8, 'sine', 0.12);
      } },

    { id: 'plantio', ciclo: 32, nome: 'Plantio', origem: 'Fita Molde', bpm: 112,
      play(step, t, d, A) {
        const ch = [[60, 64, 67], [62, 65, 69], [57, 60, 64], [59, 62, 67]][Math.floor(step / 8) % 4];
        if (step % 2 === 0) A.note(A.midi(ch[0] - 12), t, d * 1.5, 'triangle', 0.5);
        if (step % 8 === 0 || step % 8 === 3 || step % 8 === 6) A.note(A.midi(ch[step % 3] + 12), t, d * 1.2, 'sine', 0.16);
      } }
  ];

  // Grava uma trilha num contexto offline. Útil para conferir e para gerar arquivo.
  async function gravar(id, segundos, sampleRate, opc) {
    const tr = typeof id === 'object' ? id : TRILHAS.find(t => t.id === id);
    if (!tr) throw new Error('trilha desconhecida: ' + id);
    const sr = sampleRate || 44100;
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const oc = new OAC(2, Math.ceil(sr * segundos), sr);
    const S = criar({ jogo: 'gravacao', contexto: oc, pastaMusicas: null,
      volume: (opc && opc.volume) || 1, volumeMusica: (opc && opc.volumeMusica) || 0.9 });
    S.ensure();
    const bpm = typeof tr.bpm === 'function' ? tr.bpm({ ritmo: .5 }) : tr.bpm, d = 60 / bpm / 2;
    let t = 0.05, st = 0, eventos = 0;
    const api = S.__interno;
    while (t < segundos - 1) { tr.play(st, t, d, api); st++; t += d; eventos++; }
    const buf = await oc.startRendering();
    let pico = 0; const x = buf.getChannelData(0);
    for (let i = 0; i < x.length; i += 7) pico = Math.max(pico, Math.abs(x[i]));
    return { buf, passos: eventos, pico, bpm };
  }

  return { criar, gravar, TRILHAS, midi, versao: 1 };
})();
