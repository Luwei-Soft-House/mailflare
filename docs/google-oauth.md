# Conta Google pelo login da pessoa (OAuth)

Qualquer pessoa com conta no Luwei Mail conecta a própria conta Google — Gmail pessoal ou Google Workspace — em **Configurações › Contas Google**. Não depende do administrador nem da conta de serviço com delegação (`docs/google-workspace.md`), que continua valendo para os vínculos feitos pelo administrador.

## Como funciona

O cliente OAuth do Google é o do Luwei Flow. O Luwei Mail nunca recebe o segredo desse cliente: pede tudo à função `produto-google` do Flow, com a mesma chave de produto da entrada (`LUWEI_FLOW_ACCESS_KEY`).

1. A pessoa clica em **Conectar conta Google**. `POST /api/google-accounts` pede ao Flow o endereço de consentimento e grava um cookie `ep_google_oauth` (httpOnly, 10 minutos) com um nonce.
2. O Google devolve o navegador para o endereço de retorno já autorizado no cliente: `https://luweiflow.com.br/oauth/google/callback`. Essa página do Flow reconhece o `state` `luwei_mail:…` e repassa para `GET /api/oauth/google/callback` daqui.
3. O retorno só vale se o `state` foi assinado por este servidor (HMAC), não venceu, é da pessoa com sessão agora e carrega o nonce do cookie deste navegador.
4. O servidor troca o código no Flow, lê o endereço da conta em `users.getProfile` e conecta.

## O que é criado

- A conta vira uma **caixa própria da pessoa**, com o endereço do Google. A caixa corporativa não muda.
- O domínio de um endereço externo (`gmail.com`, por exemplo) entra em `domains` como **pendente**, zona `manual`, sem envio e sem recebimento. Por ser pendente, fica fora dos endereços de "todos os domínios" das outras caixas e da resolução de e-mail recebido. Ele aparece na lista de domínios do administrador.
- O vínculo fica em `gmail_links` e o refresh token em `gmail_oauth_tokens`, cifrado com AES-256-GCM por uma chave derivada de `LUWEI_FLOW_ACCESS_KEY`. A tabela não entra nos backups.
- A sincronização e o envio são os mesmos de qualquer caixa vinculada ao Gmail (últimos 30 dias, depois incremental a cada 5 minutos); só muda de onde vem o token de acesso, renovado pelo Flow.

## Recusas

| Mensagem | Motivo |
| --- | --- |
| Conta já pertence a outra caixa | A conta Google, ou o endereço dela, já é de outra pessoa. |
| Endereço de domínio hospedado aqui | O endereço é de um domínio que o Luwei Mail recebe; caixa corporativa só o administrador cria. |
| Acesso ao Gmail não concedido | A pessoa desmarcou a permissão do Gmail na tela do Google. |

## Limites conhecidos

- A agenda do Google não acompanha contas conectadas assim: o consentimento cobre só o Gmail.
- Desconectar para de sincronizar e apaga a credencial daqui, mas **não revoga o acesso no Google**: o cliente OAuth é o mesmo do Flow, e revogar derrubaria a mesma conta lá. A pessoa pode retirar o acesso em myaccount.google.com.
- Trocar `LUWEI_FLOW_ACCESS_KEY` torna os refresh tokens ilegíveis; cada conta mostra erro pedindo nova conexão.
- Quem pode conectar depende de como o cliente OAuth está publicado no Google Cloud (interno, em teste ou em produção); os escopos do Gmail são restritos e contas fora da organização podem exigir a verificação do app pelo Google.

## Configuração

| Onde | Nome | Valor |
| --- | --- | --- |
| `wrangler.jsonc` (var) | `LUWEI_FLOW_GOOGLE_URL` | endereço da função `produto-google` do Flow |
| Worker (segredo, já existente) | `LUWEI_FLOW_ACCESS_KEY` | chave do produto no Flow |

Sem as duas, a tela informa que a conexão não está disponível.
