import test from "node:test";
import assert from "node:assert/strict";
import { defaultSignatureTemplate, renderSignature } from "../src/lib/branding/signature-templates.ts";

test("the Luwei model escapes user input and links the address", () => {
	const html = renderSignature("luwei", { nome: "Ana <b>&</b>", email: "ana@luweidev.com.br", cargo: "CEO" });
	assert.match(html, /Ana &lt;b&gt;&amp;&lt;\/b&gt;/);
	assert.doesNotMatch(html, /<b>&<\/b>/);
	assert.match(html, /href="mailto:ana@luweidev\.com\.br"/);
	assert.match(html, /luwei-software-house\.png/);
	assert.match(html, />CEO</);
});

test("empty optional fields leave no row behind", () => {
	const html = renderSignature("luwei", { nome: "Ana", email: "ana@luweidev.com.br" });
	assert.doesNotMatch(html, />tel</);
	const consmed = renderSignature("consmed", { nome: "Ana", email: "ana@consmedaju.com" });
	assert.doesNotMatch(consmed, /endereço/);
	assert.doesNotMatch(consmed, />celular</);
});

test("phone links keep only digits and the plus sign", () => {
	const html = renderSignature("consmed", { nome: "Ana", email: "ana@consmedaju.com", telefone: "+55 (79) 99999-0000" });
	assert.match(html, /href="tel:\+5579999990000"/);
	assert.match(html, /Consmed Saúde e Segurança do Trabalho/);
	assert.match(html, /consmed-horizontal\.png/);
});

test("the mailbox domain picks the company model", () => {
	assert.equal(defaultSignatureTemplate("consmedaju.com").id, "consmed");
	assert.equal(defaultSignatureTemplate("luweidev.com.br").id, "luwei");
	assert.equal(defaultSignatureTemplate(null).id, "luwei");
});
