# Contas do Google Workspace (Gmail como provedor)

Algumas empresas mantêm o e-mail no Google Workspace e não podem trocar o MX do domínio (por exemplo `luwei.com.br`, `softzenit.com.br`, `redeconsmed.com.br` e `consmedaju.com`). Para elas, o Luwei Mail funciona como **cliente** da conta Google: lê a Entrada e as demais pastas, envia pelo próprio Gmail (a mensagem enviada aparece em *Enviados* no Gmail) e mantém lido/não lido, estrela, lixeira e spam sincronizados nos dois sentidos.

O acesso usa a **Gmail API** com uma **conta de serviço com delegação em todo o domínio** (domain-wide delegation). Nada muda no DNS nem no MX. Somente as caixas que um administrador vincular explicitamente são sincronizadas.

## Como funciona

| Etapa | O que acontece |
| --- | --- |
| Vincular | O admin informa o endereço Google na página da caixa. O servidor gera um token para esse usuário (JWT RS256 assinado com a chave da conta de serviço, escopo `gmail.modify`), chama `users.getProfile` para validar a delegação e grava o vínculo. |
| Importação inicial | Em segundo plano (fila `mailflare-outbound`), lista as mensagens dos últimos 30 dias (`newer_than:30d`, incluindo lixeira e spam) em lotes de 20, baixa cada uma em formato `raw` e grava pelo mesmo caminho das importações (parse, conversa, anexos no R2, contatos). Rascunhos não são copiados. Uma mensagem que já estava na caixa (mesmo `Message-ID`) é vinculada ao id do Gmail e assume a posição, lida e estrela do Gmail. A carga inicial não gera notificações nem webhooks. |
| Sincronização | A cada 5 minutos (cron do Worker e o agendador do modo Node), `users.history.list` desde o último `historyId`, 100 registros por lote. Mensagens novas são baixadas; mudanças de rótulo atualizam a cópia local; mensagens apagadas definitivamente no Gmail vão para a lixeira local. Os ids de cada página ficam no cursor e são processados no máximo 20 por mensagem da fila, então uma alteração em massa no Gmail é dividida em vários passos. Mensagens recebidas novas (não enviadas, spam ou lixeira) disparam a mesma notificação em tempo real/push e o webhook `message.inbound` da entrega normal. Uma mensagem que falha por erro temporário fica pendente e o `historyId` só avança depois dela; após 5 tentativas ela é registrada no erro do vínculo e ignorada. Cada mensagem da fila leva o passo esperado e reserva o cursor com uma atualização condicional antes de processar, então reentregas da fila não duplicam mensagens nem cadeias. Se o `historyId` expirar (HTTP 404), a sincronização dos últimos 30 dias é refeita, sem duplicar nada. |
| Envio | Quando o remetente é uma caixa vinculada, a mensagem é montada em MIME e enviada por `users.messages.send` (upload multipart), em vez de Resend/Cloudflare/SES. O id do Gmail fica gravado na mensagem, então a cópia de *Enviados* não é importada de novo. Respostas entram na mesma conversa do Gmail. |
| Estado de volta | Marcar como lida/não lida, estrelar, mover para lixeira, spam, arquivar ou voltar para a Entrada no Luwei Mail enfileira um `messages.modify` / `trash` / `untrash` no Gmail. Falhas são registradas no log e não desfazem a ação local. |

Mapeamento dos rótulos:

| Gmail | Luwei Mail |
| --- | --- |
| `TRASH` | Lixeira |
| `SPAM` | Spam |
| `INBOX` | Entrada |
| `SENT` sem `INBOX` | Enviados |
| sem nenhum dos anteriores | Arquivados |
| `UNREAD` | não lida (ausente = lida) |
| `STARRED` | com estrela |
| rótulo de usuário, fora da Entrada | pasta com o mesmo nome (criada se não existir) |

Uma pasta local é exclusiva e um rótulo não é; por isso só mensagens **fora** da Entrada vão para a pasta do rótulo. Mover para uma pasta local aplica o rótulo de mesmo nome no Gmail quando ele já existe e remove os demais rótulos de usuário da mensagem; arquivar fora de qualquer pasta também os remove. O Luwei Mail não cria rótulos no Gmail.

## Passo a passo do administrador

### 1. Projeto no Google Cloud e Gmail API

1. Acesse <https://console.cloud.google.com/> com uma conta administradora do Workspace.
2. Crie um projeto (por exemplo `luwei-mail`) ou escolha um existente.
3. Em **APIs e serviços → Biblioteca**, procure **Gmail API** e clique em **Ativar**.
4. Para sincronizar a agenda, ative também a **Google Calendar API** no mesmo projeto.

