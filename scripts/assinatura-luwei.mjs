#!/usr/bin/env node
// Gera a assinatura padrão (Luwei Software House, Consmed ou Grupo Luwei) com os mesmos modelos da tela de assinatura.
// Uso: node scripts/assinatura-luwei.mjs --nome "Fulano" --email fulano@luweidev.com.br [--cargo "Cargo"] [--telefone "+55 83 9...."] [--modelo luwei|consmed|grupo-luwei]
import { parseArgs } from "node:util";
import { renderSignature } from "../src/lib/branding/signature-templates.ts";

if (import.meta.url === `file://${process.argv[1]}`) {
	const { values } = parseArgs({
		options: {
			nome: { type: "string" }, email: { type: "string" }, cargo: { type: "string" },
			telefone: { type: "string" }, modelo: { type: "string", default: "luwei" },
		},
	});
	if (!values.nome || !values.email) throw new Error("--nome e --email são obrigatórios");
	if (!["luwei", "consmed", "grupo-luwei"].includes(values.modelo)) throw new Error("--modelo deve ser luwei, consmed ou grupo-luwei");
	const { modelo, ...fields } = values;
	process.stdout.write(renderSignature(modelo, fields));
}
