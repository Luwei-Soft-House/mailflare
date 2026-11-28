#!/usr/bin/env node
// Gera a assinatura padrão (Luwei Software House ou Consmed) com os mesmos modelos da tela de assinatura.
// Uso: node scripts/assinatura-luwei.mjs --nome "Fulano" --email fulano@luweidev.com.br [--cargo "Cargo"] [--telefone "+55 83 9...."] [--modelo luwei|consmed]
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
	if (values.modelo !== "luwei" && values.modelo !== "consmed") throw new Error("--modelo deve ser luwei ou consmed");
	const { modelo, ...fields } = values;
	process.stdout.write(renderSignature(modelo, fields));
}
