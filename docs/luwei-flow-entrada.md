# Entrada pelo Luwei Flow

Quem está logado no Luwei Flow e tem a concessão "Entrar no Luwei Mail" abre o Mail pelo botão da barra superior do Flow, sem digitar senha. O login por senha e por chave de acesso continua valendo (decisão de 15/12/2026).

Contrato do lado do Flow: `docs/integracoes/produto-acesso.md` no repositório `luwei-flow`.

## Como funciona

1. O Flow abre `https://mail.luwei.com.br/api/auth/luwei-flow/entrada?codigo=<43 caracteres>` em nova aba. O código vale 60 segundos e uma única troca.
2. Este servidor troca o código na função `produto-acesso` do Flow, com a chave do produto, e recebe só a identidade: identificador da pessoa no Flow, e-mail confirmado, empresa e sessão do Flow. Nenhum token do Flow chega aqui.
3. A conta é encontrada pelo vínculo (`users.flow_user_id`). Sem vínculo, o primeiro é feito pelo e-mail confirmado no Flow: quando é igual ao endereço de login de uma conta ativa ainda não vinculada ou, se nenhuma conta ativa tem esse login, quando é o endereço principal de uma caixa pessoal ativa de uma conta ativa ainda não vinculada (decisão de 24/12/2026). Caixa compartilhada, alias e endereço de "todos os domínios" não contam.
4. Este pedido ainda não abre sessão nem mexe na que o navegador tem. O servidor guarda quem vai entrar num cookie httpOnly assinado (`ep_flow_entry`, 5 minutos) e leva o navegador a `/login?flow=entrada`, que mostra o nome e o endereço da conta e pede "Continuar". Se o navegador já tem outra conta aberta, a tela avisa da troca. "Cancelar" apaga a entrada pendente e deixa tudo como estava.
5. No "Continuar" (`POST /api/auth/luwei-flow/confirmar`, só da própria origem) a tela diz qual conta mostrou e o servidor recusa se a entrada pendente já for de outra (duas entradas abertas em abas diferentes); a conta é relida, a sessão é criada e o token volta para o cliente web, que o guarda no lugar do de um login anterior. Sem isso o token antigo seguiria valendo mais que o cookie novo.
6. A sessão criada guarda a sessão e a empresa do Flow. A cada 15 minutos de uso o servidor reconsulta o Flow:
   - confirmada: continua;
   - negada (saiu do Flow, perdeu a concessão, foi inativada): a sessão é apagada;
   - Flow fora do ar: o pedido é recusado e a sessão fica para a tentativa seguinte.

   A mesma reconsulta acontece antes de cada notificação push de uma sessão aberta pelo Flow, para quem perdeu a concessão e não voltou a usar o Mail não seguir recebendo assunto e remetente. A conexão em tempo real dessa sessão recebe o mesmo prazo: vencido, o servidor a fecha (código 4401) em vez de entregar o aviso, o navegador reconecta sozinho e a reconexão passa pela reconsulta.

Toda recusa leva à tela de login com um aviso genérico.

## Regras

- Toda entrada pede confirmação na tela (decisão de 15/12/2026). Um link de entrada aberto por engano ou mandado por outra pessoa não troca a conta do navegador sem que a conta apareça e seja aceita.
- Não cria conta. Quem não tem conta no Luwei Mail não entra pelo Flow.
- Quem usa no Flow um e-mail diferente do login do Mail entra na própria conta quando esse e-mail é o endereço de uma caixa pessoal dela. Não é preciso criar uma segunda conta com o e-mail do Flow; uma segunda conta já criada e depois desativada não impede o vínculo pela caixa.
- Não troca vínculo. Conta já vinculada a outra pessoa do Flow é recusada.
- Conta desativada ou excluída não entra.
- Segundo fator: a entrada pelo Flow não pede chave de acesso nem código, mesmo em conta que exige segundo fator no login por senha (decisão de 15/12/2026). Quem controla a sessão do Flow de uma pessoa lê o e-mail dela.
- A reverificação vale só para a sessão aberta pelo Flow. Sessão aberta por senha, chave de acesso ou aplicativo não depende do Flow.
- Retirar a concessão na T.I. fecha a entrada pelo Flow e derruba a sessão aberta por ele em até 15 minutos. Não impede o login por senha.
- A concessão é a porta de entrada, não a conta. A sessão aberta pelo Flow é uma sessão comum da conta: pode criar chave de API, senha de aplicativo e chave de MCP como qualquer outra, e essas chaves seguem a conta, não a concessão. Para cortar todo o acesso de uma pessoa ao Luwei Mail (senha, chaves, aplicativos, sessões), desative a conta dela no Mail.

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
