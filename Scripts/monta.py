#!/usr/bin/env python3
"""
monta.py — liga os jogos do Vale do Sereno ao áudio compartilhado.

  python3 monta.py CAMINHO/DO/REPOSITORIO
  python3 monta.py CAMINHO/DO/REPOSITORIO --conferir      (só mostra o que mudaria)
  python3 monta.py CAMINHO/DO/REPOSITORIO --jogo genoblocos

O que ele faz em cada jogo:

1. injeta audio/vale-audio.js entre os marcadores VALE-AUDIO, no próprio HTML.
   O jogo tenta primeiro carregar ../audio/vale-audio.js; se não achar (arquivo
   solto, aberto direto do disco), usa a cópia embutida. As duas são o mesmo
   texto, e a guarda do módulo impede que a segunda sobrescreva a primeira.

2. troca o módulo de som interno pelo compartilhado e acrescenta o seletor de
   música, nos jogos listados em LIGAR.

Rodar duas vezes não faz nada na segunda: tudo é marcado e idempotente.
"""
import pathlib, re, shutil, sys

AQUI = pathlib.Path(__file__).resolve().parent
MOD = AQUI / 'vale-audio.js'
INI, FIM = '<!-- VALE-AUDIO:INI -->', '<!-- VALE-AUDIO:FIM -->'


def bloco_modulo():
    js = MOD.read_text(encoding='utf-8')
    # um script embutido termina no primeiro </script> que aparecer, mesmo dentro de comentário
    js = js.replace('</script>', '<\\/script>')
    return (INI + '\n'
            # servido pela web: usa o arquivo compartilhado, que vale para todos os jogos.
            # aberto direto do disco: pula o fetch (daria 404) e usa a cópia embutida abaixo.
            '<script>if (location.protocol !== "file:") '
            'document.write(\'<scr\' + \'ipt src="../audio/vale-audio.js"><\\/scr\' + \'ipt>\');<\\/script>'
            .replace("<\\/script>", "</scr" + "ipt>") + '\n'
            '<script>/* cópia embutida: usada quando o arquivo acima não está disponível */\n'
            + js + '\n</scr' + 'ipt>\n' + FIM + '\n')


def injeta(s):
    """Põe (ou atualiza) o módulo logo antes do primeiro <script> do jogo."""
    novo = bloco_modulo()
    if INI in s:
        i, j = s.index(INI), s.index(FIM) + len(FIM) + 1
        return s[:i] + novo + s[j:]
    m = re.search(r'\n\s*<script>', s)
    if not m:
        raise SystemExit('não achei onde injetar')
    return s[:m.start()] + '\n' + novo + s[m.start():]


def corta(s, inicio, fim, troca):
    """Substitui o trecho de `inicio` até o fim de `fim` por `troca`."""
    i = s.index(inicio)
    j = s.index(fim, i) + len(fim)
    return s[:i] + troca + s[j:]


# ---------------------------------------------------------------- por jogo
MARCA = '// som compartilhado do Vale'

FIM_SOUND = 'return { ensure, tone, noise, arp, note, music, toggle, get muted() { return muted; } };\n  })();'

ORDEM = ['instituto', 'mar', 'clareira', 'blocos', 'orbita', 'arena', 'corrente', 'plantao', 'porto',
         'casas', 'feira', 'geracoes', 'rio', 'molde', 'intron', 'telomero', 'okazaki', 'plantio', 'forquilha']


def trilhas(primeira):
    """A trilha do próprio jogo vem primeiro; o resto da biblioteca vem depois."""
    ordem = [primeira] + [x for x in ORDEM if x != primeira]
    return '[' + ', '.join("'" + x + "'" for x in ordem) + ']'


TRILHAS_TODAS = trilhas('instituto')


