# Entrada pelo Luwei Flow

Quem está logado no Luwei Flow e tem a concessão "Entrar no Luwei Mail" abre o Mail pelo botão da barra superior do Flow, sem digitar senha. O login por senha e por chave de acesso continua valendo (decisão de 15/12/2026).

Contrato do lado do Flow: `docs/integracoes/produto-acesso.md` no repositório `luwei-flow`.

## Como funciona

1. O Flow abre `https://mail.luwei.com.br/api/auth/luwei-flow/entrada?codigo=<43 caracteres>` em nova aba. O código vale 60 segundos e uma única troca.
2. Este servidor troca o código na função `produto-acesso` do Flow, com a chave do produto, e recebe só a identidade: identificador da pessoa no Flow, e-mail confirmado, empresa e sessão do Flow. Nenhum token do Flow chega aqui.
3. A conta é encontrada pelo vínculo (`users.flow_user_id`). Sem vínculo, o primeiro é feito quando o e-mail confirmado no Flow é igual ao endereço de login de uma conta ativa ainda não vinculada.
4. A sessão criada guarda a sessão e a empresa do Flow. A cada 15 minutos de uso o servidor reconsulta o Flow:
5. O servidor responde com o cookie da sessão e leva o navegador a `/login?flow=entrada`. Essa tela busca o token da sessão nova pelo caminho da troca de conta (`POST /api/auth/switch`, cookie httpOnly, mesma origem), guarda no lugar do token de um login anterior e só então abre a caixa de entrada. Sem esse passo o cliente web seguiria mandando o token antigo, que vale mais que o cookie, e a pessoa veria a conta anterior. Se a troca falhar, o token antigo é apagado e a sessão segue só pelo cookie.
   - confirmada: continua;
   - negada (saiu do Flow, perdeu a concessão, foi inativada): a sessão é apagada;
   - Flow fora do ar: o pedido é recusado e a sessão fica para a tentativa seguinte.

Toda recusa leva à tela de login com um aviso genérico.

## Regras

- Não cria conta. Quem não tem conta no Luwei Mail não entra pelo Flow.
- Não troca vínculo. Conta já vinculada a outra pessoa do Flow é recusada.
- Conta desativada ou excluída não entra.
- Segundo fator: a entrada pelo Flow não pede chave de acesso nem código, mesmo em conta que exige segundo fator no login por senha (decisão de 15/12/2026). Quem controla a sessão do Flow de uma pessoa lê o e-mail dela.
- A reverificação vale só para a sessão aberta pelo Flow. Sessão aberta por senha, chave de acesso ou aplicativo não depende do Flow.
- Retirar a concessão na T.I. fecha a entrada pelo Flow e derruba a sessão aberta por ele em até 15 minutos. Não impede o login por senha.

## Configuração

| Variável | Onde | Valor |
|---|---|---|
| `LUWEI_FLOW_ACCESS_URL` | `vars` do `wrangler.jsonc` | `https://<projeto>.supabase.co/functions/v1/produto-acesso` |
| `LUWEI_FLOW_ACCESS_KEY` | segredo do Worker (`wrangler secret put LUWEI_FLOW_ACCESS_KEY`) | chave de 32+ caracteres, a mesma cadastrada no Flow |

Sem a chave, a rota recusa toda entrada e o resto do Mail segue igual.

No Flow, a operação cadastra o produto com a mesma chave:

```sql
select public.produto_acesso_configurar('luwei-mail', 'https://mail.luwei.com.br/api/auth/luwei-flow/entrada', '<chave>', true);
```

## Publicação

A migration `0093_luwei_flow_entry` (colunas novas em `users` e `sessions`) tem de estar aplicada no banco **antes** de o código novo entrar no ar: toda leitura de sessão passa a citar as colunas novas, e sem elas ninguém entra, nem para aplicar a migration pela tela de administração. Ordem:

1. `npm run db:migrate:remote` (só acrescenta colunas; o código antigo as ignora);
2. integrar em `main`, que publica o Worker;
3. `wrangler secret put LUWEI_FLOW_ACCESS_KEY` e o cadastro no Flow.

## Reversão

Repetir o cadastro no Flow com `false` desliga o botão e nega troca e verificação; as sessões abertas pelo Flow caem na reverificação seguinte. Para desligar só deste lado, apagar o segredo `LUWEI_FLOW_ACCESS_KEY`.