### 2. Conta de serviço e chave JSON

1. Em **IAM e administrador → Contas de serviço**, clique em **Criar conta de serviço** (por exemplo `luwei-mail-gmail`). Ela não precisa de papéis no projeto.
2. Abra a conta criada e anote o **ID do cliente** (número longo, também chamado *Client ID* ou *ID exclusivo*).
3. Na aba **Chaves**, **Adicionar chave → Criar nova chave → JSON**. O arquivo baixado é a credencial: guarde-o com cuidado e não o envie por e-mail nem o versione.

> Se a organização bloqueia chaves de contas de serviço (política `iam.disableServiceAccountKeyCreation`), um administrador da organização precisa liberar a exceção para esse projeto.

### 3. Delegação em todo o domínio no Admin Console

1. Acesse <https://admin.google.com/> como superadministrador.
2. Vá em **Segurança → Acesso e controle de dados → Controles de API → Delegação em todo o domínio → Gerenciar delegação em todo o domínio**.
3. Clique em **Adicionar novo**, informe o **ID do cliente** da conta de serviço e, em **Escopos do OAuth**, exatamente:

   ```
   https://www.googleapis.com/auth/gmail.modify,https://www.googleapis.com/auth/calendar
   ```

   O escopo `calendar` é só para a sincronização da agenda. Sem ele o Gmail continua funcionando (cada escopo tem o próprio token) e a agenda fica com erro de autorização até ele ser incluído. Para incluí-lo numa delegação existente, edite a linha do Client ID e acrescente o escopo separado por vírgula.

4. Clique em **Autorizar**. A liberação pode levar alguns minutos (às vezes até 24 h) para valer.

Cada domínio do Workspace (`softzenit.com.br`, `redeconsmed.com.br`, `consmedaju.com`…) que estiver em **outra** organização do Google precisa repetir o passo 3 no Admin Console dela, com o mesmo Client ID. Domínios secundários da mesma organização já ficam cobertos.

### 4. Secret do Worker

O Worker lê a chave do secret `GOOGLE_SERVICE_ACCOUNT_JSON` (o conteúdo inteiro do arquivo JSON).

O deploy é feito somente pelo `.github/workflows/publicacao.yml`. Para enviar o secret:

1. No GitHub, em **Settings → Secrets and variables → Actions** do repositório, crie o secret **`GOOGLE_SERVICE_ACCOUNT_JSON`** e cole o conteúdo do arquivo JSON.
2. Rode o workflow **Publicação** (push em `main` ou execução manual). O passo **Secrets de runtime** envia o `GOOGLE_SERVICE_ACCOUNT_JSON` ao Worker junto dos demais secrets; sem o secret no GitHub, o passo segue sem ele.

No modo Node (self-hosted), defina a variável de ambiente `GOOGLE_SERVICE_ACCOUNT_JSON` com o mesmo conteúdo.

### 5. Vincular a caixa

1. Crie a caixa no Luwei Mail normalmente (Admin → Caixas de correio), com o mesmo endereço da conta Google.
2. Abra a caixa e, na seção **Conta Google**, informe o endereço do Google Workspace e clique em **Vincular conta**.
3. A importação dos últimos 30 dias começa em segundo plano; a seção mostra o status, a última sincronização e os botões **Sincronizar agora** e **Desvincular**.

Pela API de administração (chave de admin com escopo `mailboxes`):

```bash
# Vincular
curl -X POST "$APP_URL/api/v1/mailboxes/<id>/gmail" \
  -H "Authorization: Bearer $MAILFLARE_ADMIN_KEY" -H "Content-Type: application/json" \
  -d '{"action":"link","googleEmail":"ana@luwei.com.br"}'
# Status
curl "$APP_URL/api/v1/mailboxes/<id>/gmail" -H "Authorization: Bearer $MAILFLARE_ADMIN_KEY"
# Sincronizar agora
curl -X POST "$APP_URL/api/v1/mailboxes/<id>/gmail" \
  -H "Authorization: Bearer $MAILFLARE_ADMIN_KEY" -H "Content-Type: application/json" -d '{"action":"sync"}'
# Desvincular
curl -X DELETE "$APP_URL/api/v1/mailboxes/<id>/gmail" -H "Authorization: Bearer $MAILFLARE_ADMIN_KEY"
```

Desvincular para a sincronização e devolve o envio ao provedor do domínio; as mensagens já copiadas continuam na caixa.

## Agenda (Google Agenda nos dois sentidos)