def liga_genoblocos(s):
    if MARCA in s:
        return s, 'já ligado'
    s = corta(s, '  const Sound = (() => {', FIM_SOUND,
              "  " + MARCA + "\n  const Sound = VALE_AUDIO.criar({ jogo: 'genoblocos', preRender: true,\n"
              "    trilhas: " + trilhas('blocos') + " });")
    s = s.replace('Sound.ensure(); Sound.music(GENO_SONG);', 'Sound.ensure(); Sound.music(true);')
    # o seletor entra ao lado do botão de som, e a trilha segue o estado do jogo
    s = s.replace("  updateSoundButton();\n",
                  "  updateSoundButton();\n"
                  "  if (soundBtn) Sound.seletor({ ancora: soundBtn });\n"
                  "  // a trilha toca só durante a partida, e acelera junto com o nível\n"
                  "  let _tocando = null;\n"
                  "  setInterval(() => {\n"
                  "    Sound.ritmo(Math.min(level, 15) / 15);\n"
                  "    const q = state === 'play';\n"
                  "    if (q !== _tocando) { _tocando = q; Sound.music(q ? true : null); }\n"
                  "  }, 250);\n", 1)
    return s, 'ligado'


def liga_locus(s):
    if MARCA in s:
        return s, 'já ligado'
    s = corta(s, '  const Sound = (() => {', FIM_SOUND,
              "  " + MARCA + "\n  const Sound = VALE_AUDIO.criar({ jogo: 'locusastra', preRender: true,\n"
              "    auto: () => (S && S.battle && !S.battle.over) ? 'arena' : 'orbita',\n"
              "    trilhas: " + trilhas('orbita') + " });")
    s = s.replace('Sound.music(SONG)', 'Sound.music(true)')
    s = s.replace("  if (soundBtn) soundBtn.addEventListener('click', () => { Sound.ensure(); Sound.toggle(); soundBtn.blur(); });",
                  "  if (soundBtn) soundBtn.addEventListener('click', () => { Sound.ensure(); Sound.toggle(); soundBtn.blur(); });\n"
                  "  if (soundBtn) Sound.seletor({ ancora: soundBtn });\n"
                  "  // em modo automático, a música muda quando entra ou sai de batalha\n"
                  "  let _luta = null;\n"
                  "  setInterval(() => {\n"
                  "    const l = !!(S && S.battle && !S.battle.over);\n"
                  "    if (l !== _luta) { _luta = l; if (Sound.trilha() === 'auto' && Sound.tocando()) Sound.music(true); }\n"
                  "  }, 400);", 1)
    return s, 'ligado'


def liga_fundadores(s):
    if MARCA in s:
        return s, 'já ligado'
    fim = 'return { ensure, tone, noise, arp, note, music, toggle, INST, get muted() { return muted; } };\n  })();'
    if fim not in s:
        m = re.search(r'return \{ ensure[^\n]*\};\n  \}\)\(\);', s)
        fim = m.group(0)
    s = corta(s, '  const Sound = (() => {', fim,
              "  " + MARCA + "\n  const Sound = VALE_AUDIO.criar({ jogo: 'fundadores', preRender: true,\n"
              "    trilhas: " + trilhas('mar') + " });")
    # o jogo tinha duas músicas e um botão próprio; agora quem cuida disso é o seletor
    s = re.sub(r"\n  function switchSong\(\)[^\n]*\n", "\n", s)
    s = re.sub(r"\n  \{ const sb = document\.getElementById\('soundBtn'\);[^\n]*\n", "\n", s)
    s = s.replace("const wake = () => { Sound.ensure(); if (!musicOn) { musicOn = true; Sound.music(SONGS[songKey][1]); } };",
                  "const wake = () => { Sound.ensure(); if (!musicOn) { musicOn = true; Sound.music(true); } };")
    s = s.replace("  const soundBtn = document.getElementById('soundBtn');",
                  "  const soundBtn = document.getElementById('soundBtn');\n"
                  "  if (soundBtn) Sound.seletor({ ancora: soundBtn });", 1)
    return s, 'ligado'


