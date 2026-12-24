#!/usr/bin/env bash
set -euo pipefail

: "${CLOUDFLARE_API_TOKEN:?Credencial de publicação do Mailflare ausente}"
for fila in mailflare-inbound mailflare-outbound mailflare-agent; do
  npx --no-install wrangler queues info "$fila" >/dev/null
done

bash .woodpecker/confirmar-publicacao.sh
npm run deploy:worker -- --keep-vars

for tentativa in {1..10}; do
  codigo="$(curl --silent --max-time 12 --output /dev/null --write-out '%{http_code}' https://mail.luwei.com.br/setup || true)"
  printf 'Verificação %s: HTTP %s\n' "$tentativa" "$codigo"
  case "$codigo" in
    200|302|303|307|308) exit 0 ;;
  esac
  sleep 15
done
echo 'O endereço público do Mailflare não respondeu como esperado.'
exit 1