Cada pessoa que tem uma caixa **pessoal** vinculada ao Gmail passa a ter a agenda do Luwei Mail sincronizada com a agenda **principal** da mesma conta Google. O vínculo é criado sozinho (ao vincular a caixa ou no cron de 5 minutos) e cada pessoa vê e controla o dela em **Agenda → menu da seta → Google Agenda** (sincronizar agora, desligar, ligar de novo).

| Etapa | O que acontece |
| --- | --- |
| Carga inicial | Lista os eventos de 90 dias atrás em diante (`events.list`, páginas de 50) e guarda o `nextSyncToken`. Depois envia ao Google os eventos que só existiam aqui. |
| Incremental | A cada 5 minutos, `events.list` com o `syncToken` traz só o que mudou. Token expirado (410) refaz a listagem sem duplicar, porque as linhas são casadas pelo id do Google. |
| Daqui para o Google | Criar, editar ou excluir um evento (tela, API ou assistente) enfileira `gcal.push`. Convidados nunca recebem e-mail do Google (`sendUpdates=none`); respostas de convidados já registradas no Google são preservadas. |
| Conflito | Vence o lado que mudou por último: o `updated` do Google contra o `updated_at` da linha. |
| Recorrência | Diária, semanal, dias da semana e mensal (dia do mês), com fim e exclusões, viram série aqui. Regras sem equivalente (a cada 2 semanas, "segunda terça", COUNT…) ficam como ocorrências avulsas de 90 dias atrás até 1 ano à frente, cada uma editável. Uma ocorrência editada no Google vira um evento próprio e uma lacuna na série; ao editar a série aqui, essas ocorrências não são apagadas lá. |
| Dia inteiro | Eventos de dia inteiro viram meia-noite a meia-noite no fuso; o que vai daqui com esse formato volta como dia inteiro. |
| Convites | Eventos criados a partir de convites recebidos por e-mail continuam respondidos pelo e-mail; o Google é só ligado a eles (pelo UID), sem duplicar. |
| Desligar | Para a sincronização e mantém os eventos dos dois lados; o vínculo não é recriado automaticamente. |

## Erros comuns

| Mensagem | Causa provável |
| --- | --- |
| `GOOGLE_SERVICE_ACCOUNT_JSON is not configured` | O secret não chegou ao Worker. Confira o secret no GitHub e rode a publicação. |
| `Google refused the service account: authorise its Client ID…` (`unauthorized_client`) | O Client ID não foi autorizado na delegação em todo o domínio, o escopo está diferente de `gmail.modify` ou a liberação ainda não propagou. |
| `Google refused the impersonation (invalid_grant)` | O endereço não existe no Workspace, está suspenso ou pertence a outra organização sem delegação. |
| `Gmail API: Gmail API has not been used in project…` | A Gmail API não foi ativada no projeto da conta de serviço. |
| `Google answered for …; use the account's primary address` | Foi informado um alias; vincule o endereço principal da conta. |
| Agenda: `…authorise its Client ID for the https://www.googleapis.com/auth/calendar scope…` | O escopo `calendar` ainda não foi incluído na delegação em todo o domínio. |
| Agenda: `Google Calendar API has not been used in project…` | A Google Calendar API não foi ativada no projeto da conta de serviço. |

## Limitações conhecidas

- O envio sai sempre pela conta vinculada. Se o remetente escolhido for um alias que não está configurado como "Enviar como" no Gmail, o Gmail troca o remetente pelo endereço principal.
- O Gmail aceita mensagens de até 35 MB (incluindo anexos codificados); o limite de anexos do administrador continua valendo.
- Rascunhos do Gmail não são sincronizados.
- Rótulos de usuário só viram pasta para mensagens fora da Entrada; pastas locais sem rótulo de mesmo nome no Gmail não são criadas lá.
- Só as ações do painel web (ler, estrelar, mover, lixeira, spam, arquivar, em mensagem única ou em lote) voltam ao Gmail. Ações pela API JMAP (apps móveis), pelo assistente/MCP e o "cancelar inscrição e apagar" ainda não são enviadas; a próxima mudança feita no Gmail prevalece.
- A importação inicial cobre 30 dias; mensagens mais antigas podem ser trazidas pela importação IMAP já existente.
- A sincronização é periódica (5 minutos) e não usa notificações push do Gmail (Pub/Sub).
- Agenda: só a agenda principal da conta é sincronizada; cores do Google e anexos de evento não são copiados; eventos de "local de trabalho" são ignorados. Mudar o fuso de todos os eventos em Configurações não é enviado ao Google.