def liga_laudo(s, jogo='laudo'):
    if MARCA in s:
        return s, 'já ligado'
    # o Laudo tem módulo de música próprio (MUS); vira uma casca sobre o compartilhado
    i = s.index('  const MUS = (() => {')
    m = re.search(r'\n  \}\)\(\);', s[i:])
    j = i + m.end()
    casca = ("  " + MARCA + "\n  const SOM = VALE_AUDIO.criar({ jogo: '" + jogo + "', preRender: true, volumeMusica: .34,\n"
             "    trilhas: " + trilhas('instituto') + " });\n"
             "  const MUS = {\n"
             "    start() { SOM.ensure(); SOM.music(true); if (!MUS._b) { MUS._b = SOM.seletor({ top: '9px', right: '9px' }); } },\n"
             "    setMute(m) { SOM.muted = !!m; },\n"
             "    render: secs => VALE_AUDIO.gravar(SOM.trilha(), secs).then(r => r.buf)\n"
             "  };")
    s = s[:i] + casca + s[j:]
    return s, 'ligado'


def liga_regen(s):
    if MARCA in s:
        return s, 'já ligado'
    i = s.index('  const MUS = (() => {') if '  const MUS = (() => {' in s else -1
    if i < 0:
        return s, 'não achei o módulo de música'
    m = re.search(r'\n  \}\)\(\);', s[i:])
    j = i + m.end()
    casca = ("  " + MARCA + "\n  const SOM = VALE_AUDIO.criar({ jogo: 'regen', preRender: true, volumeMusica: .34,\n"
             "    arquivos: { clareira: 'musica-regen.mp3' },\n"
             "    trilhas: " + trilhas('clareira') + " });\n"
             "  const MUS = {\n"
             "    start() { SOM.ensure(); SOM.music(true); if (!MUS._b) MUS._b = SOM.seletor({ top: '9px', right: '9px' }); },\n"
             "    setMute(m) { SOM.muted = !!m; }\n"
             "  };")
    s = s[:i] + casca + s[j:]
    return s, 'ligado'


LIGAR = {
    'genoblocos': liga_genoblocos,
    'locus-astra': liga_locus,
    'fundadores': liga_fundadores,
    'Laudo': liga_laudo,
    'laudo-2': lambda s: liga_laudo(s, 'laudo2'),
    'laudo-3': lambda s: liga_laudo(s, 'laudo3'),
    'regen': liga_regen,
}


def main():
    if len(sys.argv) < 2:
        print(__doc__); return 1
    raiz = pathlib.Path(sys.argv[1])
    conferir = '--conferir' in sys.argv
    só = None
    if '--jogo' in sys.argv:
        só = sys.argv[sys.argv.index('--jogo') + 1]
    destino = raiz / 'audio'
    if not conferir:
        destino.mkdir(exist_ok=True)
        shutil.copy2(MOD, destino / 'vale-audio.js')
        print('audio/vale-audio.js .......... copiado')
    jogos = sorted(p for p in raiz.iterdir() if p.is_dir() and (p / 'index.html').is_file() and p.name != 'audio')
    for pasta in jogos:
        if só and pasta.name != só:
            continue
        if pasta.name not in LIGAR:
            print(f'{pasta.name:14} (fora da lista; som próprio, intocado)')
            continue
        arq = pasta / 'index.html'
        s0 = arq.read_text(encoding='utf-8')
        s = injeta(s0)
        nota = 'módulo embutido'
        if pasta.name in LIGAR:
            try:
                s, nota2 = LIGAR[pasta.name](s)
                nota += ' · ' + nota2
            except Exception as e:
                nota += ' · FALHOU ao ligar: ' + str(e)
        mudou = s != s0
        print(f'{pasta.name:14} {"(sem mudança)" if not mudou else nota}')
        if mudou and not conferir:
            shutil.copy2(arq, arq.with_suffix('.html.bak'))
            arq.write_text(s, encoding='utf-8')
    if conferir:
        print('\n--conferir: nada foi gravado.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
