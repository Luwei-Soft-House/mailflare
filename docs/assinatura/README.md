# Assinaturas padrão — Luwei Software House, Consmed e Grupo Luwei

![Prévia](preview.png)

- Logo oficial (fonte: luwei.com.br), fundo transparente, servido por `https://mail.luwei.com.br/brand/luwei-software-house.png`.
- HTML de e-mail com tabelas e estilos inline (Gmail, Outlook, Apple Mail). Cores da marca: `#8b3dff` → `#c81d77` → `#ff2e7e` → `#ff6a3d`.
- Campos: nome e e-mail obrigatórios; cargo e telefone opcionais (a linha some quando vazia).

## Gerar
```bash
node scripts/assinatura-luwei.mjs --nome "Nome Sobrenome" --email nome@luweidev.com.br --cargo "Cargo" --telefone "+55 83 90000-0000"
```

## Aplicar numa caixa
No Luwei Mail: Configurações da caixa → Assinatura → colar o HTML gerado. Pela API de administração: `PATCH /api/v1/mailboxes/{id}` com `{ "signature": "<html>" }`.

## Consmed Saúde e Segurança do Trabalho

![Prévia Consmed](preview-consmed.png)

Modelo `consmed`, sugerido automaticamente para caixas em `consmedaju.com`. Endereço e telefones fixos ficam em `CONSMED` (`src/lib/branding/signature-templates.ts`) e aparecem em todas as assinaturas da empresa.

## Grupo Luwei

![Prévia Grupo Luwei](preview-grupo-luwei.png)

Modelo `grupo-luwei`, aplicado automaticamente às caixas em `grupoluwei.com.br`. Traz a logo do grupo (`public/brand/grupo-luwei.png`), o lema e o rodapé "Empresas do grupo" com Luwei Software House e Consmed Saúde Ocupacional, cada uma ligada ao próprio site. As empresas ficam em `GRUPO_LUWEI_EMPRESAS`; para incluir outra, acrescente uma entrada com a logo em `public/brand/`. O grupo ainda não tem site: quando tiver, preencha `GRUPO_LUWEI.site` e a linha "site" e o link da logo aparecem.

## Pela tela
Configurações → Assinatura → **Assinatura padrão**: escolha o modelo, preencha nome, cargo e telefone e clique em **Usar este modelo**. O HTML continua editável antes de salvar.

Os três modelos vivem em `src/lib/branding/signature-templates.ts`, usados pela tela e por `scripts/assinatura-luwei.mjs --modelo luwei|consmed|grupo-luwei`.
