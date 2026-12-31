# Luwei Mail desktop (macOS, Windows, Linux)

App instalável que abre o **https://mail.luwei.com.br** numa janela própria. Código em `desktop/` (Electron).

## Links para a equipe

- Página de download: **https://mail.luwei.com.br/download** (a landing `https://mail.luwei.com.br` também tem a seção "Baixe o app").
- Diretos: `/download/windows`, `/download/mac`, `/download/linux`, `/download/linux-deb`.

A versão, a data e o tamanho de cada instalador vêm do `latest*.yml` da Release mais recente (`src/lib/desktop/releases.ts`, cache de 5 minutos): publicar uma versão nova atualiza a página e os links sozinha.

## Por que é igual ao web

A interface **é** o web app de produção, carregado ao vivo — não existe uma segunda cópia da UI. Login (e-mail e senha, MFA, chave de acesso), caixas, agenda, drive e configurações são exatamente os do navegador, e todo deploy do Worker ([luwei-mail.md](luwei-mail.md#deploy)) chega ao desktop na hora, sem nova versão do app.

O que o app acrescenta ao navegador:

- sessão persistente (o cookie `ep_session` fica no perfil do app; o login sobrevive a reinícios);
- fechar a janela mantém o app vivo (bandeja no Windows/Linux, Dock no macOS), com o tempo real ativo e notificações de novas mensagens;
- contador de não lidas no ícone do Dock/barra do Linux e na dica da bandeja (lido de `/api/messages/counts` com a sessão do app); no Windows a janela pisca quando chega mensagem;
- links externos abrem no navegador padrão; só a origem do servidor roda dentro do app (sandbox, `contextIsolation`, sem Node no conteúdo, webviews bloqueadas, permissões restritas ao que o web usa);
- menu de contexto com corretor ortográfico (pt-BR/en-US), copiar/colar, salvar imagem;
- tela "sem conexão" que volta sozinha quando a internet retorna;
- tamanho e posição da janela lembrados.

## Atualização automática

Há duas camadas:

1. **Interface:** sempre a versão em produção (vem do servidor).
2. **Casca do app (Electron):** `electron-updater` consulta a Release mais recente deste repositório (público) ao abrir e a cada 4 horas, baixa em segundo plano e oferece "Reiniciar agora"; se a pessoa adiar, instala ao fechar. Também há "Verificar atualizações…" no menu e na bandeja.

O atualizador lê a Release marcada como **Latest** do repositório `Luwei-Soft-House/mailflare`. Não publique outras Releases marcadas como Latest aqui, senão os apps deixam de achar os arquivos `latest*.yml`.

## Publicar uma versão do app

> **A publicação automática está parada.** O fluxo abaixo é o de `.github/workflows/desktop.yml`, e o GitHub Actions está desativado neste repositório: criar a tag não gera instaladores nem Release. Os pipelines `.woodpecker/desktop-*.yaml` só testam o empacotamento, sem assinar nem publicar. Até existir um substituto, a Release é criada à mão: monte-a como rascunho, anexe todos os instaladores e os arquivos `latest*.yml` e só então a marque como Latest.

1. PR subindo `version` em `desktop/package.json` (ex.: `1.0.1`).
2. Após o merge em `main`, crie a tag `desktop-v1.0.1` no commit do merge (ou rode o workflow **App desktop** manualmente informando `1.0.1`).
3. O workflow constrói nos três sistemas, cria a Release como rascunho, anexa tudo e só então a publica como Latest — o atualizador nunca vê uma Release incompleta.

Só é preciso nova versão do app quando muda algo em `desktop/` (casca, ícone, Electron). Mudança de tela/funcionalidade é deploy web normal.

## Instaladores gerados

| Sistema | Arquivo | Atualiza sozinho |
| --- | --- | --- |
| macOS (Intel e Apple Silicon) | `Luwei-Mail-<versão>-mac-universal.dmg` | avisa e baixa com um clique; a pessoa arrasta para Aplicativos (instalação silenciosa só com app assinado) |
| Windows (x64 e ARM) | `Luwei-Mail-<versão>-win-<arch>.exe` | sim |
| Linux | `.AppImage` (x64/arm64) | sim |
| Linux Debian/Ubuntu | `.deb` (x64/arm64) | não — reinstale o `.deb` novo, ou use o AppImage |

## Assinatura de código (pendente)

Sem certificados o build funciona, mas:

- **macOS:** o primeiro uso exige clicar com o botão direito → Abrir (Gatekeeper), e a **atualização automática não funciona** em app sem assinatura Developer ID (exigência do Squirrel.Mac). Para ligar, cadastre no Environment `desktop-release` os secrets `MAC_CSC_LINK` (certificado Developer ID Application .p12 em base64), `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` e `APPLE_TEAM_ID`; o workflow assina e notariza automaticamente.
- **Segurança dos secrets:** o workflow só entrega os secrets de assinatura ao build quando vai publicar (tag `desktop-v*` ou execução manual em `main`, sempre num commit já mergeado em `main`); builds de PR rodam sem secret nenhum. Como um PR pode alterar o próprio workflow, antes de cadastrar certificados crie um *Environment* protegido (ex.: `desktop-release`, com revisores obrigatórios e restrito a `main`/tags `desktop-v*`) e guarde os secrets nele, não no repositório.
- **Windows:** o SmartScreen mostra "editor desconhecido" até haver certificado. Secrets opcionais: `WIN_CSC_LINK` e `WIN_CSC_KEY_PASSWORD`.

## Desenvolvimento

```bash
cd desktop
npm install
npm start                                     # abre contra produção
LUWEI_MAIL_URL=http://localhost:3000 npm start  # contra o servidor local
npm run check                                  # sintaxe + testes unitários
npm run dist:linux                             # gera instalador local em desktop/dist
```

## Limitações conhecidas

- Web Push (notificação com o app totalmente encerrado) não existe no Electron; as notificações chegam enquanto o app está aberto ou na bandeja, pelo mesmo WebSocket do web.
- Chave de acesso (passkey) depende do suporte WebAuthn do Electron em cada sistema; e-mail e senha (com MFA) funcionam em todos.
