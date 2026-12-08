# Provisionamento de contas pelo Luwei Flow

O Luwei Flow (RH e T.I.) cria, valida, suspende e reativa as contas e caixas corporativas do Luwei Mail pela API de administração (`/api/v1`). Este documento é o contrato dessa integração.

## Chave de API

- Crie a chave em **Configurações › API** com a conta de **administrador principal**. É ela que é dona dos domínios.
- Escopos: `accounts` e `mailboxes`. Use `domains` só se o Flow for listar os domínios.
- O v1 só enxerga contas criadas pela própria chave ou pelo dono dela. Por isso toda conta provisionada pelo Flow fica sob a conta da integração.
- A chave fica no Flow, guardada no Supabase Vault. Nunca vai para o navegador.

## Modos por domínio

O modo de cada domínio vem de quem recebe o MX:

| Modo | Quando | O que o Mail faz |
| --- | --- | --- |
| `native` | o recebimento é Cloudflare, Resend ou SES | cria a conta e a caixa; o e-mail chega aqui |
| `google_workspace` | o recebimento é `none` e há `GOOGLE_SERVICE_ACCOUNT_JSON` | confere ou cria a conta no Google, cria a caixa e espelha o Gmail (`gmail_links`) |
| `unavailable` | o recebimento é `none` e não há conta de serviço | recusa com `domain_unavailable` |

Estado em 08/12/2026:
- `luwei.com.br`, `softzenit.com.br` e `consmedaju.com` continuam no Google Workspace.
- `redeconsmed.com.br` entra depois.
- `luweidev.com.br` e os demais domínios com recebimento na Cloudflare são `native`.

## Endpoints

Todos usam `Authorization: Bearer <chave>`. Os erros respondem `{ error, code }`.

### `POST /api/v1/accounts/provision` (escopo `accounts`)

Corpo:

```json
{ "address": "ana@luweidev.com.br", "name": "Ana Silva", "resetEmail": "ana@gmail.com", "sendSetupLink": true, "google": { "createIfMissing": true } }
```

- **Idempotente.** Se o endereço já é a conta principal de alguém administrado pela chave, responde `200 { status: "existing", account, mailbox }`.
- **Criação.** Cria a conta com uma senha aleatória que ninguém conhece e a caixa pessoal, com o nome real e a assinatura do domínio. Depois envia o link de primeiro acesso, válido por 72 h, para o `resetEmail`. A senha nunca passa pela API.
- **Resposta.** `201 { status: "created", mode, account, mailbox, google, gmail, setupLink }`.
- **Google Workspace.**
  - Se a conta Google existe, o Mail vincula e espelha a caixa.
  - Se não existe e a Directory API está configurada (`GOOGLE_DIRECTORY_ADMIN_EMAIL`), o Mail cria a conta Google e devolve `google.temporaryPassword` **uma única vez**. O Flow entrega essa senha ao e-mail pessoal e não a guarda. A pessoa troca a senha no primeiro login.
  - Sem a Directory API, responde `422 google_account_missing`: a T.I. cria a conta no Google Admin e tenta de novo.
  - Uma conta Google recém-criada pode levar alguns minutos para o Gmail responder. Nesse caso volta `gmail.status = "pending"`, e o Flow repete `POST /api/v1/mailboxes/{id}/gmail { "action": "link", "googleEmail": … }`.
- **Códigos de erro:**
  - `domain_not_found`;
  - `domain_inactive`;
  - `domain_unavailable`;
  - `address_taken` (o endereço é de outra caixa, de um alias ou de uma conta de fora);
  - `google_account_missing`;
  - `google_account_suspended`;
  - `google_directory_error`;
  - `account_create_failed`.

### `GET /api/v1/mailboxes/lookup?address=` (escopo `mailboxes`)

Valida o vínculo de quem já trabalha na empresa.
- **Caixa encontrada:** `200 { exists: true, domain, mailbox, account }`. O endereço pode ser o principal ou um alias (`mailbox.matchedAlias`).
  - `mailbox.gmail` traz o estado do espelho.
  - `account.disabled` indica uma conta suspensa.
- **Caixa inexistente:** `404 { exists: false, domain }`.
- **Endereço de uma conta que a chave não administra:** `409 { exists: false, unmanaged: true }`.

### `POST /api/v1/accounts/{id}/setup-link` (escopo `accounts`)

Reenvia o link de primeiro acesso ao `resetEmail`.

### `POST /api/v1/accounts/{id}/suspend` (escopo `accounts`)

Usado no desligamento ou na inativação.

Corpo:

```json
{ "delegates": [{ "email": "gestor@luweidev.com.br" }], "permission": "full_access", "google": "lock" }
```

O que acontece:
- O login é bloqueado e todas as sessões, chaves de dispositivo e o acesso por API e MCP são encerrados.
- As caixas **pessoais** viram caixas **compartilhadas** da conta de integração e são entregues aos `delegates` (gestor, T.I.). O e-mail que continua chegando não se perde.
- Nada é apagado.
- A opção `google` vale para domínios no Google:
  - `lock` troca a senha e encerra as sessões no Google; a conta segue recebendo e o espelho continua;
  - `suspend` suspende no Google;
  - `none` não mexe no Google.
- Administradores são recusados com `admin_protected`.
- Delegado inexistente ou suspenso é recusado com `delegate_not_found`, sem alterar nada.

### `POST /api/v1/accounts/{id}/reactivate` (escopo `accounts`)

Usado na readmissão ou quando o desligamento é cancelado.

Corpo: `{ "google": true, "sendSetupLink": true }`.

- Devolve as caixas que viraram compartilhadas, ainda da integração, e remove os acessos temporários.
- Exige a troca de senha e envia um novo link de primeiro acesso.
- Com `google: true` e a Directory API configurada, remove a suspensão no Google e devolve uma nova `google.temporaryPassword`.

### `GET | POST | DELETE /api/v1/mailboxes/{id}/access` (escopo `mailboxes`)

Gerencia o acesso a caixas compartilhadas da conta de integração: caixas de setor criadas com `POST /api/v1/mailboxes` (`type: "shared"`) ou herdadas de um desligamento.

- `POST { "email" | "userId", "permission" }` concede ou atualiza o acesso. As permissões são `read_only`, `send_on_behalf`, `send_as` e `full_access`.
- `DELETE ?userId=` revoga o acesso.
- Caixa pessoal não se delega: a resposta é `409 not_shared`.

## Google Workspace: o que autorizar

1. No Admin Console, em **Segurança › Controles de API › Delegação em todo o domínio**, autorize o Client ID da conta de serviço que já existe com os escopos:
   - `https://www.googleapis.com/auth/gmail.modify`, que já é usado;
   - `https://www.googleapis.com/auth/admin.directory.user`, para criar, consultar, trocar a senha e suspender;
   - `https://www.googleapis.com/auth/admin.directory.user.security`, para encerrar as sessões (`signOut`).
2. Defina a variável do Worker `GOOGLE_DIRECTORY_ADMIN_EMAIL` com um super admin do Workspace que a conta de serviço vai representar. Ela não é secreta e entra em `vars` no `wrangler.jsonc`. Sem ela, o Mail só vincula contas Google que já existem.
3. Cada usuário criado no Google consome uma licença do Workspace.
