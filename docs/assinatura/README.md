# Assinatura padrão — Luwei Software House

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
