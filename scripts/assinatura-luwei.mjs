#!/usr/bin/env node
// Gera a assinatura padrão da Luwei Software House (HTML de e-mail: tabelas e estilos inline).
// Uso: node scripts/assinatura-luwei.mjs --nome "Fulano" --email fulano@luweidev.com.br [--cargo "Cargo"] [--telefone "+55 83 9...."]
const BASE = "https://mail.luwei.com.br/brand";
const esc = (value) => String(value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const font = "font-family:'Segoe UI',Helvetica,Arial,sans-serif;";

export function assinaturaLuwei({ nome, email, cargo, telefone }) {
	if (!nome || !email) throw new Error("nome e email são obrigatórios");
	const tel = telefone ? String(telefone).replace(/[^\d+]/g, "") : "";
	const linha = (rotulo, conteudo) =>
		`<tr><td style="${font}font-size:12px;line-height:18px;color:#6a6274;padding:0;"><span style="color:#d6125f;font-weight:600;">${rotulo}</span>&nbsp;&nbsp;${conteudo}</td></tr>`;
	return [
		`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">`,
		`<tr>`,
		`<td valign="middle" style="padding:0 16px 0 0;"><a href="https://luwei.com.br" style="text-decoration:none;"><img src="${BASE}/luwei-software-house.png" width="104" height="98" alt="Luwei Software House" style="display:block;border:0;width:104px;height:auto;"></a></td>`,
		`<td valign="middle" width="3" style="width:3px;padding:0;background-color:#c81d77;font-size:0;line-height:0;">&nbsp;</td>`,
		`<td valign="middle" style="padding:0 0 0 16px;">`,
		`<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;">`,
		`<tr><td style="${font}font-size:17px;line-height:22px;font-weight:700;color:#16121b;padding:0;">${esc(nome)}</td></tr>`,
		cargo ? `<tr><td style="${font}font-size:13px;line-height:19px;color:#3d3546;padding:0;">${esc(cargo)}</td></tr>` : "",
		`<tr><td style="${font}font-size:13px;line-height:19px;font-weight:600;color:#8b3dff;padding:0 0 8px 0;">Luwei <span style="color:#e0246f;">Software</span> <span style="color:#ff6a3d;">House</span></td></tr>`,
		linha("e-mail", `<a href="mailto:${esc(email)}" style="color:#3d3546;text-decoration:none;">${esc(email)}</a>`),
		tel ? linha("tel", `<a href="tel:${esc(tel)}" style="color:#3d3546;text-decoration:none;">${esc(telefone)}</a>`) : "",
		linha("site", `<a href="https://luwei.com.br" style="color:#3d3546;text-decoration:none;">luwei.com.br</a>`),
		`</table>`,
		`</td>`,
		`</tr>`,
		`<tr><td colspan="3" style="padding:12px 0 0 0;font-size:0;line-height:0;">`,
		`<table role="presentation" cellpadding="0" cellspacing="0" border="0" width="340" style="border-collapse:collapse;width:340px;"><tr>`,
		`<td height="3" style="height:3px;background-color:#8b3dff;font-size:0;line-height:0;">&nbsp;</td>`,
		`<td height="3" style="height:3px;background-color:#c81d77;font-size:0;line-height:0;">&nbsp;</td>`,
		`<td height="3" style="height:3px;background-color:#ff2e7e;font-size:0;line-height:0;">&nbsp;</td>`,
		`<td height="3" style="height:3px;background-color:#ff6a3d;font-size:0;line-height:0;">&nbsp;</td>`,
		`</tr></table>`,
		`</td></tr>`,
		`<tr><td colspan="3" style="${font}font-size:10px;line-height:15px;color:#9a92a4;padding:8px 0 0 0;max-width:340px;">Esta mensagem pode conter informações confidenciais. Se você a recebeu por engano, avise o remetente e apague-a.</td></tr>`,
		`</table>`,
	].join("");
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const args = Object.fromEntries(process.argv.slice(2).join(" ").split(/\s*--/).filter(Boolean).map((part) => {
		const [key, ...rest] = part.trim().split(" ");
		return [key, rest.join(" ").replace(/^"|"$/g, "")];
	}));
	process.stdout.write(assinaturaLuwei(args));
}
